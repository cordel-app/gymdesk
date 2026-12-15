// #4434 — assigning a Membership Plan from the member profile always produces an Assigned Plan
// row, whether or not the member already has an In Cart Product Set: with one, the plan joins that
// cart as an assignment of its own (the cart's ProductSet, no second one), nothing already in the
// cart is replaced, the row is listed last, and it follows the checkout's lifecycle.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import {
  TEST_AUTH_HEADER, activateTestAssignment, cleanupTestGyms, createTestDraftAssignment, createTestGym,
  createTestMembership, request,
} from './helpers';

let gymId: string;
let otherGymId: string;
let seq = 0;
const uniq = () => `${Date.now()}-${(seq += 1)}-${Math.random().toString(36).slice(2, 6)}`;
const TODAY = new Date().toISOString().slice(0, 10);
const staff = (method: 'post' | 'get' | 'delete', path: string, gym = gymId) =>
  (request as any)[method](path).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym);

async function member(): Promise<number> {
  const { insertId } = await db.query('INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)',
    [gymId, 'Cart Assign Member', `cam-${uniq()}@t.com`]);
  return insertId;
}
async function plan(price: number): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO membership_plans (gym_id, name, lifecycle_status, enrollment_status, member_limit,
        free_periods, paid_periods, bonus_periods, pay_beforehand_periods)
     VALUES (?, ?, 'active', 'public', '1', NULL, 6, 0, 0)`, [gymId, `CA-Plan-${uniq()}`]);
  await db.query(`INSERT INTO membership_plan_prices (gym_id, membership_plan_id, price, valid_from, status) VALUES (?, ?, ?, '2020-01-01', 'active')`,
    [gymId, insertId, price]);
  await db.query(`INSERT INTO billing_policies (gym_id, membership_plan_id, recurring_billing_interval, recurring_billing_unit) VALUES (?, ?, 1, 'month')`,
    [gymId, insertId]);
  return insertId;
}
async function promotion(planId: number): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO promotions (gym_id, name, starts_at, ends_at, lifecycle_status, stackable,
                            only_applicable_for_new_members, paid_months)
     VALUES (?, ?, '2026-01-01', '2099-12-31', 'active', 1, 0, 12)`, [gymId, `CA-Promo-${uniq()}`]);
  await db.query('INSERT INTO promotion_membership_plans (gym_id, promotion_id, membership_plan_id) VALUES (?, ?, ?)',
    [gymId, insertId, planId]);
  await db.query(
    `INSERT INTO promotion_membership_fee_benefits (gym_id, promotion_id, duration_months, enabled, action, value)
     VALUES (?, ?, NULL, 1, 'percentage_discount', 10)`, [gymId, insertId]);
  return Number(insertId);
}

/** The Admin's Assign editor: one call, no fallback. */
async function assign(owner: number, planId: number, extra: Record<string, unknown> = {}) {
  return staff('post', `/membership-plans/${planId}/assign`).send({
    owner_member_id: owner, beneficiary_member_ids: [owner], starts_at: TODAY, promotion_ids: [], ...extra,
  });
}
async function configuration(owner: number) {
  const res = await staff('get', `/user-memberships/member/${owner}/configuration`);
  expect(res.status).toBe(200);
  return res.body;
}
const inCartSets = async (owner: number) => (await db.query<any>(
  `SELECT id FROM product_sets WHERE gym_id = ? AND owner_member_id = ? AND status IN ('in_cart', 'pending_payment')`,
  [gymId, owner])).rows.map((r: any) => Number(r.id));
const setPlans = async (setId: number) => (await db.query<any>(
  `SELECT s.id, s.membership_plan_id FROM product_set_plan_snapshots j JOIN plan_snapshots s ON s.id = j.plan_snapshot_id
    WHERE j.product_set_id = ? AND j.entitlement_only = 0 ORDER BY j.id`, [setId])).rows;

beforeAll(async () => {
  gymId = await createTestGym('Assign into cart gym');
  await createTestMembership(gymId, 'admin');
  otherGymId = await createTestGym('Assign into cart other gym');
  await createTestMembership(otherGymId, 'admin');
});
afterAll(async () => {
  await db.query('DELETE FROM payment_requests WHERE gym_id IN (?, ?)', [gymId, otherGymId]);
  await db.query('DELETE FROM billing_events WHERE gym_id IN (?, ?)', [gymId, otherGymId]);
  await cleanupTestGyms();
  await db.end();
});

describe('assigning a plan from the member profile (#4434)', () => {
  it('with no cart: one assignment row, In Cart', async () => {
    const owner = await member();
    const p = await plan(30);
    const res = await assign(owner, p);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const cfg = await configuration(owner);
    const rows = (cfg.plans as any[]).filter((r) => r.is_live);
    expect(rows.map((r) => [r.id, Number(r.membership_plan_id), r.status, r.added_to_cart]))
      .toEqual([[res.body.id, p, 'in_cart', false]]);
  });

  it('with an In Cart plan: the new plan is a second row in the same cart, last, and the first is kept', async () => {
    const owner = await member();
    const first = await plan(30);
    const a = await assign(owner, first);
    expect(a.status).toBe(201);
    const [setId] = await inCartSets(owner);

    const second = await plan(50);
    const b = await assign(owner, second);
    expect(b.status, JSON.stringify(b.body)).toBe(201);
    expect(Number(b.body.membership_plan_id)).toBe(second);
    expect(b.body.status).toBe('in_cart');

    expect(await inCartSets(owner)).toEqual([setId]);
    expect((await setPlans(setId)).map((r: any) => Number(r.membership_plan_id))).toEqual([first, second]);
    const cfg = await configuration(owner);
    const live = (cfg.plans as any[]).filter((r) => r.is_live);
    expect(live.map((r) => [r.id, Number(r.membership_plan_id), r.status])).toEqual([
      [a.body.id, first, 'in_cart'], [b.body.id, second, 'in_cart'],
    ]);
    expect(live.map((r) => r.added_to_cart)).toEqual([false, true]);
    // Never a separate snapshot block: the cart reports no plan that is not an assignment.
    expect((cfg.product_sets as any[]).flatMap((ps) => ps.added_plans ?? [])).toEqual([]);
  });

  it('with an Active plan and a cart: the new row joins the cart beside both, and is listed last', async () => {
    const owner = await member();
    const running = await plan(30);
    const um = await createTestDraftAssignment(gymId, owner, running);
    await activateTestAssignment(gymId, um);
    const draft = await staff('post', '/product-sets/draft').send({ member_id: owner });
    expect(draft.status, JSON.stringify(draft.body)).toBeLessThan(300);
    const [setId] = await inCartSets(owner);

    const second = await plan(50);
    const promo = await promotion(second);
    const b = await assign(owner, second, { promotion_ids: [promo] });
    expect(b.status, JSON.stringify(b.body)).toBe(201);
    expect(await inCartSets(owner)).toEqual([setId]);
    // Its Promotion is applied onto its own plan snapshot (a Draft reference).
    const { rows: promos } = await db.query<any>(
      `SELECT promotion_id FROM plan_promotion_snapshots WHERE plan_snapshot_id = ? AND status = 'applied'`, [b.body.id]);
    expect(promos.map((r: any) => Number(r.promotion_id))).toEqual([promo]);

    const third = await plan(70);
    const c = await assign(owner, third);
    expect(c.status, JSON.stringify(c.body)).toBe(201);

    const cfg = await configuration(owner);
    const live = (cfg.plans as any[]).filter((r) => r.is_live);
    expect(live.map((r) => [Number(r.membership_plan_id), r.status])).toEqual([
      [running, 'active'], [second, 'in_cart'], [third, 'in_cart'],
    ]);
  });

  it('follows the checkout: Pending Payment at Save & Pay, Active once paid', async () => {
    const owner = await member();
    const first = await plan(0);
    const a = await assign(owner, first);
    const second = await plan(0);
    const b = await assign(owner, second);
    expect(b.status).toBe(201);
    const [setId] = await inCartSets(owner);
    const act = await staff('post', `/product-sets/${setId}/activate`).send({});
    expect(act.status, JSON.stringify(act.body)).toBe(200);
    const cfg = await configuration(owner);
    const byId = new Map((cfg.plans as any[]).map((r) => [r.id, r]));
    expect(byId.get(a.body.id)?.status).toBe('active');
    expect(byId.get(b.body.id)?.status).toBe('active');
    expect(byId.get(b.body.id)?.added_to_cart).toBe(false);
    const { rows } = await db.query<any>('SELECT assignment_status FROM plan_snapshots WHERE id = ?', [b.body.id]);
    expect(rows[0].assignment_status).toBe('active');
  });

  it('moves to Pending Payment with the cart at Save & Pay', async () => {
    const owner = await member();
    await assign(owner, await plan(30));
    const b = await assign(owner, await plan(50));
    const [setId] = await inCartSets(owner);
    const pay = await staff('post', `/product-sets/${setId}/save-and-pay`).send({ method: 'members_app' });
    expect(pay.status, JSON.stringify(pay.body)).toBeLessThan(300);
    const row = ((await configuration(owner)).plans as any[]).find((r) => r.id === b.body.id);
    expect(row.status).toBe('pending_payment');
    const { rows } = await db.query<any>('SELECT assignment_status FROM plan_snapshots WHERE id = ?', [b.body.id]);
    expect(rows[0].assignment_status).toBe('pending_payment');
  });

  it('deleting the added row takes only that plan off the cart', async () => {
    const owner = await member();
    const first = await plan(30);
    const a = await assign(owner, first);
    const b = await assign(owner, await plan(50));
    const [setId] = await inCartSets(owner);
    const del = await staff('delete', `/user-memberships/${b.body.id}/draft`);
    expect(del.status).toBe(204);
    expect(await inCartSets(owner)).toEqual([setId]);
    expect((await setPlans(setId)).map((r: any) => Number(r.membership_plan_id))).toEqual([first]);
    const live = ((await configuration(owner)).plans as any[]).filter((r) => r.is_live);
    expect(live.map((r) => r.id)).toEqual([a.body.id]);
  });

  it('keeps tenants apart', async () => {
    const owner = await member();
    await assign(owner, await plan(30));
    const other = await staff('post', `/membership-plans/${await plan(40)}/assign`, otherGymId).send({
      owner_member_id: owner, beneficiary_member_ids: [owner], starts_at: TODAY, promotion_ids: [],
    });
    expect(other.status).toBe(404);
  });
});
