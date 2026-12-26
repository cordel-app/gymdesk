// #4785: Front Desk does not open Members' nutrition or personal goals. Every other role
// keeps what it had, and a person with several profiles keeps what any of them gives.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import {
  TEST_AUTH_HEADER, TEST_USER_ID, cleanupTestGyms, createTestGym, createTestMembership, request,
} from './helpers';

let gymId: string;
let memberId: number;
let planId: number;
let goalId: number;

const get = (path: string) => request.get(path).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);

/** The signed-in user's role in the gym, and the profiles of their Staff record. */
async function actAs(role: string, profiles: string[] = []) {
  await db.query('DELETE FROM staff_profiles WHERE gym_id = ?', [gymId]);
  await db.query('DELETE FROM staff WHERE gym_id = ?', [gymId]);
  await db.query('DELETE FROM gym_memberships WHERE gym_id = ? AND user_id = ?', [gymId, TEST_USER_ID]);
  await createTestMembership(gymId, role as any);
  if (profiles.length === 0) return;
  const { rows: [{ id: membershipId }] } = await db.query<{ id: number }>(
    'SELECT id FROM gym_memberships WHERE gym_id = ? AND user_id = ?', [gymId, TEST_USER_ID]);
  const { insertId } = await db.query(
    `INSERT INTO staff (gym_id, gym_membership_id, first_name, last_name, email, profile, hire_date)
     VALUES (?, ?, 'Two', 'Profiles', ?, ?, '2025-01-01')`,
    [gymId, membershipId, `two-profiles-${Date.now()}@test.local`, profiles[0]]);
  for (const profile of profiles) {
    await db.query('INSERT INTO staff_profiles (gym_id, staff_id, profile) VALUES (?, ?, ?)', [gymId, insertId, profile]);
  }
}

const nutritionReads = () => [
  '/member-nutrition-plans', `/member-nutrition-plans?member_id=${memberId}`, `/member-nutrition-plans/${planId}`,
  `/members/${memberId}/nutrition-progress`,
  '/member-personal-goals', `/member-personal-goals/${goalId}`, `/member-personal-goals/${goalId}/readings`,
  '/nutrition-library', '/nutrition-plan-templates', '/personal-goals', '/nutrition-goals',
  '/nutrition/dashboard/nutrition-plans', '/nutrition/dashboard/summary',
];
const statuses = async (paths: string[]) => {
  const out: Record<string, number> = {};
  for (const path of paths) out[path] = (await get(path)).status;
  return out;
};
const all = (paths: string[], status: number) => Object.fromEntries(paths.map((path) => [path, status]));

beforeAll(async () => {
  gymId = await createTestGym('Front Desk Nutrition Gym');
  memberId = (await db.query('INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)',
    [gymId, 'Nutrition Member', `front-desk-nutrition-${Date.now()}@test.local`])).insertId as number;
  planId = (await db.query(
    `INSERT INTO member_nutrition_plans (gym_id, member_id, name, status, start_date) VALUES (?, ?, 'Plan', 'active', CURDATE())`,
    [gymId, memberId])).insertId as number;
  const { insertId: gymGoalId } = await db.query('INSERT INTO personal_goals (gym_id, name) VALUES (?, ?)', [gymId, 'Goal']);
  goalId = (await db.query(
    `INSERT INTO member_personal_goals (gym_id, member_id, personal_goal_id, goal_name, status) VALUES (?, ?, ?, 'Goal', 'in_progress')`,
    [gymId, memberId, gymGoalId])).insertId as number;
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

describe('nutrition and personal goals per role (#4785)', () => {
  it('Front Desk receives 403 on every route', async () => {
    await actAs('front_desk');
    expect(await statuses(nutritionReads())).toEqual(all(nutritionReads(), 403));
  });

  it.each(['admin', 'trainer_performance', 'nutritionist'])('%s still reads every route', async (role) => {
    await actAs(role);
    expect(await statuses(nutritionReads())).toEqual(all(nutritionReads(), 200));
  });

  it('the Accountant still reads none of them', async () => {
    await actAs('accountant');
    expect(await statuses(nutritionReads())).toEqual(all(nutritionReads(), 403));
  });

  it.each(['Nutritionist', 'Personal Trainer'])('Front Desk who is also %s keeps that access', async (profile) => {
    await actAs('front_desk', ['Front Desk', profile]);
    expect(await statuses(nutritionReads())).toEqual(all(nutritionReads(), 200));
    const { body } = await get(`/members/${memberId}/tab-counts`);
    expect(body).toMatchObject({ nutrition: 1, personal_goals: 1 });
  });
});

describe('the rest of Front Desk\'s work (#4785)', () => {
  it('still opens the Member and their training, with no nutrition or goal count', async () => {
    await actAs('front_desk');
    const paths = ['/members', `/members/${memberId}`, '/training-plans', '/training-plan-templates', `/members/${memberId}/training-progress`, '/dashboard/home'];
    expect(await statuses(paths)).toEqual(all(paths, 200));
    const { status, body } = await get(`/members/${memberId}/tab-counts`);
    expect(status).toBe(200);
    expect(body).toHaveProperty('training_plan');
    expect(body).not.toHaveProperty('nutrition');
    expect(body).not.toHaveProperty('personal_goals');
  });
});
