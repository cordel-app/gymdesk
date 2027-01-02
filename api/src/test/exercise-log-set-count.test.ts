// #4720 — one Register is one record: a `sets` entry with `set_count` stands for that many
// identical sets, in the log, in the member's progress and in the staff's.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import {
  TEST_AUTH_HEADER, TEST_USER_ID, cleanupTestGyms, createTestGym, createTestMembership, request,
} from './helpers';

let gymId: string;
let memberId: number;
const DAY = '2026-10-21';
const as = (req: any) => req.set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);

/** A fresh exercise added to DAY, so every test reads only its own records. */
async function addExercise(name: string) {
  const exerciseId = (await db.query(`INSERT INTO exercises (gym_id, name, status) VALUES (?, ?, 'active')`, [gymId, name])).insertId as number;
  // #4898: a log holds only the metrics its exercise is configured with.
  await db.query(`INSERT INTO exercise_allowed_result_types (exercise_id, result_type_id) SELECT ?, id FROM result_types WHERE slug IN ('weight', 'repetitions')`, [exerciseId]);
  const res = await as(request.post('/me/standalone-exercises')).send({ exercise_id: exerciseId, date: DAY });
  expect(res.status).toBe(201);
  const { rows } = await db.query('SELECT id FROM member_standalone_exercises WHERE member_id = ? AND exercise_id = ?', [memberId, exerciseId]);
  return { exerciseId, addedId: rows[0].id as number };
}
const register = (addedId: number, sets: unknown) =>
  as(request.post('/me/exercise-logs')).send({ standalone_exercise_id: addedId, logged_date: DAY, sets });
const stored = async (exerciseId: number) => (await db.query(
  `SELECT l.id AS log_id, s.set_number, s.set_count, s.weight, s.reps FROM exercise_logs l
   LEFT JOIN exercise_log_sets s ON s.exercise_log_id = l.id WHERE l.gym_id = ? AND l.exercise_id = ? ORDER BY s.id`,
  [gymId, exerciseId],
)).rows.map((r: any) => ({ ...r, weight: r.weight === null ? null : Number(r.weight) }));
const progress = async (exerciseId: number) => (await as(request.get(`/me/progress/exercises/${exerciseId}`))).body;

beforeAll(async () => {
  gymId = await createTestGym('Set Count Gym');
  await createTestMembership(gymId, 'member');
  await db.query(
    `INSERT INTO members (gym_id, name, email, clerk_user_id) VALUES (?, 'Set Count Member', ?, ?)
     ON DUPLICATE KEY UPDATE gym_id = VALUES(gym_id), name = VALUES(name), email = VALUES(email), deleted_at = NULL`,
    [gymId, `set-count-${Date.now()}@test.com`, TEST_USER_ID],
  );
  memberId = (await db.query('SELECT id FROM members WHERE clerk_user_id = ?', [TEST_USER_ID])).rows[0].id;
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

describe('grouped sets of an exercise log (#4720)', () => {
  it('stores one record for three identical sets, and progress reads it as three', async () => {
    const { exerciseId, addedId } = await addExercise('Grouped Squat');
    const res = await register(addedId, [{ weight: 50, reps: 10, set_count: 3 }]);
    expect(res.status).toBe(201);
    expect(res.body.sets).toHaveLength(1);
    expect(res.body.sets[0]).toMatchObject({ set_number: 1, set_count: 3, reps: 10 });
    expect(await stored(exerciseId)).toEqual([expect.objectContaining({ set_number: 1, set_count: 3, weight: 50, reps: 10 })]);

    // The next record of the day follows the three sets, everywhere it is read.
    expect((await register(addedId, [{ weight: 60, reps: 8, set_count: 2 }])).status).toBe(201);
    const detail = await progress(exerciseId);
    expect(detail).toMatchObject({ days_exercised: 1, max_weight: 60 });
    const grouped = [
      { set_number: 1, set_count: 3, weight: 50, reps: 10 },
      { set_number: 4, set_count: 2, weight: 60, reps: 8 },
    ];
    expect(detail.days[0].sets).toEqual(grouped);
    const day = await as(request.get(`/me/standalone-exercises?date=${DAY}`));
    const item = day.body.find((i: any) => i.exercise_id === exerciseId);
    expect(item.logs.flatMap((l: any) => l.sets).map((s: any) => s.set_count)).toEqual([3, 2]);
    const history = await as(request.get(`/me/exercise-logs?exercise=${exerciseId}`));
    expect(history.body.map((l: any) => l.sets[0].set_count)).toEqual([2, 3]);
  });

  it('reads a record without a count as the single set it was', async () => {
    const { exerciseId, addedId } = await addExercise('Legacy Row');
    // An older app version sends no count; an older row was inserted without the column.
    expect((await register(addedId, [{ weight: 40, reps: 12 }])).status).toBe(201);
    const logId = (await stored(exerciseId))[0].log_id;
    await db.query('INSERT INTO exercise_log_sets (gym_id, exercise_log_id, set_number, weight, reps) VALUES (?, ?, 2, 45, 10)', [gymId, logId]);
    expect((await progress(exerciseId)).days[0].sets).toEqual([
      { set_number: 1, set_count: 1, weight: 40, reps: 12 },
      { set_number: 2, set_count: 1, weight: 45, reps: 10 },
    ]);
  });

  it.each([0, -1, 2.5, 100, '3', 'three'])('refuses a set count of %j and stores nothing', async (set_count) => {
    const { exerciseId, addedId } = await addExercise(`Refused ${set_count}`);
    expect((await register(addedId, [{ weight: 50, reps: 10, set_count }])).status).toBe(400);
    expect(await stored(exerciseId)).toEqual([]);
  });

  it('lets the member correct the count of their own log, under the same rule', async () => {
    const { exerciseId, addedId } = await addExercise('Corrected Row');
    const { body } = await register(addedId, [{ weight: 50, reps: 10, set_count: 3 }]);
    expect((await as(request.put(`/me/exercise-logs/${body.id}`)).send({ sets: [{ weight: 50, reps: 10, set_count: 0 }] })).status).toBe(400);
    expect((await as(request.put(`/me/exercise-logs/${body.id}`)).send({ sets: [{ weight: 50, reps: 10, set_count: 4 }] })).status).toBe(200);
    expect(await stored(exerciseId)).toEqual([expect.objectContaining({ set_count: 4 })]);
  });

  it('shows staff the grouped record, keeps its count on an edit and numbers an added set after it', async () => {
    const { exerciseId, addedId } = await addExercise('Staff Row');
    await register(addedId, [{ weight: 50, reps: 10, set_count: 3 }]);
    await db.query(`UPDATE gym_memberships SET role = 'admin' WHERE gym_id = ?`, [gymId]);
    try {
      const base = `/members/${memberId}/progress`;
      const read = await as(request.get(`${base}/exercises/${exerciseId}`));
      expect(read.status).toBe(200);
      const [reading] = read.body.readings;
      expect(reading.sets).toEqual([expect.objectContaining({ set_number: 1, set_count: 3 })]);
      await as(request.put(`${base}/readings/${reading.id}`)).send({ sets: [{ id: reading.sets[0].id, weight: 55 }] }).expect(200);
      await as(request.post(`${base}/exercises/${exerciseId}/readings`)).send({ logged_date: DAY, weight: 70, reps: 5 }).expect(201);
    } finally {
      await db.query(`UPDATE gym_memberships SET role = 'member' WHERE gym_id = ?`, [gymId]);
    }
    expect(await stored(exerciseId)).toEqual([
      expect.objectContaining({ set_number: 1, set_count: 3, weight: 55 }),
      expect.objectContaining({ set_number: 4, set_count: 1, weight: 70 }),
    ]);
  });
});
