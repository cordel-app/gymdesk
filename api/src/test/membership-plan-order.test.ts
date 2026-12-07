// #3989: staff order the gym's Membership Plans by dragging them in the Plans
// section; the order is persisted (`membership_plans.position`, written by
// `PUT /membership-plans/order`), is the Plans list's default order and is the
// order the Members App lists the plans a member may choose.

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { verifyToken } from '@clerk/backend';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';

let gymId: string;
let otherGymId: string;
let otherPlanId: number;
const ids: Record<string, number> = {};

const asAdmin = (req: any, gym = gymId) => req.set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym);
const putOrder = (order: unknown, gym = gymId) =>
  asAdmin(request.put('/membership-plans/order'), gym).send({ order });
const listNames = async (query = '') =>
  (await asAdmin(request.get(`/membership-plans${query}`))).body.map((p: { name: string }) => p.name);

async function createPlan(name: string, gym = gymId): Promise<number> {
  const res = await asAdmin(request.post('/membership-plans'), gym).send({ name, lifecycle_status: 'active', enrollment_status: 'public' });
  expect(res.status).toBe(201);
  return res.body.id;
}

beforeAll(async () => {
  gymId = await createTestGym('Plan Order Gym');
  await createTestMembership(gymId, 'admin');
  otherGymId = await createTestGym('Plan Order Other Gym');
  await createTestMembership(otherGymId, 'admin');
  for (const name of ['Gold', 'Basic', 'Premium', 'Student']) ids[name] = await createPlan(name);
  // Student is staff-only: hidden from members, but it still holds its slot.
  await db.query("UPDATE membership_plans SET lifecycle_status = 'draft' WHERE id = ?", [ids.Student]);
  otherPlanId = await createPlan('Other Gym Plan', otherGymId);
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

describe('Plan display order', () => {
  it('appends a new plan after the gym\'s last one and lists in that order by default', async () => {
    expect(await listNames()).toEqual(['Gold', 'Basic', 'Premium', 'Student']);
  });

  it('persists a new order and lists the plans in it', async () => {
    const res = await putOrder([ids.Premium, ids.Gold, ids.Basic, ids.Student]);
    expect(res.status).toBe(200);
    expect(res.body.map((r: { id: number }) => r.id)).toEqual([ids.Premium, ids.Gold, ids.Basic, ids.Student]);
    expect(await listNames()).toEqual(['Premium', 'Gold', 'Basic', 'Student']);
  });

  it('reorders a filtered view inside its own slots, never moving a hidden plan', async () => {
    // The Active view shows Premium, Gold, Basic; Basic is dragged to the top.
    expect(await listNames('?lifecycle_status=active')).toEqual(['Premium', 'Gold', 'Basic']);
    expect((await putOrder([ids.Basic, ids.Premium, ids.Gold])).status).toBe(200);
    expect(await listNames()).toEqual(['Basic', 'Premium', 'Gold', 'Student']);
  });

  it('still sorts by a clicked column header', async () => {
    expect(await listNames('?sort=name&order=asc')).toEqual(['Basic', 'Gold', 'Premium', 'Student']);
  });

  it('places a duplicate at the end', async () => {
    const res = await asAdmin(request.post(`/membership-plans/${ids.Gold}/duplicate`));
    expect(res.status).toBe(201);
    expect((await listNames()).at(-1)).toBe('Gold (Copy)');
    await db.query('UPDATE membership_plans SET deleted_at = UTC_TIMESTAMP() WHERE id = ?', [res.body.id]);
  });

  it('lists the Members App\'s plans in the configured order', async () => {
    const userId = `plan-order-member-${Date.now()}`;
    await db.query('INSERT INTO members (gym_id, name, email, clerk_user_id) VALUES (?, ?, ?, ?)',
      [gymId, 'Order Member', `${userId}@test.com`, userId]);
    await createTestMembership(gymId, 'member', userId);
    vi.mocked(verifyToken).mockResolvedValueOnce({ sub: userId } as any);
    const res = await request.get('/me/membership-plans').set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);
    expect(res.status).toBe(200);
    expect(res.body.plans.map((p: { name: string }) => p.name)).toEqual(['Basic', 'Premium', 'Gold']);
  });

  it('refuses an unknown, repeated or another gym\'s id and moves nothing', async () => {
    expect((await putOrder([ids.Gold, ids.Gold])).status).toBe(400);
    expect((await putOrder([ids.Gold, 999999999])).status).toBe(400);
    expect((await putOrder([ids.Gold, otherPlanId])).status).toBe(400);
    expect((await putOrder([])).status).toBe(400);
    expect((await putOrder('nope')).status).toBe(400);
    expect(await listNames()).toEqual(['Basic', 'Premium', 'Gold', 'Student']);
  });

  it('requires authentication and the admin role', async () => {
    const unauth = await request.put('/membership-plans/order').set('x-gym-id', gymId).send({ order: [ids.Gold] });
    expect(unauth.status).toBe(401);
    const userId = `plan-order-trainer-${Date.now()}`;
    await createTestMembership(gymId, 'trainer_performance', userId);
    vi.mocked(verifyToken).mockResolvedValueOnce({ sub: userId } as any);
    const res = await request.put('/membership-plans/order').set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId)
      .send({ order: [ids.Gold, ids.Basic] });
    expect(res.status).toBe(403);
  });
});
