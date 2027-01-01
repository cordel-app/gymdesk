// #1224 — GET /me/progress/*: derived exercise history for the signed-in member.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import {
  TEST_AUTH_HEADER, TEST_USER_ID, cleanupTestGyms, createTestGym, createTestMembership, request,
} from './helpers';

let gymId: string;
let otherGymId: string;
let memberId: number;
let exerciseId: number;
let otherMemberExerciseId: number;
let muscleSlug: string;

async function member(gid: string, name: string, clerk: string | null): Promise<number> {
  const email = `${name.toLowerCase().replace(/\W+/g, '-')}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@test.com`;
  if (clerk === null) {
    return (await db.query('INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)', [gid, name, email])).insertId;
  }
  await db.query(
    `INSERT INTO members (gym_id, name, email, clerk_user_id) VALUES (?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE gym_id = VALUES(gym_id), name = VALUES(name), email = VALUES(email), deleted_at = NULL`,
    [gid, name, email, clerk],
  );
  const { rows } = await db.query<{ id: number }>('SELECT id FROM members WHERE clerk_user_id = ?', [clerk]);
  return rows[0].id;
}

/** A log on a (possibly deleted) plan's workout exercise, with its sets. */
async function logOn(gid: string, mid: number, exId: number, date: string, sets: Array<[number | null, number | null, number?]>, planStatus = 'active') {
  const { insertId: planId } = await db.query(
    `INSERT INTO member_training_plans (gym_id, member_id, name, status, start_date) VALUES (?, ?, 'P', ?, CURRENT_DATE)`,
    [gid, mid, planStatus],
  );
  const { insertId: wId } = await db.query(
    `INSERT INTO workouts (gym_id, training_plan_id, name, position, scheduled_weekday) VALUES (?, ?, 'W', 1, 1)`, [gid, planId]);
  const { insertId: bId } = await db.query(
    `INSERT INTO workout_blocks (gym_id, workout_id, position, type) VALUES (?, ?, 1, 'Circuit')`, [gid, wId]);
  const { insertId: weId } = await db.query(
    `INSERT INTO workout_exercises (gym_id, workout_block_id, exercise_id, position) VALUES (?, ?, ?, 1)`, [gid, bId, exId]);
  const { insertId: logId } = await db.query(
    `INSERT INTO exercise_logs (gym_id, member_id, workout_exercise_id, exercise_id, logged_date) VALUES (?, ?, ?, ?, ?)`,
    [gid, mid, weId, exId, date]);
  for (let i = 0; i < sets.length; i++) {
    await db.query(
      'INSERT INTO exercise_log_sets (gym_id, exercise_log_id, set_number, weight, reps, set_count) VALUES (?, ?, ?, ?, ?, ?)',
      [gid, logId, i + 1, sets[i][0], sets[i][1], sets[i][2] ?? 1]);
  }
}

const asMember = (req: any) => req.set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);

beforeAll(async () => {
  gymId = await createTestGym('Me Progress Gym');
  otherGymId = await createTestGym('Me Progress Other Gym');
  await createTestMembership(gymId, 'member');
  memberId = await member(gymId, 'Progress Member', TEST_USER_ID);
  const { insertId } = await db.query(`INSERT INTO exercises (gym_id, name) VALUES (?, 'Progress Squat')`, [gymId]);
  exerciseId = insertId;
  const { rows: rt } = await db.query<{ id: number }>(`SELECT id FROM result_types WHERE slug = 'weight'`);
  await db.query('INSERT INTO exercise_allowed_result_types (exercise_id, result_type_id) VALUES (?, ?)', [exerciseId, rt[0].id]);
  const { rows: mu } = await db.query<{ id: number; slug: string }>(`SELECT id, slug FROM muscles ORDER BY id LIMIT 1`);
  muscleSlug = mu[0].slug;
  await db.query(`INSERT INTO exercise_muscles (exercise_id, gym_id, muscle, muscle_id, role) VALUES (?, ?, ?, ?, 'principal')`, [exerciseId, gymId, mu[0].slug, mu[0].id]);
  await logOn(gymId, memberId, exerciseId, '2026-10-01', [[60, 10], [70, 5]]);
  // A deleted plan's log still counts: history belongs to the member and exercise.
  await logOn(gymId, memberId, exerciseId, '2026-10-03', [[80, 3]], 'deleted');

  const other = await member(gymId, 'Other Member', null);
  const ex2 = await db.query(`INSERT INTO exercises (gym_id, name) VALUES (?, 'Other Member Lift')`, [gymId]);
  otherMemberExerciseId = ex2.insertId;
  await logOn(gymId, other, otherMemberExerciseId, '2026-10-02', [[999, 1]]);
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

describe('GET /me/progress/exercises (#1224)', () => {
  it('rejects an unauthenticated request', async () => {
    await request.get('/me/progress/exercises').set('x-gym-id', gymId).expect(401);
  });

  it('summarizes the member\'s own history, deleted plans included', async () => {
    const res = await asMember(request.get('/me/progress/exercises')).expect(200);
    expect(res.body).toHaveLength(1);
    const e = res.body[0];
    expect(e.exercise_id).toBe(exerciseId);
    expect(e.days_exercised).toBe(2);
    expect(e.max_weight).toBe(80);
    expect(e.best_result).toEqual({ slug: 'weight', value: 80 });
    // #2284 — what the Members App filters on.
    expect(e.last_logged_date).toBe('2026-10-03');
    expect(e.muscles).toEqual([muscleSlug]);
    expect(e.primary_muscles).toEqual([muscleSlug]);
  });

  it('reports the System exercise\'s equipment for a copy imported without one (#2320)', async () => {
    const slug = `fact-fallback-${Date.now()}`;
    const base = await db.query(`INSERT INTO base_exercises (name, slug, equipment, category) VALUES ('Fallback Base', ?, 'barbell', 'strength')`, [slug]);
    const copy = await db.query(
      `INSERT INTO exercises (gym_id, name, base_exercise_id) VALUES (?, 'Fallback Copy', ?)`, [gymId, base.insertId]);
    await logOn(gymId, memberId, copy.insertId, '2026-10-04', [[50, 5]]);
    const res = await asMember(request.get('/me/progress/exercises')).expect(200);
    const e = res.body.find((x: any) => x.exercise_id === copy.insertId);
    expect(e.equipment).toBe('barbell');
    expect(e.category).toBe('strength');
  });

  it('never exposes another member\'s or gym\'s history', async () => {
    const res = await asMember(request.get('/me/progress/exercises')).expect(200);
    expect(res.body.find((e: any) => e.exercise_id === otherMemberExerciseId)).toBeUndefined();
    await asMember(request.get(`/me/progress/exercises/${otherMemberExerciseId}`)).expect(404);
    await request.get('/me/progress/exercises').set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', otherGymId).expect(403);
  });
});

describe('GET /me/progress/exercises/:exerciseId (#1224)', () => {
  it('returns one point per date with that day\'s sets', async () => {
    const res = await asMember(request.get(`/me/progress/exercises/${exerciseId}`)).expect(200);
    expect(res.body.days.map((d: any) => d.logged_date)).toEqual(['2026-10-01', '2026-10-03']);
    expect(res.body.days[0].value).toBe(70);
    expect(res.body.days[0].sets).toHaveLength(2);
  });

  it('rejects a malformed id', async () => {
    await asMember(request.get('/me/progress/exercises/abc')).expect(400);
  });
});

describe('My Progress analysis (#4914)', () => {
  async function exerciseRecording(name: string, slugs: string[]): Promise<number> {
    const { insertId } = await db.query('INSERT INTO exercises (gym_id, name) VALUES (?, ?)', [gymId, name]);
    await db.query(
      `INSERT INTO exercise_allowed_result_types (exercise_id, result_type_id)
       SELECT ?, id FROM result_types WHERE slug IN (${slugs.map(() => '?').join(',')})`, [insertId, ...slugs]);
    return insertId;
  }
  const summaryOf = async (id: number) =>
    (await asMember(request.get('/me/progress/exercises')).expect(200)).body.find((e: any) => e.exercise_id === id);

  it('adds up every entry of a day once, and leaves incomplete sets out of the volume', async () => {
    const id = await exerciseRecording('Analysis Bench', ['weight', 'repetitions']);
    await logOn(gymId, memberId, id, '2026-11-02', [[60, 10, 3]]);
    await logOn(gymId, memberId, id, '2026-11-02', [[62.5, 8]]);
    await logOn(gymId, memberId, id, '2026-11-09', [[60, 12], [70, null, 2]]);
    await logOn(gymId, memberId, id, '2026-11-16', [[65, null]]);

    const { body } = await asMember(request.get(`/me/progress/exercises/${id}`)).expect(200);
    expect(body.analysis).toEqual({
      views: ['weight', 'reps', 'volume'],
      weight: [
        { logged_date: '2026-11-02', value: 62.5 }, { logged_date: '2026-11-09', value: 70 }, { logged_date: '2026-11-16', value: 65 },
      ],
      reps_by_weight: [
        { weight: 62.5, points: [{ logged_date: '2026-11-02', value: 8 }] },
        { weight: 60, points: [{ logged_date: '2026-11-02', value: 10 }, { logged_date: '2026-11-09', value: 12 }] },
      ],
      volume: [
        { logged_date: '2026-11-02', value: 2300, incomplete: false }, { logged_date: '2026-11-09', value: 720, incomplete: true },
      ],
      duration: [],
      sets_without_volume: 3,
      records: {
        max_weight: { logged_date: '2026-11-09', value: 70 },
        reps_by_weight: [
          { weight: 62.5, logged_date: '2026-11-02', value: 8 }, { weight: 60, logged_date: '2026-11-09', value: 12 },
        ],
        max_session_volume: { logged_date: '2026-11-02', value: 2300 },
      },
    });
    // The original records stay in the daily readings.
    expect(body.days[0].entries).toHaveLength(2);
    expect(await summaryOf(id)).toMatchObject({ max_weight: 70, total_volume: 3020 });
  });

  it('shows no weight figure for an exercise that does not record weight', async () => {
    const id = await exerciseRecording('Analysis Push-up', ['repetitions']);
    await logOn(gymId, memberId, id, '2026-11-02', [[20, 15]]);
    const { body } = await asMember(request.get(`/me/progress/exercises/${id}`)).expect(200);
    expect(body.analysis.views).toEqual(['reps']);
    expect(body.analysis.records).toEqual({
      max_weight: null, max_session_volume: null, reps_by_weight: [{ weight: null, logged_date: '2026-11-02', value: 15 }],
    });
    expect(await summaryOf(id)).toMatchObject({ max_weight: null, total_volume: null });
  });
});
