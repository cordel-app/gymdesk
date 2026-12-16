// #4471 stage 9 — whether a member's cart is one staff are still setting up (#2895,
// `awaitsStaffSetup()`) is read over every plan the cart carries, never over its first plan alone.
// A member with a running plan opens a cart in the Members App; it links that plan unchanged first.
// Staff then assign a new plan into it (#4434), which the cart carries after the running one. Before
// this stage the cart read as the member's own only because its first plan is a shared link: the
// member could pay or discard the plan staff were still preparing. A cart whose first plan was the
// staff's already read as awaiting staff setup. Now both orders do. A cart that carries no staff
// plan (the member's own products, or the member's own plan) is still the member's.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { verifyToken } from '@clerk/backend';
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

/** Who the mocked Clerk token resolves to, set per call (a `/me` route may verify once or twice). */
const signedInAs = (sub: string) => vi.mocked(verifyToken).mockReset().mockResolvedValue({ sub } as any);
const staff = (method: 'post' | 'get', path: string, gym = gymId) => {
  signedInAs('test-user-id');
  return (request as any)[method](path).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym);
};
const as = (clerk: string, method: 'get' | 'post' | 'delete', path: string, gym = gymId) => {
  signedInAs(clerk);
  return (request as any)[method](path).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym);
};

async function member(gym = gymId): Promise<{ clerk: string; id: number }> {
  const clerk = `ssp-${uniq()}`;
  await createTestMembership(gym, 'member', clerk);
  const { insertId } = await db.query('INSERT INTO members (gym_id, name, email, clerk_user_id) VALUES (?, ?, ?, ?)',
    [gym, 'SSP Member', `${clerk}@t.com`, clerk]);
  return { clerk, id: Number(insertId) };
}
async function plan(price: number): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO membership_plans (gym_id, name, lifecycle_status, enrollment_status, member_limit,
        free_periods, paid_periods, bonus_periods, pay_beforehand_periods)
     VALUES (?, ?, 'active', 'public', '1', NULL, 6, 0, 0)`, [gymId, `SSP-Plan-${uniq()}`]);
  await db.query(`INSERT INTO membership_plan_prices (gym_id, membership_plan_id, price, valid_from, status) VALUES (?, ?, ?, '2020-01-01', 'active')`,
    [gymId, insertId, price]);
  await db.query(`INSERT INTO billing_policies (gym_id, membership_plan_id, recurring_billing_interval, recurring_billing_unit) VALUES (?, ?, 1, 'month')`,
    [gymId, insertId]);
  return Number(insertId);
}
async function withRunningPlan(): Promise<{ clerk: string; id: number }> {
  const m = await member();
  signedInAs('test-user-id');
  const um = await createTestDraftAssignment(gymId, m.id, await plan(30));
  await activateTestAssignment(gymId, um);
  return m;
}
/** The member opens their own cart in the Members App. */
async function memberCart(m: { clerk: string }): Promise<number> {
  const res = await as(m.clerk, 'post', '/me/product-sets/draft');
  expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
  return Number(res.body.id);
}
async function staffAssigns(owner: number, planId: number) {
  const res = await staff('post', `/membership-plans/${planId}/assign`).send({
    owner_member_id: owner, beneficiary_member_ids: [owner], starts_at: TODAY, promotion_ids: [],
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
}
const setStatus = async (id: number) =>
  (await db.query<any>('SELECT status FROM product_sets WHERE id = ?', [id])).rows[0]?.status;

beforeAll(async () => {
  gymId = await createTestGym('Staff setup over every plan gym');
  await createTestMembership(gymId, 'admin');
  otherGymId = await createTestGym('Staff setup over every plan other gym');
  await createTestMembership(otherGymId, 'admin');
});
afterAll(async () => {
  signedInAs('test-user-id');
  await cleanupTestGyms();
  await db.end();
});

describe('#4471 stage 9 — a cart awaits staff setup when any plan it carries is staff-assigned', () => {
  it('a member cart linking the running plan first, with a staff plan assigned into it, awaits staff setup', async () => {
    const m = await withRunningPlan();
    const cartId = await memberCart(m);
    await staffAssigns(m.id, await plan(50));

    const read = await as(m.clerk, 'get', `/me/product-sets/${cartId}`);
    expect(read.status, JSON.stringify(read.body)).toBe(200);
    expect(read.body.awaiting_staff_setup).toBe(true);

    // The member may not discard it, nor start another purchase beside it.
    const discard = await as(m.clerk, 'delete', `/me/product-sets/${cartId}`);
    expect(discard.status).toBe(409);
    expect(discard.body.error).toBe('awaiting_staff_setup');
    expect(await setStatus(cartId)).toBe('in_cart');
    const reopen = await as(m.clerk, 'post', '/me/product-sets/draft');
    expect(reopen.status).toBe(409);
    expect(reopen.body.error).toBe('awaiting_staff_setup');
    const addPlan = await as(m.clerk, 'post', `/me/membership-plans/${await plan(20)}/assign`).send({});
    expect(addPlan.status).toBe(409);
    expect(addPlan.body.error).toBe('awaiting_staff_setup');
  });

  it('a member cart whose first plan is the staff plan awaits staff setup (unchanged)', async () => {
    const m = await member();
    const cartId = await memberCart(m);
    await staffAssigns(m.id, await plan(50));
    const { rows } = await db.query<any>(
      `SELECT id FROM product_sets WHERE gym_id = ? AND owner_member_id = ? AND status = 'in_cart'`, [gymId, m.id]);
    expect(rows.map((r: any) => Number(r.id))).toEqual([cartId]);

    const read = await as(m.clerk, 'get', `/me/product-sets/${cartId}`);
    expect(read.status).toBe(200);
    expect(read.body.awaiting_staff_setup).toBe(true);
  });

  it('a member cart with no staff plan is still the member\'s, also once the member adds a plan of their own', async () => {
    const m = await withRunningPlan();
    const cartId = await memberCart(m);
    const first = await as(m.clerk, 'get', `/me/product-sets/${cartId}`);
    expect(first.status).toBe(200);
    expect(first.body.awaiting_staff_setup).toBe(false);

    const own = await as(m.clerk, 'post', `/me/membership-plans/${await plan(20)}/assign`).send({});
    expect(own.status, JSON.stringify(own.body)).toBeLessThan(300);
    const after = await as(m.clerk, 'get', `/me/product-sets/${cartId}`);
    expect(after.status).toBe(200);
    expect(after.body.awaiting_staff_setup).toBe(false);
    const reopen = await as(m.clerk, 'post', '/me/product-sets/draft');
    expect(reopen.status).toBe(200);
    expect(Number(reopen.body.id)).toBe(cartId);
  });

  it('keeps tenants apart', async () => {
    const m = await withRunningPlan();
    const cartId = await memberCart(m);
    await staffAssigns(m.id, await plan(50));
    const stranger = await member(otherGymId);
    const res = await as(stranger.clerk, 'get', `/me/product-sets/${cartId}`, otherGymId);
    expect(res.status).toBe(404);
  });
});
