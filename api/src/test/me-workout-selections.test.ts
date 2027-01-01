// #4719 — a member's numbered workouts: choosing one for a day, what fixes the choice, and
// how the day, the week and the missing ones are counted.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import {
  TEST_AUTH_HEADER, TEST_USER_ID, cleanupTestGyms, createTestGym, createTestMembership, request,
} from './helpers';

/** Monday 2026-11-16 … Sunday 2026-11-22: a finished week, so no figure depends on the clock. */
const [MON, TUE, WED, THU, , , SUN] = ['2026-11-16', '2026-11-17', '2026-11-18', '2026-11-19', '2026-11-20', '2026-11-21', '2026-11-22'];
const NEXT_MON = '2026-11-23';

interface W { id: number; blocks: number[]; exercise: number }
let gymId: string;
let adminGymId: string;
let memberId: number;
let otherMemberId: number;
let exerciseId: number;
let planId: number;
let position = 0;
let push: W; let pull: W; let legs: W;

const as = (req: any, gid = gymId) => req.set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gid);
const select = (date: string, workout_id: number | null, training_plan_id = planId) =>
  as(request.put('/me/workout-selections')).send({ training_plan_id, date, workout_id });
const mark = (blockId: number, date: string, level = 'done') =>
  as(request.post('/me/workout-block-logs')).send({ workout_block_id: blockId, logged_date: date, level });
const progress = async (date: string) => (await as(request.get(`/me/training-progress?date=${date}`)).expect(200)).body;
const selections = async () => (await db.query(
  `SELECT workout_id, DATE_FORMAT(selected_date, '%Y-%m-%d') AS date FROM member_workout_selections WHERE member_id = ? ORDER BY selected_date`,
  [memberId])).rows;
async function complete(w: W, date: string) {
  await select(date, w.id).expect(200);
  for (const b of w.blocks) expect((await mark(b, date)).status).toBe(201);
}

async function createPlan(mid: number, start = '2026-11-01'): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO member_training_plans (gym_id, member_id, name, status, start_date) VALUES (?, ?, 'Numbered Plan', 'active', ?)`, [gymId, mid, start]);
  return insertId;
}
async function workout(plan: number, name: string, day: { weekday?: number; numbered?: number }, blocks = 1): Promise<W> {
  const { insertId: id } = await db.query(
    'INSERT INTO workouts (gym_id, training_plan_id, name, position, scheduled_weekday, numbered_day) VALUES (?, ?, ?, ?, ?, ?)',
    [gymId, plan, name, ++position, day.weekday ?? null, day.numbered ?? null]);
  const ids: number[] = [];
  for (let i = 1; i <= blocks; i++) {
    ids.push((await db.query(
      `INSERT INTO workout_blocks (gym_id, workout_id, position, type) VALUES (?, ?, ?, 'Standard')`, [gymId, id, i])).insertId);
  }
  const { insertId: exercise } = await db.query(
    'INSERT INTO workout_exercises (gym_id, workout_block_id, exercise_id, position) VALUES (?, ?, ?, 1)', [gymId, ids[0], exerciseId]);
  return { id, blocks: ids, exercise };
}

beforeAll(async () => {
  gymId = await createTestGym('Workout Selection Gym');
  await createTestMembership(gymId, 'member');
  adminGymId = await createTestGym('Workout Selection Other Gym');
  await createTestMembership(adminGymId, 'admin');
  await db.query(
    `INSERT INTO members (gym_id, name, email, clerk_user_id) VALUES (?, 'Selecting Member', ?, ?)
     ON DUPLICATE KEY UPDATE gym_id = VALUES(gym_id), name = VALUES(name), email = VALUES(email), deleted_at = NULL`,
    [gymId, `selecting-${Date.now()}@test.com`, TEST_USER_ID]);
  memberId = (await db.query<{ id: number }>('SELECT id FROM members WHERE clerk_user_id = ?', [TEST_USER_ID])).rows[0].id;
  otherMemberId = (await db.query(
    `INSERT INTO members (gym_id, name, email) VALUES (?, 'Someone Else', ?)`, [gymId, `else-${Date.now()}@test.com`])).insertId;
  exerciseId = (await db.query(`INSERT INTO exercises (gym_id, name) VALUES (?, 'Selection Squat')`, [gymId])).insertId;
  // #4898: a log holds only the metrics its exercise is configured with.
  await db.query(`INSERT INTO exercise_allowed_result_types (exercise_id, result_type_id) SELECT ?, id FROM result_types WHERE slug IN ('weight', 'repetitions')`, [exerciseId]);
});

// Every test starts from a fresh plan: Day 1 Push (two blocks), Day 2 Pull, Day 3 Legs.
beforeEach(async () => {
  await db.query("UPDATE member_training_plans SET status = 'completed' WHERE member_id = ?", [memberId]);
  await db.query('DELETE FROM member_workout_selections WHERE member_id = ?', [memberId]);
  planId = await createPlan(memberId);
  push = await workout(planId, 'Push', { numbered: 1 }, 2);
  pull = await workout(planId, 'Pull', { numbered: 2 });
  legs = await workout(planId, 'Legs', { numbered: 3 });
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

describe('PUT /me/workout-selections', () => {
  it('needs a signed-in member of the gym', async () => {
    await request.put('/me/workout-selections').set('x-gym-id', gymId).send({}).expect(401);
    await as(request.put('/me/workout-selections'), adminGymId).send({ training_plan_id: planId, date: MON, workout_id: push.id }).expect(403);
  });

  it('refuses a bad request, and a plan or workout that is not the member\'s to choose', async () => {
    await select('2026-02-30', push.id).expect(400);
    await as(request.put('/me/workout-selections')).send({ training_plan_id: planId, date: MON }).expect(400);
    const theirs = await createPlan(otherMemberId);
    const theirWorkout = await workout(theirs, 'Theirs', { numbered: 1 });
    await select(MON, theirWorkout.id, theirs).expect(404);
    await select(MON, theirWorkout.id).expect(404);
    const monday = await workout(planId, 'Monday', { weekday: 0 });
    await select(MON, monday.id).expect(404);
    await select('2026-10-31', push.id).expect(404); // before the plan starts
    expect(await selections()).toEqual([]);
  });

  it('switches an unstarted choice, hard-deleting the one it replaces', async () => {
    await select(MON, push.id).expect(200);
    await select(MON, push.id).expect(200);
    await select(MON, pull.id).expect(200);
    expect(await selections()).toEqual([{ workout_id: pull.id, date: MON }]);
    await select(WED, legs.id).expect(200); // Monday's was never started either
    expect(await selections()).toEqual([{ workout_id: legs.id, date: WED }]);
    await select(NEXT_MON, push.id).expect(200); // another week is another choice
    expect(await selections()).toHaveLength(2);
    await select(WED, null).expect(200);
    expect(await selections()).toEqual([{ workout_id: push.id, date: NEXT_MON }]);
  });

  for (const [name, record] of [
    ['Fully Done', () => mark(push.blocks[0], MON)],
    ['Partially Done', () => mark(push.blocks[0], MON, 'partial')],
    ['a recorded exercise', () => as(request.post('/me/exercise-logs')).send({ workout_exercise_id: push.exercise, logged_date: MON, sets: [{ weight: 50, reps: 10 }] })],
  ] as const) {
    it(`keeps the day's workout once there is progress: ${name}`, async () => {
      await select(MON, push.id).expect(200);
      expect((await progress(MON)).numbered.plans[0]).toMatchObject({ selected_workout_id: push.id, locked: false });
      expect((await record()).status).toBe(201);
      expect((await progress(MON)).numbered.plans[0]).toMatchObject({ selected_workout_id: push.id, locked: true });
      const refused = await select(MON, pull.id).expect(409);
      expect(refused.body.code).toBe('selection_locked');
      await select(MON, null).expect(409);
      await select(MON, push.id).expect(200);
      await select(WED, pull.id).expect(200); // another day of the week is free, and Monday stays
      expect(await selections()).toEqual([{ workout_id: push.id, date: MON }, { workout_id: pull.id, date: WED }]);
    });
  }

  it('records a numbered workout only on a day it is selected for', async () => {
    const res = await mark(push.blocks[0], MON).then((r: any) => r);
    expect(res.status).toBe(409);
    expect((await as(request.post('/me/exercise-logs')).send({ workout_exercise_id: push.exercise, logged_date: MON })).status).toBe(409);
    const { rows } = await db.query('SELECT 1 FROM workout_block_logs WHERE workout_block_id = ?', [push.blocks[0]]);
    expect(rows).toHaveLength(0);
  });
});

describe('GET /me/training-progress with numbered workouts', () => {
  it('offers every numbered workout all week, and marks the completed one', async () => {
    await complete(legs, WED);
    const { numbered } = await progress(THU);
    expect(numbered).toMatchObject({ week_start: MON, week_end: SUN });
    expect(numbered.plans).toHaveLength(1);
    expect(numbered.plans[0].selected_workout_id).toBeNull();
    expect(numbered.plans[0].options).toEqual([
      { workout_id: push.id, numbered_day: 1, percent: 0, done: false },
      { workout_id: pull.id, numbered_day: 2, percent: 0, done: false },
      { workout_id: legs.id, numbered_day: 3, percent: 100, done: true },
    ]);
    // A new week starts again.
    expect((await progress(NEXT_MON)).numbered.plans[0].options.map((o: any) => o.done)).toEqual([false, false, false]);
  });

  it('reports the week\'s saved selections from any of its days (#4744)', async () => {
    await select(MON, push.id).expect(200);
    const saved = { workout_id: push.id, date: MON };
    const { numbered } = await progress(THU);
    expect(numbered.plans[0].selected_workout_id).toBeNull();
    expect(numbered.selections).toEqual([expect.objectContaining(saved)]);
    expect((await progress(NEXT_MON)).numbered.selections).toEqual([]);
    await select(THU, pull.id).expect(200); // Monday's was never started, so the week drops it
    expect((await progress(THU)).numbered.selections).toEqual([expect.objectContaining({ workout_id: pull.id, date: THU })]);
  });

  it('counts a day from the workout selected for it alone', async () => {
    expect((await progress(MON)).day).toEqual({ completed: 0, total: 0, percent: 0 });
    await select(MON, push.id).expect(200);
    await mark(push.blocks[0], MON);
    expect((await progress(MON)).day).toEqual({ completed: 0.5, total: 1, percent: 50 });
    await complete(pull, TUE);
    expect((await progress(TUE)).day).toEqual({ completed: 1, total: 1, percent: 100 });
    expect((await progress(MON)).day.percent).toBe(50);
  });

  it('gives each weekday and numbered workout one slot, whatever the day of the week', async () => {
    const weekdays = [];
    for (const weekday of [0, 1, 2]) weekdays.push(await workout(planId, `Weekday ${weekday}`, { weekday }));
    await complete(push, MON);
    await complete(pull, TUE);
    await mark(weekdays[0].blocks[0], MON);
    await mark(weekdays[1].blocks[0], TUE);
    await mark(weekdays[2].blocks[0], WED);
    for (const date of [MON, WED, SUN]) {
      expect((await progress(date)).week).toEqual({ completed: 5, total: 6, percent: 83 });
    }
  });

  it('counts a repeated workout once', async () => {
    await complete(push, MON);
    const once = (await progress(SUN)).week;
    expect(once).toEqual({ completed: 1, total: 3, percent: 33 });
    await complete(push, WED);
    await select(THU, push.id).expect(200);
    await mark(push.blocks[0], THU, 'partial'); // a weaker repeat takes nothing away
    expect((await progress(SUN)).week).toEqual(once);
    expect((await progress(THU)).day.percent).toBe(25);
  });

  it('names the numbered workouts still missing once the week has progress', async () => {
    expect((await progress(MON)).numbered.missing).toEqual([]);
    await complete(push, MON);
    await complete(legs, TUE);
    const p = await progress(WED);
    expect(p.week.percent).toBe(67);
    expect(p.numbered.missing).toEqual([{ training_plan_id: planId, workout_id: pull.id, numbered_day: 2 }]);
    await complete(pull, THU);
    const full = await progress(THU);
    expect(full.week.percent).toBe(100);
    expect(full.numbered.missing).toEqual([]);
  });

  it('counts a week in the month its Sunday falls in', async () => {
    await complete(push, '2026-11-30'); // the week of 30 November ends on 6 December
    // November holds the weeks ending on the 1st, 8th, 15th, 22nd and 29th: three slots each.
    expect((await progress(MON)).month).toMatchObject({ completed: 0, total: 15 });
  });

  it('leaves a plan of weekdays only as it was', async () => {
    await db.query('UPDATE workouts SET deleted_at = UTC_TIMESTAMP() WHERE training_plan_id = ?', [planId]);
    const monday = await workout(planId, 'Monday', { weekday: 0 });
    await mark(monday.blocks[0], MON).expect(201);
    const p = await progress(TUE);
    expect(p.week).toEqual({ completed: 1, total: 1, percent: 100 });
    expect(p.numbered).toMatchObject({ plans: [], selections: [], missing: [] });
  });

  it('lists numbered workouts in the member\'s plan with their own field', async () => {
    const res = await as(request.get('/me/training-plans')).expect(200);
    const mine = res.body.find((p: any) => p.id === planId);
    expect(mine.workouts.map((w: any) => [w.name, w.scheduled_weekday, w.numbered_day])).toEqual(
      expect.arrayContaining([['Push', null, 1], ['Pull', null, 2], ['Legs', null, 3]]));
  });
});
