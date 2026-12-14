// #4401 — the Member card's configuration read says which running assignment an in-flight plan
// replaces in the view: only the one an `⋮ → Edit` Draft is a copy of. Adding another instance of
// the same Membership Plan replaces nothing, so the active instance stays listed beside it.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import {
  TEST_AUTH_HEADER, activateTestAssignment, cleanupTestGyms, createTestDraftAssignment,
  createTestGym, createTestMembership, request,
} from './helpers';

let gymId: string;
let otherGymId: string;
const uniq = () => `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

beforeAll(async () => {
  gymId = await createTestGym('Plan Lineage Gym');
  otherGymId = await createTestGym('Plan Lineage Other Gym');
  await createTestMembership(gymId, 'admin');
  await createTestMembership(otherGymId, 'admin');
});
afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

const post = (path: string, body: object = {}) =>
  request.post(path).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId).send(body);
const configuration = (memberId: number, gym = gymId) =>
  request.get(`/user-memberships/member/${memberId}/configuration`)
    .set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym);

async function activeAssignment() {
  const { insertId: planId } = await db.query(
    `INSERT INTO membership_plans (gym_id, name, lifecycle_status, enrollment_status, member_limit)
     VALUES (?, ?, 'active', 'public', '1')`, [gymId, `Plan-${uniq()}`]);
  const { insertId: memberId } = await db.query(
    'INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)', [gymId, 'Lineage', `ln-${uniq()}@test.com`]);
  const umId = await createTestDraftAssignment(gymId, memberId, planId);
  await activateTestAssignment(gymId, umId);
  return { planId: Number(planId), memberId: Number(memberId), umId: Number(umId) };
}

describe('GET /user-memberships/member/:id/configuration — edits_assignment_id', () => {
  it('names the running assignment an ⋮ → Edit Draft copies', async () => {
    const { memberId, umId } = await activeAssignment();
    const draft = await post(`/user-memberships/${umId}/edit-draft`);
    expect(draft.status).toBe(201);

    const res = await configuration(memberId);
    expect(res.status).toBe(200);
    const byId = new Map(res.body.plans.map((p: any) => [p.id, p]));
    expect((byId.get(draft.body.id) as any).edits_assignment_id).toBe(umId);
    expect((byId.get(umId) as any).edits_assignment_id).toBeNull();
  });

  it('names nothing for another instance of the same plan, and both instances are listed', async () => {
    const { planId, memberId, umId } = await activeAssignment();
    const added = await post(`/membership-plans/${planId}/assign`, {
      owner_member_id: memberId,
      beneficiary_member_ids: [memberId],
      starts_at: new Date().toISOString().slice(0, 10),
    });
    expect(added.status).toBeLessThan(300);

    const res = await configuration(memberId);
    expect(res.status).toBe(200);
    const live = res.body.plans.filter((p: any) => p.is_live);
    expect(live.map((p: any) => p.membership_plan_id)).toEqual([planId, planId]);
    expect(live.find((p: any) => p.id === umId).status).toBe('active');
    const cart = live.find((p: any) => p.id !== umId);
    expect(cart.status).toBe('in_cart');
    expect(cart.edits_assignment_id).toBeNull();
  });

  it('is tenant-scoped', async () => {
    const { memberId } = await activeAssignment();
    expect((await configuration(memberId, otherGymId)).status).toBe(404);
  });
});
