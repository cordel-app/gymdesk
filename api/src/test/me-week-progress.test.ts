// #4762: what Home's weekly donuts read — `plan_in_week` and `week` of the two
// progress endpoints My Training and My Nutrition already use.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DateTime } from 'luxon';
import { db } from '../infra/db';
import {
  TEST_AUTH_HEADER, TEST_USER_ID, cleanupTestGyms, createTestGym, createTestMembership, request,
} from './helpers';

let gymId: string;
let otherGymId: string;
let memberId: number;
let otherMemberId: number;

const now = DateTime.now().setZone('Europe/Madrid');
const today = now.toISODate() as string;
const monday = now.minus({ days: now.weekday - 1 });
const day = (offset: number) => monday.plus({ days: offset }).toISODate() as string; // 0 = this Monday

async function createMember(gid: string, name: string, clerk: string | null): Promise<number> {
  const email = `${name.toLowerCase().replace(/\W+/g, '-')}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@test.com`;
  const { insertId } = await db.query(
    `INSERT INTO members (gym_id, name, email, clerk_user_id) VALUES (?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE id = LAST_INSERT_ID(id), gym_id = VALUES(gym_id), name = VALUES(name), email = VALUES(email), deleted_at = NULL`,
    [gid, name, email, clerk],
  );
  return insertId;
}

interface PlanInput { start: string; end?: string | null; status?: string; member?: number; gym?: string }

/** A plan with one workout listed every day; returns its one block. */
async function trainingPlan({ start, end = null, status = 'active', member = memberId, gym = gymId }: PlanInput): Promise<number> {
  const { insertId: planId } = await db.query(
    `INSERT INTO member_training_plans (gym_id, member_id, name, status, start_date, end_date) VALUES (?, ?, 'Plan', ?, ?, ?)`,
    [gym, member, status, start, end]);
  const { insertId: workoutId } = await db.query(
    `INSERT INTO workouts (gym_id, training_plan_id, position, name) VALUES (?, ?, 0, 'Workout')`, [gym, planId]);
  const { insertId } = await db.query(
    `INSERT INTO workout_blocks (gym_id, workout_id, position, type) VALUES (?, ?, 0, 'Standard')`, [gym, workoutId]);
  return insertId;
}

/** A plan with one meal on all days; returns the meal. */
async function nutritionPlan({ start, end = null, status = 'active', member = memberId, gym = gymId }: PlanInput): Promise<number> {
  const { insertId: planId } = await db.query(
    `INSERT INTO member_nutrition_plans (gym_id, member_id, name, status, start_date, end_date) VALUES (?, ?, 'Plan', ?, ?, ?)`,
    [gym, member, status, start, end]);
  const { insertId: dayId } = await db.query(
    `INSERT INTO member_nutrition_plan_days (gym_id, member_nutrition_plan_id, weekday) VALUES (?, ?, 7)`, [gym, planId]);
  const { insertId } = await db.query(
    `INSERT INTO member_nutrition_plan_meals (gym_id, member_nutrition_plan_day_id, base_meal_id) VALUES (?, ?, (SELECT id FROM base_meals WHERE slug = 'lunch'))`, [gym, dayId]);
  return insertId;
}

const asMember = (req: any) => req.set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);
const read = async (section: 'training' | 'nutrition') => (await asMember(request.get(`/me/${section}-progress`)).expect(200)).body;

beforeAll(async () => {
  gymId = await createTestGym('Week Progress Gym');
  otherGymId = await createTestGym('Week Progress Other Gym');
  await createTestMembership(gymId, 'member');
  memberId = await createMember(gymId, 'Week Member', TEST_USER_ID);
  otherMemberId = await createMember(gymId, 'Week Neighbour', null);
});

beforeEach(async () => {
  await db.query('DELETE FROM workout_block_logs WHERE gym_id IN (?, ?)', [gymId, otherGymId]);
  await db.query('DELETE FROM member_training_plans WHERE gym_id IN (?, ?)', [gymId, otherGymId]);
  await db.query('DELETE FROM member_nutrition_plans WHERE gym_id IN (?, ?)', [gymId, otherGymId]);
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

describe.each([
  { section: 'training' as const, other: 'nutrition' as const, create: trainingPlan },
  { section: 'nutrition' as const, other: 'training' as const, create: nutritionPlan },
])('GET /me/$section-progress plan_in_week (#4762)', ({ section, other, create }) => {
  it('is false with no plan', async () => {
    expect((await read(section)).plan_in_week).toBe(false);
  });

  it('is true with a plan in force, and leaves the other section false', async () => {
    await create({ start: day(-30) });
    expect((await read(section)).plan_in_week).toBe(true);
    expect((await read(other)).plan_in_week).toBe(false);
  });

  it('counts a plan that covers only one end of the week', async () => {
    await create({ start: day(-30), end: day(0) });
    expect((await read(section)).plan_in_week).toBe(true);
  });

  it('counts a plan that starts later this week', async () => {
    await create({ start: day(6) });
    expect((await read(section)).plan_in_week).toBe(true);
  });

  it('is false when the plan ended last Sunday or starts next Monday', async () => {
    await create({ start: day(-30), end: day(-1) });
    await create({ start: day(7) });
    expect((await read(section)).plan_in_week).toBe(false);
  });

  it('ignores a draft, and the plans of another member or gym', async () => {
    await create({ start: day(-30), status: 'draft' });
    await create({ start: day(-30), member: otherMemberId });
    const stranger = await createMember(otherGymId, 'Week Stranger', null);
    await create({ start: day(-30), member: stranger, gym: otherGymId });
    expect((await read(section)).plan_in_week).toBe(false);
  });

  it('refuses an unauthenticated caller', async () => {
    await request.get(`/me/${section}-progress`).set('x-gym-id', gymId).expect(401);
  });
});

describe('the weekly percentage follows what the member marks (#4762)', () => {
  it('Training: 0, then half for Partially Done, then the whole', async () => {
    const block = await trainingPlan({ start: today });
    expect((await read('training')).week.percent).toBe(0);
    for (const [level, percent] of [['partial', 50], ['done', 100]] as const) {
      const res = await asMember(request.post('/me/workout-block-logs')).send({ workout_block_id: block, logged_date: today, level });
      expect(res.status).toBeLessThan(300);
      expect((await read('training')).week.percent).toBe(percent);
    }
  });

  it('Nutrition: 0, then half for Partially Done, then the whole', async () => {
    const meal = await nutritionPlan({ start: today });
    expect((await read('nutrition')).week.percent).toBe(0);
    for (const [level, percent] of [['partial', 50], ['done', 100]] as const) {
      const res = await asMember(request.post('/me/nutrition-logs')).send({ meal_id: meal, logged_date: today, level });
      expect(res.status).toBeLessThan(300);
      expect((await read('nutrition')).week.percent).toBe(percent);
    }
  });
});
