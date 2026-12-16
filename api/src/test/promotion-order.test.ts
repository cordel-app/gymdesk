// #4491: staff order the gym's Promotions by dragging them in the Promotions
// section; the order is persisted (`promotions.position`, written by
// `PUT /promotions/order`), is the only order the Promotions list has (a
// column header no longer sorts it), and is the order the Promotions available
// to apply are offered in, in the Admin's picker and in the Members App alike.

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { verifyToken } from '@clerk/backend';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';

let gymId: string;
let otherGymId: string;
let otherPromotionId: number;
let planId: number;
let memberUserId: string;
const ids: Record<string, number> = {};

const asAdmin = (req: any, gym = gymId) => req.set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym);
const putOrder = (order: unknown, gym = gymId) =>
  asAdmin(request.put('/promotions/order'), gym).send({ order });
const listNames = async (query = '') =>
  (await asAdmin(request.get(`/promotions${query}`))).body.map((p: { name: string }) => p.name);

async function createPromotion(name: string, gym = gymId): Promise<number> {
  const res = await asAdmin(request.post('/promotions'), gym).send({
    name, starts_at: '2026-01-01', ends_at: '2099-12-31', only_applicable_for_new_members: false,
  });
  expect(res.status).toBe(201);
  return res.body.id;
}

/** Makes a Promotion one the Members App offers for `planId`. */
async function offerForPlan(promotionId: number) {
  await db.query('INSERT INTO promotion_membership_plans (gym_id, promotion_id, membership_plan_id) VALUES (?, ?, ?)',
    [gymId, promotionId, planId]);
  await db.query(
    `INSERT INTO promotion_membership_fee_benefits (gym_id, promotion_id, duration_months, enabled, action, value)
     VALUES (?, ?, 3, 1, 'percentage_discount', 50)`, [gymId, promotionId]);
}

beforeAll(async () => {
  gymId = await createTestGym('Promotion Order Gym');
  await createTestMembership(gymId, 'admin');
  otherGymId = await createTestGym('Promotion Order Other Gym');
  await createTestMembership(otherGymId, 'admin');

  const { insertId } = await db.query(
    `INSERT INTO membership_plans (gym_id, name, lifecycle_status, enrollment_status, member_limit)
     VALUES (?, 'Promotion Order Plan', 'active', 'public', '1')`, [gymId]);
  planId = insertId;
  await db.query(`INSERT INTO membership_plan_prices (gym_id, membership_plan_id, price, valid_from, status)
                  VALUES (?, ?, 40, '2020-01-01', 'active')`, [gymId, planId]);
  await db.query(`INSERT INTO billing_policies (gym_id, membership_plan_id, recurring_billing_interval, recurring_billing_unit)
                  VALUES (?, ?, 1, 'month')`, [gymId, planId]);

  // Created in a non-alphabetical order, so an order by name cannot pass for the set one.
  for (const name of ['Summer', 'Autumn', 'Winter', 'Spring']) ids[name] = await createPromotion(name);
  for (const name of ['Summer', 'Autumn', 'Winter']) await offerForPlan(ids[name]);
  // Spring is inactive: hidden by the Active filter, but it still holds its slot.
  await db.query("UPDATE promotions SET lifecycle_status = 'inactive' WHERE id = ?", [ids.Spring]);
  otherPromotionId = await createPromotion('Other Gym Promotion', otherGymId);

  memberUserId = `promotion-order-member-${Date.now()}`;
  await db.query('INSERT INTO members (gym_id, name, email, clerk_user_id) VALUES (?, ?, ?, ?)',
    [gymId, 'Order Member', `${memberUserId}@test.com`, memberUserId]);
  await createTestMembership(gymId, 'member', memberUserId);
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

describe('Promotion display order', () => {
  it('appends a new Promotion after the gym\'s last one and lists in that order', async () => {
    expect(await listNames()).toEqual(['Summer', 'Autumn', 'Winter', 'Spring']);
  });

  it('persists a new order and lists the Promotions in it', async () => {
    const res = await putOrder([ids.Winter, ids.Summer, ids.Autumn, ids.Spring]);
    expect(res.status).toBe(200);
    expect(res.body.map((r: { id: number }) => r.id)).toEqual([ids.Winter, ids.Summer, ids.Autumn, ids.Spring]);
    expect(await listNames()).toEqual(['Winter', 'Summer', 'Autumn', 'Spring']);
  });

  it('reorders a filtered view inside its own slots, never moving a hidden Promotion', async () => {
    expect(await listNames('?lifecycle_status=active')).toEqual(['Winter', 'Summer', 'Autumn']);
    expect((await putOrder([ids.Autumn, ids.Winter, ids.Summer])).status).toBe(200);
    expect(await listNames()).toEqual(['Autumn', 'Winter', 'Summer', 'Spring']);
  });

  it('no longer sorts by a column', async () => {
    expect(await listNames('?sort=name&dir=asc')).toEqual(['Autumn', 'Winter', 'Summer', 'Spring']);
  });

  it('offers the Promotions available for a plan in the set order in the Admin\'s picker', async () => {
    expect(await listNames(`?lifecycle_status=active&membership_plan_id=${planId}`))
      .toEqual(['Autumn', 'Winter', 'Summer']);
  });

  it('offers the Promotions available for a plan in the set order in the Members App', async () => {
    vi.mocked(verifyToken).mockResolvedValueOnce({ sub: memberUserId } as any);
    const res = await request.get('/me/membership-plans').set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);
    expect(res.status).toBe(200);
    const plan = res.body.plans.find((p: { id: number }) => p.id === planId);
    expect(plan.promotions.map((p: { name: string }) => p.name)).toEqual(['Autumn', 'Winter', 'Summer']);
  });

  it('places a duplicate at the end', async () => {
    const res = await asAdmin(request.post(`/promotions/${ids.Winter}/duplicate`));
    expect(res.status).toBe(201);
    expect((await listNames()).at(-1)).toBe('Winter (Copy)');
    await db.query("UPDATE promotions SET lifecycle_status = 'deleted' WHERE id = ?", [res.body.id]);
  });

  it('refuses an unknown, repeated or another gym\'s id and moves nothing', async () => {
    expect((await putOrder([ids.Summer, ids.Summer])).status).toBe(400);
    expect((await putOrder([ids.Summer, 999999999])).status).toBe(400);
    expect((await putOrder([ids.Summer, otherPromotionId])).status).toBe(400);
    expect((await putOrder([])).status).toBe(400);
    expect((await putOrder('nope')).status).toBe(400);
    expect(await listNames()).toEqual(['Autumn', 'Winter', 'Summer', 'Spring']);
  });

  it('requires authentication and the admin role', async () => {
    const unauth = await request.put('/promotions/order').set('x-gym-id', gymId).send({ order: [ids.Summer] });
    expect(unauth.status).toBe(401);
    const userId = `promotion-order-trainer-${Date.now()}`;
    await createTestMembership(gymId, 'trainer_performance', userId);
    vi.mocked(verifyToken).mockResolvedValueOnce({ sub: userId } as any);
    const res = await request.put('/promotions/order').set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId)
      .send({ order: [ids.Summer, ids.Winter] });
    expect(res.status).toBe(403);
  });
});
