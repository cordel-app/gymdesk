// #3725 — the In Cart's Billing Event Simulation (Admin → Members → Products, "Billing - Plan and
// Products Simulation") follows the cart's pending Membership Plan lifecycle changes: a plan marked
// `to_be_canceled` bills only through the end date the commit gives it, one marked
// `to_be_canceled_immediately` bills nothing more, un-marking or discarding restores the open-ended
// forecast, and committing leaves the Active version forecasting the committed state. (Reactivation is
// #3507's, in plan-pending-reactivation.test.ts; recurring Product lines are in
// product-line-cancel-immediately.test.ts.) The simulation writes nothing.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import {
  TEST_AUTH_HEADER, cleanupTestGyms, createTestDraftAssignment, createTestGym, createTestMembership, request,
} from './helpers';

let gymId: string;
let centerId: number;
let seq = 0;
const uniq = () => `${Date.now()}-${(seq += 1)}-${Math.random().toString(36).slice(2, 6)}`;
const authed = (req: any) => req.set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);
const TODAY = new Date().toISOString().slice(0, 10);

async function planId(): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO membership_plans (gym_id, name, lifecycle_status, enrollment_status, member_limit, center_access_mode,
        free_periods, paid_periods, bonus_periods, pay_beforehand_periods)
     VALUES (?, ?, 'active', 'public', 1, 'specific_centers', NULL, NULL, 0, 0)`, [gymId, `PLF Plan ${uniq()}`]);
  await db.query('INSERT INTO membership_plan_centers (gym_id, membership_plan_id, center_id) VALUES (?, ?, ?)', [gymId, insertId, centerId]);
  await db.query(`INSERT INTO membership_plan_prices (gym_id, membership_plan_id, price, valid_from, status)
                  VALUES (?, ?, 10, '2020-01-01', 'active')`, [gymId, insertId]);
  await db.query(`INSERT INTO billing_policies (gym_id, membership_plan_id, recurring_billing_interval, recurring_billing_unit)
                  VALUES (?, ?, 1, 'month')`, [gymId, insertId]);
  return insertId as number;
}

/** A running monthly plan whose first period was paid in cash. */
async function paidPlan(): Promise<{ memberId: number; umId: number }> {
  const { insertId: memberId } = await db.query(
    'INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)', [gymId, 'PLF Member', `plf-${uniq()}@test.com`]);
  const umId = await createTestDraftAssignment(gymId, memberId, await planId(), { config: { membership_fee_price: 10 } });
  expect((await authed(request.post(`/user-memberships/${umId}/save-and-pay`)).send({})).status).toBe(200);
  expect((await authed(request.post(`/user-memberships/${umId}/record-payment`)).send({})).status).toBe(200);
  return { memberId: memberId as number, umId };
}

type SimDate = { date: string; total: number; lines: Array<{ kind: string; actual_charge: number }> };
const forecast = async (setId: number): Promise<SimDate[]> => {
  const sim = await authed(request.get(`/product-sets/${setId}/billing-event-simulation`));
  expect(sim.status, JSON.stringify(sim.body)).toBe(200);
  return sim.body.dates as SimDate[];
};
/** The dates the simulation still bills a Membership Fee on. */
const feeDates = (dates: SimDate[]) =>
  dates.filter((d) => d.lines.some((l) => l.kind === 'membership_fee' && l.actual_charge > 0)).map((d) => d.date);

const planEnd = async (memberId: number, umId: number): Promise<string | null> => {
  const res = await authed(request.get(`/user-memberships/member/${memberId}/configuration`));
  return res.body.plans.find((p: any) => p.id === umId)?.ends_at ?? null;
};
const activeSetId = async (memberId: number) => Number((await db.query<any>(
  `SELECT id FROM product_sets WHERE gym_id = ? AND owner_member_id = ? AND status = 'active'`, [gymId, memberId])).rows[0].id);
const eventCount = async (memberId: number) => Number((await db.query<any>(
  'SELECT COUNT(*) AS n FROM billing_events WHERE gym_id = ? AND member_id = ?', [gymId, memberId])).rows[0].n);
const attemptCount = async (memberId: number) => Number((await db.query<any>(
  'SELECT COUNT(*) AS n FROM payment_requests WHERE gym_id = ? AND member_id = ?', [gymId, memberId])).rows[0].n);

beforeAll(async () => {
  gymId = await createTestGym('Pending Lifecycle Forecast Gym');
  await createTestMembership(gymId, 'admin');
  const { insertId } = await db.query('INSERT INTO centers (gym_id, name, status) VALUES (?, ?, ?)', [gymId, 'PLF Center', 'active']);
  centerId = insertId as number;
});
afterAll(async () => { await cleanupTestGyms(); await db.end(); });

describe('a plan marked To Be Canceled (#3725)', () => {
  it('is forecast through its committed end date only, and un-marking restores the open-ended forecast', async () => {
    const { memberId, umId } = await paidPlan();
    // An unmarked cart forecasts the running plan beyond its paid period.
    const draft = await authed(request.post('/product-sets/draft')).send({ member_id: memberId });
    expect(draft.status, JSON.stringify(draft.body)).toBeLessThan(300);
    const setId = Number(draft.body.id ?? draft.body.product_set_id);
    const before = feeDates(await forecast(setId));
    expect(before.length).toBeGreaterThan(0);

    const mark = await authed(request.post(`/user-memberships/${umId}/mark-cancel`));
    expect(mark.status).toBe(200);
    expect(Number(mark.body.product_set_id)).toBe(setId);
    const endsOn = await planEnd(memberId, umId);
    expect(endsOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    const events = await eventCount(memberId);
    const attempts = await attemptCount(memberId);

    const marked = await forecast(setId);
    for (const d of feeDates(marked)) expect(d <= (endsOn as string)).toBe(true);
    expect(before.some((d) => d > (endsOn as string))).toBe(true);
    // Predictive only: viewing the forecast writes nothing.
    expect(await eventCount(memberId)).toBe(events);
    expect(await attemptCount(memberId)).toBe(attempts);

    expect((await authed(request.post(`/user-memberships/${umId}/unmark-cancel`))).status).toBe(200);
    expect(feeDates(await forecast(setId))).toEqual(before);
  });

  it('discarding the cart leaves the Active version forecasting the plan open-ended', async () => {
    const { memberId, umId } = await paidPlan();
    const active = await activeSetId(memberId);
    const committedBefore = feeDates(await forecast(active));
    const mark = await authed(request.post(`/user-memberships/${umId}/mark-cancel`));
    // The Active version keeps the committed state while the cart is open.
    expect(feeDates(await forecast(active))).toEqual(committedBefore);
    expect((await authed(request.delete(`/product-sets/${mark.body.product_set_id}`))).status).toBeLessThan(300);
    expect(feeDates(await forecast(active))).toEqual(committedBefore);
    expect(committedBefore.length).toBeGreaterThan(0);
  });

  it('committing the cart forecasts the committed state: nothing after the end date', async () => {
    const { memberId, umId } = await paidPlan();
    const mark = await authed(request.post(`/user-memberships/${umId}/mark-cancel`));
    const endsOn = (await planEnd(memberId, umId)) as string;
    expect((await authed(request.post(`/product-sets/${mark.body.product_set_id}/activate`))).status).toBeLessThan(300);
    const after = await forecast(await activeSetId(memberId));
    for (const d of feeDates(after)) expect(d <= endsOn).toBe(true);
  });
});

describe('a plan marked To Be Canceled Immediately (#3725)', () => {
  it('bills nothing after today in the cart, and discarding keeps it to its period end', async () => {
    const { memberId, umId } = await paidPlan();
    expect((await authed(request.delete(`/user-memberships/${umId}`))).status).toBe(204);
    const mark = await authed(request.post(`/user-memberships/${umId}/mark-cancel-immediately`));
    expect(mark.status, JSON.stringify(mark.body)).toBe(200);
    const setId = Number(mark.body.product_set_id);
    for (const d of feeDates(await forecast(setId))) expect(d <= TODAY).toBe(true);

    expect((await authed(request.delete(`/product-sets/${setId}`))).status).toBeLessThan(300);
    const endsOn = (await planEnd(memberId, umId)) as string;
    for (const d of feeDates(await forecast(await activeSetId(memberId)))) expect(d <= endsOn).toBe(true);
  });
});
