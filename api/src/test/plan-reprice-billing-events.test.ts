// #4100 — *Apply new price to assigned plans* rebuilds the running assignment's unresolved future
// Billing Events from the new version without billing again an obligation an earlier version of the
// same Product Set history already holds or settled: a one-off Plan charge such as a Registration
// Fee (no schedule) included. Past, attempted and paid events stay exactly as they were, and a
// second application creates nothing.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

const uniq = () => `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
let gymId: string;
const api = (method: 'get' | 'post' | 'put', path: string) =>
  (request as any)[method](path).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);
const today = () => new Date().toISOString().slice(0, 10);

beforeAll(async () => {
  gymId = await createTestGym('Plan Reprice Billing Events Gym');
  await createTestMembership(gymId, 'admin');
});

/** A €100/month plan carrying a €25 one-off Registration Fee. */
async function setup() {
  const { insertId: planId } = await db.query(
    `INSERT INTO membership_plans (gym_id, name, lifecycle_status, enrollment_status, member_limit, paid_periods)
     VALUES (?, ?, 'active', 'staff_only', '1', 12)`, [gymId, `RBE Plan ${uniq()}`]);
  await db.query(
    `INSERT INTO membership_plan_prices (gym_id, membership_plan_id, price, valid_from, status)
     VALUES (?, ?, 100, '2020-01-01', 'active')`, [gymId, planId]);
  await db.query(
    `INSERT INTO billing_policies (gym_id, membership_plan_id, recurring_billing_interval, recurring_billing_unit)
     VALUES (?, ?, 1, 'month')`, [gymId, planId]);
  const { insertId: fee } = await db.query(
    `INSERT INTO products (gym_id, name, type, amount, currency, billing_frequency, status, availability, is_system, tax_behavior)
     VALUES (?, ?, 'other', 25, 'EUR', 'once', 'active', 'available', 0, 'inclusive')`, [gymId, `RBE Registration ${uniq()}`]);
  await db.query(
    'INSERT INTO membership_plan_oneoff (gym_id, membership_plan_id, product_id, quantity) VALUES (?, ?, ?, 1)',
    [gymId, planId, fee]);
  const { insertId: memberId } = await db.query('INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)',
    [gymId, 'RBE Member', `rbe-${uniq()}@test.com`]);
  return { planId: Number(planId), fee: Number(fee), memberId: Number(memberId) };
}

async function assign(s: Awaited<ReturnType<typeof setup>>): Promise<number> {
  const res = await api('post', `/membership-plans/${s.planId}/assign`).send({
    owner_member_id: s.memberId, beneficiary_member_ids: [s.memberId], starts_at: today(),
  });
  expect(res.status).toBe(201);
  return Number(res.body.id);
}

async function newPrice(planId: number, price: number) {
  await db.query(`UPDATE membership_plan_prices SET status = 'inactive', valid_to = DATE_SUB(UTC_DATE(), INTERVAL 1 DAY)
                   WHERE membership_plan_id = ? AND status <> 'inactive'`, [planId]);
  await db.query(
    `INSERT INTO membership_plan_prices (gym_id, membership_plan_id, price, valid_from, status)
     VALUES (?, ?, ?, UTC_DATE(), 'active')`, [gymId, planId, price]);
}

async function reprice(planId: number) {
  const res = await api('post', `/membership-plans/${planId}/pricing/apply-to-assigned-plans`);
  expect(res.status).toBe(200);
  return res.body;
}

/** Every live Billing Event of the member, with the lines that bill one Product. */
async function eventsOf(memberId: number) {
  const { rows } = await db.query<any>(
    `SELECT be.id, be.event_type, be.amount, be.billing_date, be.product_set_id, be.schedule_id, be.period_start
       FROM billing_events be WHERE be.gym_id = ? AND be.member_id = ? AND be.cancelled_at IS NULL ORDER BY be.id`,
    [gymId, memberId]);
  return rows;
}

async function eventsBillingProduct(memberId: number, productId: number) {
  const { rows } = await db.query<any>(
    `SELECT DISTINCT be.id, be.event_type FROM billing_events be
       JOIN billing_event_lines bl ON bl.billing_event_id = be.id
      WHERE be.gym_id = ? AND be.member_id = ? AND be.cancelled_at IS NULL AND bl.product_id = ?`,
    [gymId, memberId, productId]);
  return rows;
}

async function futureFeeAmounts(memberId: number) {
  const { rows } = await db.query<any>(
    `SELECT be.product_set_id, bl.amount FROM billing_events be
       JOIN billing_event_lines bl ON bl.billing_event_id = be.id
      WHERE be.gym_id = ? AND be.member_id = ? AND be.event_type = 'charge_created' AND be.billing_date > UTC_DATE()
        AND bl.kind = 'membership_fee' AND be.cancelled_at IS NULL`, [gymId, memberId]);
  return rows;
}

async function activeSetId(memberId: number) {
  const { rows } = await db.query<any>(
    `SELECT id FROM product_sets WHERE gym_id = ? AND owner_member_id = ? AND status = 'active'`, [gymId, memberId]);
  return Number(rows[0].id);
}

describe('Repricing an active plan rebuilds its future Billing Events across versions (#4100)', () => {
  it('does not bill again a Registration Fee settled by the predecessor version', async () => {
    const s = await setup();
    const umId = await assign(s);
    expect((await api('post', `/user-memberships/${umId}/save-and-pay`).send({})).status).toBeLessThan(300);
    expect((await api('post', `/user-memberships/${umId}/record-payment`).send({})).status).toBeLessThan(300);
    expect(await eventsBillingProduct(s.memberId, s.fee)).toHaveLength(1);
    const before = await eventsOf(s.memberId);
    const paid = before.filter((e: any) => e.event_type === 'payment_recorded');
    expect(paid).toHaveLength(1);

    await newPrice(s.planId, 110);
    const body = await reprice(s.planId);
    expect(body.updated).toBe(1);

    // The Registration Fee is still billed once, by the payment the first version recorded.
    const fee = await eventsBillingProduct(s.memberId, s.fee);
    expect(fee.map((e: any) => Number(e.id))).toEqual([Number(paid[0].id)]);

    // The paid event is untouched.
    const after = await eventsOf(s.memberId);
    const paidAfter = after.find((e: any) => Number(e.id) === Number(paid[0].id));
    expect(paidAfter).toMatchObject({ event_type: 'payment_recorded', amount: paid[0].amount });

    // The future schedule is the successor's, at the new fee.
    const next = await activeSetId(s.memberId);
    const future = await futureFeeAmounts(s.memberId);
    expect(future.length).toBeGreaterThan(0);
    for (const f of future) {
      expect(Number(f.product_set_id)).toBe(next);
      expect(Number(f.amount)).toBeCloseTo(110, 2);
    }

    // Exactly one event per scheduled period.
    const periods = after.filter((e: any) => e.schedule_id != null).map((e: any) => `${e.schedule_id}|${e.period_start}`);
    expect(new Set(periods).size).toBe(periods.length);
  });

  it('keeps one event for an unpaid Registration Fee due today and leaves it as it was', async () => {
    const s = await setup();
    const umId = await assign(s);
    expect((await api('post', `/user-memberships/${umId}/activate`).send({})).status).toBe(200);
    const fee = await eventsBillingProduct(s.memberId, s.fee);
    expect(fee).toHaveLength(1);
    const before = await eventsOf(s.memberId);
    const dueToday = before.filter((e: any) => String(e.billing_date).slice(0, 10) <= today()
      || (e.billing_date instanceof Date && e.billing_date.toISOString().slice(0, 10) <= today()));

    await newPrice(s.planId, 110);
    expect((await reprice(s.planId)).updated).toBe(1);

    // The outstanding one-off obligation is represented once, by the event that already held it.
    expect((await eventsBillingProduct(s.memberId, s.fee)).map((e: any) => Number(e.id)))
      .toEqual([Number(fee[0].id)]);
    const after = await eventsOf(s.memberId);
    for (const e of dueToday) {
      expect(after.find((a: any) => Number(a.id) === Number(e.id))).toMatchObject({
        amount: e.amount, product_set_id: e.product_set_id,
      });
    }
    for (const f of await futureFeeAmounts(s.memberId)) expect(Number(f.amount)).toBeCloseTo(110, 2);
  });

  it('is idempotent: applying the price again creates no Billing Event', async () => {
    const s = await setup();
    const umId = await assign(s);
    expect((await api('post', `/user-memberships/${umId}/activate`).send({})).status).toBe(200);
    await newPrice(s.planId, 110);
    await reprice(s.planId);
    const once = (await eventsOf(s.memberId)).map((e: any) => Number(e.id));

    await newPrice(s.planId, 110);
    await reprice(s.planId);
    const twice = await eventsOf(s.memberId);
    expect(twice).toHaveLength(once.length);
    expect(await eventsBillingProduct(s.memberId, s.fee)).toHaveLength(1);
    for (const f of await futureFeeAmounts(s.memberId)) expect(Number(f.amount)).toBeCloseTo(110, 2);
  });
});
