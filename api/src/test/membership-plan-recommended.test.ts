// #3991: staff mark a Membership Plan as Recommended (`membership_plans.recommended`,
// Off by default); the Members App's plan catalogue reports the persisted flag
// so its list of plans to choose shows a Recommended chip.

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { verifyToken } from '@clerk/backend';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';

let gymId: string;
let otherGymId: string;

const asAdmin = (req: any, gym = gymId) => req.set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym);

async function createPlan(name: string, extra: Record<string, unknown> = {}): Promise<any> {
  const res = await asAdmin(request.post('/membership-plans'))
    .send({ name, lifecycle_status: 'active', enrollment_status: 'public', ...extra });
  expect(res.status).toBe(201);
  return res.body;
}

async function memberCatalogue(): Promise<Array<{ name: string; recommended: boolean }>> {
  const userId = `plan-recommended-member-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  await db.query('INSERT INTO members (gym_id, name, email, clerk_user_id) VALUES (?, ?, ?, ?)',
    [gymId, 'Recommended Member', `${userId}@test.com`, userId]);
  await createTestMembership(gymId, 'member', userId);
  vi.mocked(verifyToken).mockResolvedValueOnce({ sub: userId } as any);
  const res = await request.get('/me/membership-plans').set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);
  expect(res.status).toBe(200);
  return res.body.plans;
}

beforeAll(async () => {
  gymId = await createTestGym('Plan Recommended Gym');
  await createTestMembership(gymId, 'admin');
  otherGymId = await createTestGym('Plan Recommended Other Gym');
  await createTestMembership(otherGymId, 'admin');
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

describe('Membership Plan Recommended flag', () => {
  it('is Off for a new plan that does not name it', async () => {
    const plan = await createPlan('Basic');
    expect(Number(plan.recommended)).toBe(0);
  });

  it('is set on create and toggled by a partial update, kept when absent', async () => {
    const plan = await createPlan('Gold', { recommended: true });
    expect(Number(plan.recommended)).toBe(1);

    // An unrelated edit keeps it.
    const renamed = await asAdmin(request.put(`/membership-plans/${plan.id}`)).send({ name: 'Gold Plus' });
    expect(renamed.status).toBe(200);
    expect(Number(renamed.body.recommended)).toBe(1);

    const off = await asAdmin(request.put(`/membership-plans/${plan.id}`)).send({ recommended: false });
    expect(off.status).toBe(200);
    expect(Number(off.body.recommended)).toBe(0);

    const on = await asAdmin(request.put(`/membership-plans/${plan.id}`)).send({ recommended: 1 });
    expect(Number(on.body.recommended)).toBe(1);
    const reread = await asAdmin(request.get(`/membership-plans/${plan.id}`));
    expect(Number(reread.body.recommended)).toBe(1);
  });

  it('refuses a value that is not a boolean and changes nothing', async () => {
    const plan = await createPlan('Silver', { recommended: true });
    for (const bad of ['false', 'yes', 2, null]) {
      const res = await asAdmin(request.put(`/membership-plans/${plan.id}`)).send({ recommended: bad });
      expect(res.status).toBe(400);
    }
    expect((await asAdmin(request.post('/membership-plans')).send({ name: 'Bad', recommended: 'true' })).status).toBe(400);
    const reread = await asAdmin(request.get(`/membership-plans/${plan.id}`));
    expect(Number(reread.body.recommended)).toBe(1);
  });

  it('does not let another gym change it', async () => {
    const plan = await createPlan('Isolated');
    const res = await asAdmin(request.put(`/membership-plans/${plan.id}`), otherGymId).send({ recommended: true });
    expect(res.status).toBe(404);
    const reread = await asAdmin(request.get(`/membership-plans/${plan.id}`));
    expect(Number(reread.body.recommended)).toBe(0);
  });

  it('a duplicate starts Off', async () => {
    const plan = await createPlan('Premium', { recommended: true });
    const dup = await asAdmin(request.post(`/membership-plans/${plan.id}/duplicate`));
    expect(dup.status).toBe(201);
    expect(Number(dup.body.recommended)).toBe(0);
    await db.query('UPDATE membership_plans SET deleted_at = UTC_TIMESTAMP() WHERE id = ?', [dup.body.id]);
  });

  it('reports the persisted flag in the Members App catalogue', async () => {
    const plans = await memberCatalogue();
    const byName = Object.fromEntries(plans.map((p) => [p.name, p.recommended]));
    expect(byName['Gold Plus']).toBe(true);
    expect(byName['Silver']).toBe(true);
    expect(byName['Premium']).toBe(true);
    expect(byName['Basic']).toBe(false);
    expect(byName['Isolated']).toBe(false);
  });
});
