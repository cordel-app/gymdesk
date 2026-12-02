// #3762 — a Membership Plan assigned with a start date in the past charges, in its Initial Payment,
// every period that elapsed between that start date and today: the prorated stretch to the
// schedule's first date and each full period after it, on the plan's own cadence. A period that
// starts today is the next regular obligation, not part of the retroactive amount.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { productSetOfLegacyAssignmentSql } from '../domain/planAssignments';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';

const uniq = () => `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
const iso = (d: Date) => d.toISOString().slice(0, 10);
const today = () => iso(new Date());
let gymId: string;

beforeAll(async () => {
  gymId = await createTestGym('Backdated gym');
  await createTestMembership(gymId, 'admin');
});
afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

const staff = (method: 'get' | 'post', path: string) =>
  (request as any)[method](path).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);

/** A €40 plan billed on `cadence`, assigned to a new member from `startsAt`; the Draft set's id. */
async function assignFrom(startsAt: string, cadence: { interval: number; unit: string } = { interval: 1, unit: 'month' }) {
  const { insertId: planId } = await db.query(
    `INSERT INTO membership_plans (gym_id, name, lifecycle_status, enrollment_status, member_limit,
        free_periods, paid_periods, bonus_periods, pay_beforehand_periods)
     VALUES (?, ?, 'active', 'public', '1', 0, 24, 0, 0)`, [gymId, `Backdated Plan ${uniq()}`]);
  await db.query(`INSERT INTO membership_plan_prices (gym_id, membership_plan_id, price, valid_from, status)
     VALUES (?, ?, 40, '2020-01-01', 'active')`, [gymId, planId]);
  await db.query(`INSERT INTO billing_policies (gym_id, membership_plan_id, recurring_billing_interval, recurring_billing_unit)
     VALUES (?, ?, ?, ?)`, [gymId, planId, cadence.interval, cadence.unit]);
  const { insertId: memberId } = await db.query('INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)',
    [gymId, 'Backdated Member', `backdated-${uniq()}@t.com`]);
  const res = await staff('post', `/membership-plans/${planId}/assign`)
    .send({ starts_at: startsAt, owner_member_id: memberId, beneficiary_member_ids: [memberId] });
  expect(res.status).toBe(201);
  const { rows } = await db.query<any>(
    `SELECT id FROM product_sets WHERE ${productSetOfLegacyAssignmentSql('?', 'product_sets')} ORDER BY id DESC LIMIT 1`, [res.body.id]);
  return Number(rows[0].id);
}

const initialPayment = async (setId: number) => {
  const r = await staff('get', `/product-sets/${setId}/review`);
  expect(r.status).toBe(200);
  return { ...r.body.initial_payment, amount: Number(r.body.amount_due) };
};
const feeLines = (ip: any) => ip.lines.filter((l: any) => l.kind === 'membership_fee');

describe('#3762 back-dated plan assignment', () => {
  it('charges the prorated start stretch plus every full monthly period that elapsed before today', async () => {
    const now = new Date();
    // The 15th of the month two months ago: a prorated stretch, then the 1st of every month after it.
    const start = iso(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 2, 15)));
    const firsts = [1, 0].map((back) => iso(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - back, 1))))
      .filter((d) => d > start && d < today());
    const ip = await initialPayment(await assignFrom(start));
    const fees = feeLines(ip);
    expect(fees).toHaveLength(1 + firsts.length);
    const full = fees.filter((l: any) => Number(l.amount) === 40);
    expect(full).toHaveLength(firsts.length);
    const stub = fees.find((l: any) => Number(l.amount) !== 40);
    expect(Number(stub.amount)).toBeGreaterThan(0);
    expect(Number(stub.amount)).toBeLessThan(40);
    expect(Number(ip.amount)).toBeCloseTo(Number(stub.amount) + 40 * firsts.length, 2);
  });

  it('counts elapsed periods on a 4-week cadence too', async () => {
    const start = iso(new Date(Date.now() - 70 * 86_400_000));
    const ip = await initialPayment(await assignFrom(start, { interval: 4, unit: 'week' }));
    // 70 days back on a 28-day grid: a prorated stretch and at least two full periods before today.
    const fees = feeLines(ip);
    expect(fees.length).toBeGreaterThanOrEqual(3);
    expect(fees.filter((l: any) => Number(l.amount) === 40).length).toBeGreaterThanOrEqual(2);
  });

  it('a plan starting today keeps the single first-cycle charge', async () => {
    const ip = await initialPayment(await assignFrom(today()));
    expect(feeLines(ip)).toHaveLength(1);
  });

  it('the Draft forecast shows the same retroactive Membership Fee in its Initial Payment', async () => {
    const now = new Date();
    const start = iso(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 2, 15)));
    const setId = await assignFrom(start);
    const ip = await initialPayment(setId);
    const sim = await staff('get', `/product-sets/${setId}/billing-event-simulation`);
    expect(sim.status).toBe(200);
    const initial = sim.body.dates.find((d: any) => d.kind === 'initial_payment');
    expect(Number(initial.total)).toBeCloseTo(Number(ip.amount), 2);
    expect(initial.lines.filter((l: any) => l.kind === 'membership_fee').length).toBe(feeLines(ip).length);
  });
});
