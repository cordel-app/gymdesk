import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';

// #4725 (reversing #1965): the Member card's Training Plans and the global Assigned Training
// Plans list both report the assignment row's own name and status, exactly as stored. The
// Training Plan's name and status never stand in for them.

let gymId: string;
let otherGymId: string;
let memberId: number;

interface Assigned { planId: number; assignmentId: number }

async function assign(
  plan: { name: string; status: string }, assignment: { name: string | null; status: string },
): Promise<Assigned> {
  const { insertId: planId } = await db.query(
    `INSERT INTO training_plans (gym_id, member_id, name, status, start_date) VALUES (?, ?, ?, ?, CURRENT_DATE)`,
    [gymId, memberId, plan.name, plan.status],
  );
  return { planId, assignmentId: await addAssignment(planId, assignment) };
}

async function addAssignment(planId: number, a: { name: string | null; status: string }): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO member_training_plans (gym_id, member_id, training_plan_id, name, status) VALUES (?, ?, ?, ?, ?)`,
    [gymId, memberId, planId, a.name, a.status],
  );
  return insertId;
}

const get = (path: string, gym = gymId) =>
  request.get(path).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym);

async function memberRow(assignmentId: number) {
  const res = await get(`/members/${memberId}/member-training-plans`);
  expect(res.status).toBe(200);
  return res.body.find((r: any) => r.id === assignmentId);
}

async function globalRows(planId: number, query = '') {
  const res = await get(`/training-plans?member_id=${memberId}&limit=100${query}`);
  expect(res.status).toBe(200);
  return res.body.items.filter((r: any) => r.id === planId);
}

beforeAll(async () => {
  gymId = await createTestGym('MTP Status Gym');
  otherGymId = await createTestGym('MTP Status Other Gym');
  await createTestMembership(gymId, 'admin');
  await createTestMembership(otherGymId, 'admin');
  const { insertId } = await db.query(
    `INSERT INTO members (gym_id, name, email) VALUES (?, 'Status Member', ?)`,
    [gymId, `mtp-status-${Date.now()}@test.com`],
  );
  memberId = insertId;
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

describe('the assignment row is the source of Name and Status in both Admin views (#4725)', () => {
  it.each([
    ['completed', 'active'],
    ['expired', 'active'],
    ['active', 'cancelled'],
    ['active', 'completed'],
    ['active', 'active'],
  ])('plan %s / assignment %s: both views report the assignment', async (planStatus, status) => {
    const name = `Assignment ${planStatus}-${status}`;
    const { planId, assignmentId } = await assign({ name: 'Plan name', status: planStatus }, { name, status });

    expect(await memberRow(assignmentId)).toMatchObject({ training_plan_id: planId, name, status });
    const rows = await globalRows(planId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ member_training_plan_id: assignmentId, member_training_plan_name: name, member_training_plan_status: status });
  });

  it.each([[null], ['']])('an assignment name stored as %j is reported as it is, not as the plan name', async (name) => {
    const { planId, assignmentId } = await assign({ name: 'Never shown', status: 'active' }, { name, status: 'active' });
    expect((await memberRow(assignmentId)).name).toBe(name);
    const [row] = await globalRows(planId);
    expect(row).toMatchObject({ member_training_plan_id: assignmentId, member_training_plan_name: name });
  });

  it('a plan with several assignment rows is listed once, on its latest assignment', async () => {
    const { planId } = await assign({ name: 'Twice', status: 'active' }, { name: 'First', status: 'cancelled' });
    const latest = await addAssignment(planId, { name: 'Second', status: 'active' });
    const rows = await globalRows(planId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ member_training_plan_id: latest, member_training_plan_name: 'Second', member_training_plan_status: 'active' });
  });

  it('a Draft that was never assigned has no assignment to report and is still listed as a draft', async () => {
    const { insertId: planId } = await db.query(
      `INSERT INTO training_plans (gym_id, member_id, name, status, start_date) VALUES (?, ?, 'Unassigned draft', 'draft', CURRENT_DATE)`,
      [gymId, memberId],
    );
    const rows = await globalRows(planId, '&status=active,draft&name=Unassigned');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      name: 'Unassigned draft', status: 'draft', member_training_plan_id: null, member_training_plan_name: null, member_training_plan_status: null,
    });
  });
});

describe('GET /training-plans filters and sorts by the values it shows (#4725)', () => {
  it('filters by the assignment status, cancelled included', async () => {
    const { planId } = await assign({ name: 'P', status: 'completed' }, { name: 'Filtered', status: 'cancelled' });
    expect(await globalRows(planId, '&status=cancelled')).toHaveLength(1);
    expect(await globalRows(planId, '&status=completed')).toHaveLength(0);
  });

  it('searches the assignment name, not the plan name it differs from', async () => {
    const { planId } = await assign({ name: 'Zebra plan', status: 'active' }, { name: 'Giraffe assignment', status: 'active' });
    expect(await globalRows(planId, '&name=Giraffe')).toHaveLength(1);
    expect(await globalRows(planId, '&name=Zebra')).toHaveLength(0);
  });

  it('sorts by the assignment name and status', async () => {
    const a = await assign({ name: 'Sort Z', status: 'active' }, { name: 'Sort A', status: 'completed' });
    const b = await assign({ name: 'Sort Y', status: 'completed' }, { name: 'Sort B', status: 'active' });
    const order = async (sort: string) =>
      (await get(`/training-plans?name=Sort&sort=${sort}&dir=asc`)).body.items.map((r: any) => r.id);
    expect(await order('name')).toEqual([a.planId, b.planId]);
    expect(await order('status')).toEqual([b.planId, a.planId]);
  });
});

describe('tenant isolation', () => {
  it("serves neither view another gym's member", async () => {
    const member = await get(`/members/${memberId}/member-training-plans`, otherGymId);
    expect(member.status).toBe(200);
    expect(member.body).toEqual([]);
    const global = await get(`/training-plans?member_id=${memberId}`, otherGymId);
    expect(global.body.items).toEqual([]);
  });
});
