// #4471 stage 2 — every plan of an In Cart / Pending Payment Product Set is an ordinary assignment: no
// plan of a cart is "added" beside a primary one. Each is configured and discarded through its own
// anchor (`/user-memberships/:id/…`), and the checkout moves all of them together — Pending Payment at
// Save & Pay (each with its own status-change audit row), Cancelled when the checkout is cancelled,
// back to In Cart when it returns to the cart.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';

let gymId: string;
let otherGymId: string;
let seq = 0;
const uniq = () => `${Date.now()}-${(seq += 1)}-${Math.random().toString(36).slice(2, 6)}`;
const TODAY = new Date().toISOString().slice(0, 10);
const staff = (method: 'post' | 'get' | 'put' | 'delete', path: string, gym = gymId) =>
  (request as any)[method](path).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym);

async function member(): Promise<number> {
  const { insertId } = await db.query('INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)',
    [gymId, 'Cart Plans Member', `cpa-${uniq()}@t.com`]);
  return insertId;
}
async function plan(price: number): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO membership_plans (gym_id, name, lifecycle_status, enrollment_status, member_limit,
        free_periods, paid_periods, bonus_periods, pay_beforehand_periods)
     VALUES (?, ?, 'active', 'public', '1', NULL, 6, 0, 0)`, [gymId, `CPA-Plan-${uniq()}`]);
  await db.query(`INSERT INTO membership_plan_prices (gym_id, membership_plan_id, price, valid_from, status) VALUES (?, ?, ?, '2020-01-01', 'active')`,
    [gymId, insertId, price]);
  await db.query(`INSERT INTO billing_policies (gym_id, membership_plan_id, recurring_billing_interval, recurring_billing_unit) VALUES (?, ?, 1, 'month')`,
    [gymId, insertId]);
  return insertId;
}
async function assign(owner: number, planId: number) {
  const res = await staff('post', `/membership-plans/${planId}/assign`).send({
    owner_member_id: owner, beneficiary_member_ids: [owner], starts_at: TODAY, promotion_ids: [],
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return Number(res.body.id);
}
/** A member's cart holding two plans, each its own assignment. */
async function twoPlanCart(prices: [number, number] = [30, 50]) {
  const owner = await member();
  const firstPlan = await plan(prices[0]);
  const secondPlan = await plan(prices[1]);
  const a = await assign(owner, firstPlan);
  const b = await assign(owner, secondPlan);
  const { rows } = await db.query<any>(
    `SELECT id FROM product_sets WHERE gym_id = ? AND owner_member_id = ? AND status = 'in_cart'`, [gymId, owner]);
  expect(rows).toHaveLength(1);
  return { owner, a, b, firstPlan, secondPlan, setId: Number(rows[0].id) };
}
const snapshot = async (id: number) => (await db.query<any>(
  'SELECT paid_periods, personal_fee_benefit_action, personal_fee_benefit_value, assignment_status FROM plan_snapshots WHERE id = ?',
  [id])).rows[0];
const statuses = async (...ids: number[]) => Promise.all(ids.map(async (id) => (await snapshot(id)).assignment_status));
const setPlans = async (setId: number) => (await db.query<any>(
  `SELECT s.anchor_plan_snapshot_id AS assignment_id, s.membership_plan_id FROM product_set_plan_snapshots j
     JOIN plan_snapshots s ON s.id = j.plan_snapshot_id
    WHERE j.product_set_id = ? AND j.entitlement_only = 0 ORDER BY j.id`, [setId])).rows
  .map((r: any) => [Number(r.assignment_id), Number(r.membership_plan_id)]);
const statusAudits = async (id: number) => (await db.query<any>(
  `SELECT new_values FROM audit_logs WHERE gym_id = ? AND action = 'status_change' AND entity_type = 'user_membership'
     AND entity_id = ? ORDER BY id`, [gymId, String(id)])).rows
  .map((r: any) => (typeof r.new_values === 'string' ? JSON.parse(r.new_values) : r.new_values).status);

beforeAll(async () => {
  gymId = await createTestGym('Cart plans as assignments gym');
  await createTestMembership(gymId, 'admin');
  otherGymId = await createTestGym('Cart plans as assignments other gym');
  await createTestMembership(otherGymId, 'admin');
});
afterAll(async () => {
  await db.query('DELETE FROM payment_requests WHERE gym_id IN (?, ?)', [gymId, otherGymId]);
  await db.query('DELETE FROM billing_events WHERE gym_id IN (?, ?)', [gymId, otherGymId]);
  await cleanupTestGyms();
  await db.end();
});

describe('a further plan of a cart is configured through its own anchor (#4471 stage 2)', () => {
  it('Billing & Duration is written on that plan alone; the cart\'s first plan keeps its own', async () => {
    const { a, b } = await twoPlanCart();
    const res = await staff('put', `/user-memberships/${b}/billing-duration`).send({ paid_periods: 3 });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(Number((await snapshot(b)).paid_periods)).toBe(3);
    expect(Number((await snapshot(a)).paid_periods)).toBe(6);
  });

  it('the Personal Fee Benefit is written on that plan alone, and editing the first plan leaves the second', async () => {
    const { a, b } = await twoPlanCart();
    const onB = await staff('put', `/user-memberships/${b}/fee-benefit`).send({ action: 'percentage_discount', value: 10 });
    expect(onB.status, JSON.stringify(onB.body)).toBe(200);
    expect((await snapshot(b)).personal_fee_benefit_action).toBe('percentage_discount');
    expect((await snapshot(a)).personal_fee_benefit_action ?? 'no_benefit').toBe('no_benefit');

    const onA = await staff('put', `/user-memberships/${a}/billing-duration`).send({ paid_periods: 2 });
    expect(onA.status, JSON.stringify(onA.body)).toBe(200);
    expect(Number((await snapshot(a)).paid_periods)).toBe(2);
    expect(Number((await snapshot(b)).paid_periods)).toBe(6);
  });

  it('keeps tenants apart', async () => {
    const { b } = await twoPlanCart();
    const res = await staff('put', `/user-memberships/${b}/billing-duration`, otherGymId).send({ paid_periods: 3 });
    expect(res.status).toBe(404);
    expect(Number((await snapshot(b)).paid_periods)).toBe(6);
  });
});

describe('discarding one plan of a cart keeps the others (#4471 stage 2)', () => {
  it('discarding the cart\'s first plan leaves the second in the same cart, which now names it', async () => {
    const { owner, a, b, secondPlan, setId } = await twoPlanCart();
    const del = await staff('delete', `/user-memberships/${a}/draft`);
    expect(del.status, JSON.stringify(del.body)).toBe(204);
    expect(await setPlans(setId)).toEqual([[b, secondPlan]]);
    const { rows } = await db.query<any>('SELECT status, membership_plan_id FROM product_sets WHERE id = ?', [setId]);
    expect([rows[0].status, Number(rows[0].membership_plan_id)]).toEqual(['in_cart', secondPlan]);
    const cfg = await staff('get', `/user-memberships/member/${owner}/configuration`);
    expect((cfg.body.plans as any[]).filter((r) => r.is_live).map((r) => r.id)).toEqual([b]);
  });

  it('discarding the cart\'s only plan takes the cart with it', async () => {
    const { a, b, setId } = await twoPlanCart();
    expect((await staff('delete', `/user-memberships/${b}/draft`)).status).toBe(204);
    expect((await staff('delete', `/user-memberships/${a}/draft`)).status).toBe(204);
    const { rows } = await db.query<any>('SELECT id FROM product_sets WHERE id = ?', [setId]);
    expect(rows).toHaveLength(0);
  });
});

describe('the checkout moves every plan of the cart (#4471 stage 2)', () => {
  it('Save & Pay moves both to Pending Payment, each with its own status-change audit row', async () => {
    const { a, b, setId } = await twoPlanCart();
    const pay = await staff('post', `/product-sets/${setId}/save-and-pay`).send({ method: 'members_app' });
    expect(pay.status, JSON.stringify(pay.body)).toBeLessThan(300);
    expect(await statuses(a, b)).toEqual(['pending_payment', 'pending_payment']);
    expect(await statusAudits(a)).toContain('pending_payment');
    expect(await statusAudits(b)).toContain('pending_payment');
  });

  it('a cancelled checkout cancels both', async () => {
    const { a, b, setId } = await twoPlanCart();
    expect((await staff('post', `/product-sets/${setId}/save-and-pay`).send({ method: 'members_app' })).status).toBeLessThan(300);
    const cancel = await staff('post', `/product-sets/${setId}/cancel`).send({});
    expect(cancel.status, JSON.stringify(cancel.body)).toBe(200);
    expect(await statuses(a, b)).toEqual(['cancelled', 'cancelled']);
    expect(await statusAudits(b)).toContain('cancelled');
  });

  it('a checkout returned to the cart returns both to In Cart', async () => {
    const { a, b, setId } = await twoPlanCart();
    expect((await staff('post', `/product-sets/${setId}/save-and-pay`).send({ method: 'members_app' })).status).toBeLessThan(300);
    const back = await staff('delete', `/product-sets/${setId}`);
    expect(back.status, JSON.stringify(back.body)).toBe(204);
    expect(await statuses(a, b)).toEqual(['in_cart', 'in_cart']);
  });
});
