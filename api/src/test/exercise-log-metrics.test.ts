// #4898 — a member records only the metrics an exercise is configured with, a repeated save is
// stored once, and the entry form shows the member's own last session of that exercise.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import {
  TEST_AUTH_HEADER, TEST_USER_ID, cleanupTestGyms, createTestGym, createTestMembership, request,
} from './helpers';

let gymId: string;
let otherGymId: string;
let memberId: number;
const DAY = '2026-10-21';
const as = (req: any, gid = gymId) => req.set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gid);
const insert = async (sql: string, params: any[]) => (await db.query(sql, params)).insertId as number;

/** An exercise configured with `slugs`, added to DAY for the member. */
async function addExercise(name: string, slugs: string[]) {
  const exerciseId = await insert(`INSERT INTO exercises (gym_id, name, status) VALUES (?, ?, 'active')`, [gymId, name]);
  for (const slug of slugs) {
    await db.query('INSERT INTO exercise_allowed_result_types (exercise_id, result_type_id) SELECT ?, id FROM result_types WHERE slug = ?', [exerciseId, slug]);
  }
  const res = await as(request.post('/me/standalone-exercises')).send({ exercise_id: exerciseId, date: DAY });
  expect(res.status).toBe(201);
  return { exerciseId, addedId: res.body.id as number };
}
const save = (addedId: number, body: object) =>
  as(request.post('/me/exercise-logs')).send({ standalone_exercise_id: addedId, logged_date: DAY, ...body });
/** The entry form of `date`: by default the day after DAY, so what the tests save on DAY is an earlier session. */
const form = (exerciseId: number, gid = gymId, date = '2026-10-22') =>
  as(request.get(`/me/exercise-logs/entry-form?exercise=${exerciseId}&date=${date}`), gid);
const logCount = async (exerciseId: number) =>
  Number((await db.query('SELECT COUNT(*) AS n FROM exercise_logs WHERE exercise_id = ?', [exerciseId])).rows[0].n);
const pastLog = async (member: number, exerciseId: number, date: string, weight: number, reps: number | null, skipped = 0) => {
  const logId = await insert('INSERT INTO exercise_logs (gym_id, member_id, exercise_id, logged_date, skipped) VALUES (?, ?, ?, ?, ?)', [gymId, member, exerciseId, date, skipped]);
  await db.query('INSERT INTO exercise_log_sets (gym_id, exercise_log_id, set_number, weight, reps) VALUES (?, ?, 1, ?, ?)', [gymId, logId, weight, reps]);
};

beforeAll(async () => {
  gymId = await createTestGym('Log Metrics Gym');
  otherGymId = await createTestGym('Log Metrics Other Gym');
  await createTestMembership(gymId, 'member');
  await createTestMembership(otherGymId, 'member');
  await db.query(
    `INSERT INTO members (gym_id, name, email, clerk_user_id) VALUES (?, 'Metrics Member', ?, ?)
     ON DUPLICATE KEY UPDATE gym_id = VALUES(gym_id), name = VALUES(name), email = VALUES(email), deleted_at = NULL`,
    [gymId, `log-metrics-${Date.now()}@test.com`, TEST_USER_ID],
  );
  memberId = (await db.query('SELECT id FROM members WHERE clerk_user_id = ?', [TEST_USER_ID])).rows[0].id;
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

describe('recorded metrics of an exercise log (#4898)', () => {
  it('a weight-only exercise offers weight alone and refuses reps', async () => {
    const { exerciseId, addedId } = await addExercise('Weight Only', ['weight']);
    expect((await form(exerciseId)).body.recorded_metrics).toEqual(['weight']);
    const refused = await save(addedId, { sets: [{ weight: 50, reps: 10 }] });
    expect(refused.status).toBe(400);
    expect(await logCount(exerciseId)).toBe(0);
    const res = await save(addedId, { sets: [{ weight: 50 }] });
    expect(res.status).toBe(201);
    expect(res.body.sets[0]).toMatchObject({ weight: 50, reps: null, set_count: 1 });
    expect((await as(request.put(`/me/exercise-logs/${res.body.id}`)).send({ sets: [{ weight: 50, reps: 3 }] })).status).toBe(400);
    expect((await as(request.put(`/me/exercise-logs/${res.body.id}`)).send({ sets: [{ weight: 55 }] })).body.sets[0].weight).toBe(55);
  });

  it('stores every configurable metric and shows it in the last session and in My Progress', async () => {
    const { exerciseId, addedId } = await addExercise('Everything', ['weight', 'repetitions', 'distance', 'duration', 'pace', 'speed', 'calories', 'rpe', 'rest_time']);
    const set = { weight: 20, reps: 10, distance_meters: 1500.5, pace_seconds: 330, speed_kmh: 10.9, calories: 120, rpe: 7.5, rest_seconds: 60 };
    expect((await save(addedId, { duration_seconds: 495, sets: [set] })).status).toBe(201);
    const entry = { ...set, duration_seconds: 495, set_number: 1, set_count: 1 };
    expect((await form(exerciseId)).body.last_session).toEqual({ logged_date: DAY, entries: [entry] });
    expect((await as(request.get(`/me/progress/exercises/${exerciseId}`))).body.days[0].entries).toEqual([entry]);
    const day = await as(request.get(`/me/standalone-exercises?date=${DAY}`));
    expect(day.body.find((i: any) => i.id === addedId).logs[0]).toMatchObject({ duration_seconds: 495, sets: [set] });
  });

  it('no metric is mandatory: a partial and a fully empty entry are stored as NULL, never 0', async () => {
    const { exerciseId, addedId } = await addExercise('Optional', ['weight', 'repetitions', 'duration']);
    const partial = await save(addedId, { sets: [{ weight: 40, set_count: 4 }] });
    expect(partial.status).toBe(201);
    expect(partial.body.sets[0]).toMatchObject({ weight: 40, reps: null, set_count: 4 });
    const empty = await save(addedId, { sets: [{ set_count: 2 }] });
    expect(empty.status).toBe(201);
    expect(empty.body.duration_seconds).toBeNull();
    const { rows } = await db.query('SELECT weight, reps, rpe, set_count FROM exercise_log_sets WHERE exercise_log_id = ?', [empty.body.id]);
    expect(rows).toEqual([{ weight: null, reps: null, rpe: null, set_count: 2 }]);
    expect((await form(exerciseId)).body.last_session.entries).toEqual([
      { set_number: 1, set_count: 4, weight: 40, reps: null }, { set_number: 5, set_count: 2, weight: null, reps: null },
    ]);
    const progress = await as(request.get(`/me/progress/exercises/${exerciseId}`));
    expect(progress.body).toMatchObject({ days_exercised: 1, max_weight: 40 });
  });

  it('an exercise with no metric configured records its series alone', async () => {
    const { exerciseId, addedId } = await addExercise('Series Only', []);
    expect((await form(exerciseId)).body.recorded_metrics).toEqual([]);
    expect((await save(addedId, { sets: [{ set_count: 3, weight: 10 }] })).status).toBe(400);
    const res = await save(addedId, { sets: [{ set_count: 3 }] });
    expect(res.status).toBe(201);
    expect(res.body.sets[0]).toMatchObject({ set_count: 3, weight: null, reps: null });
  });

  it('refuses a value outside its range', async () => {
    const { exerciseId, addedId } = await addExercise('Run', ['distance']);
    expect((await save(addedId, { sets: [{ distance_meters: -5 }] })).status).toBe(400);
    expect(await logCount(exerciseId)).toBe(0);
  });

  it('removing a metric with recordings needs confirmation, then deletes only its values', async () => {
    const { exerciseId, addedId } = await addExercise('Row', ['distance', 'calories']);
    expect((await save(addedId, { sets: [{ distance_meters: 500, calories: 40 }] })).status).toBe(201);
    const { rows } = await db.query(`SELECT id FROM result_types WHERE slug = 'calories'`);
    await db.query(`UPDATE gym_memberships SET role = 'admin' WHERE gym_id = ?`, [gymId]);
    try {
      const put = (body: object) => as(request.put(`/exercises/${exerciseId}`)).send({ allowed_result_type_ids: [rows[0].id], ...body });
      const refused = await put({});
      expect(refused.status).toBe(409);
      expect(refused.body.metrics).toEqual([expect.objectContaining({ slug: 'distance', count: 1 })]);
      expect((await put({ confirm_metric_removal: true })).status).toBe(200);
    } finally {
      await db.query(`UPDATE gym_memberships SET role = 'member' WHERE gym_id = ?`, [gymId]);
    }
    expect((await form(exerciseId)).body.last_session.entries).toEqual([{ set_number: 1, set_count: 1, weight: null, reps: null, calories: 40 }]);
  });
});

describe('a repeated save (#4898)', () => {
  it('stores one record for the same key, in sequence or at once, and another for a new key', async () => {
    const { exerciseId, addedId } = await addExercise('Double Click', ['weight', 'repetitions']);
    const body = { entry_key: 'entry-key-0001', sets: [{ weight: 50, reps: 10, set_count: 3 }] };
    const both = await Promise.all([save(addedId, body), save(addedId, body)]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 201]);
    const retry = await save(addedId, body);
    expect(retry.status).toBe(200);
    expect(retry.body.id).toBe(both[0].body.id);
    expect(retry.body.sets).toHaveLength(1);
    expect(await logCount(exerciseId)).toBe(1);
    expect((await save(addedId, { ...body, entry_key: 'entry-key-0002' })).status).toBe(201);
    expect(await logCount(exerciseId)).toBe(2);
    expect((await save(addedId, { ...body, entry_key: 'x' })).status).toBe(400);
  });
});

describe('the last session of an exercise (#4898)', () => {
  it('is null when the member never recorded it, whatever they or others did elsewhere', async () => {
    const { exerciseId } = await addExercise('Never Done', ['weight']);
    const other = await insert('INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)', [gymId, 'Other', `other-${Date.now()}@test.com`]);
    await pastLog(other, exerciseId, '2026-10-20', 99, null);
    expect((await form(exerciseId)).body.last_session).toBeNull();
  });

  it('is the latest performed day of that exercise, with values recorded before a metric was disabled', async () => {
    const { exerciseId } = await addExercise('Bench', ['weight']);
    await pastLog(memberId, exerciseId, '2026-10-01', 40, 12);
    await pastLog(memberId, exerciseId, '2026-10-08', 45, 10);
    await pastLog(memberId, exerciseId, '2026-10-08', 50, 8);
    await pastLog(memberId, exerciseId, '2026-10-15', 60, 5, 1);
    expect((await form(exerciseId)).body.last_session).toEqual({
      logged_date: '2026-10-08',
      entries: [{ set_number: 1, set_count: 1, weight: 45, reps: 10 }, { set_number: 2, set_count: 1, weight: 50, reps: 8 }],
    });
  });

  it('is strictly earlier than the training date, whose own entries are listed apart', async () => {
    const { exerciseId, addedId } = await addExercise('Two Days', ['weight', 'repetitions']);
    expect((await save(addedId, { sets: [{ weight: 50, reps: 10, set_count: 3 }] })).status).toBe(201);
    const onlyToday = (await form(exerciseId, gymId, DAY)).body;
    expect(onlyToday.last_session).toBeNull();
    expect(onlyToday.day_entries).toEqual([{ set_number: 1, set_count: 3, weight: 50, reps: 10 }]);

    await pastLog(memberId, exerciseId, '2026-10-20', 45, 8);
    await pastLog(memberId, exerciseId, '2026-10-23', 70, 1);
    const yesterday = { logged_date: '2026-10-20', entries: [{ set_number: 1, set_count: 1, weight: 45, reps: 8 }] };
    expect((await form(exerciseId, gymId, DAY)).body.last_session).toEqual(yesterday);
    expect((await save(addedId, { sets: [{ weight: 55, reps: 6, set_count: 2 }] })).status).toBe(201);
    const after = (await form(exerciseId, gymId, DAY)).body;
    expect(after.last_session).toEqual(yesterday);
    expect(after.day_entries).toEqual([
      { set_number: 1, set_count: 3, weight: 50, reps: 10 }, { set_number: 4, set_count: 2, weight: 55, reps: 6 },
    ]);
  });

  it('without a date is read against the gym\'s today, and a bad date is refused', async () => {
    const { exerciseId } = await addExercise('Undated', ['weight']);
    const gymDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Madrid' }).format(new Date());
    await db.query('UPDATE gyms SET time_zone = ? WHERE id = ?', ['Europe/Madrid', gymId]);
    await pastLog(memberId, exerciseId, gymDate, 30, null);
    const res = await as(request.get(`/me/exercise-logs/entry-form?exercise=${exerciseId}`));
    expect(res.body.last_session).toBeNull();
    expect(res.body.day_entries).toHaveLength(1);
    for (const bad of ['tomorrow', '2026-02-31']) expect((await form(exerciseId, gymId, bad)).status).toBe(400);
  });

  it('is refused without a session, for a bad id and for another gym\'s exercise', async () => {
    const { exerciseId } = await addExercise('Private', ['weight']);
    expect((await request.get(`/me/exercise-logs/entry-form?exercise=${exerciseId}`).set('x-gym-id', gymId)).status).toBe(401);
    expect((await as(request.get('/me/exercise-logs/entry-form?exercise=abc'))).status).toBe(400);
    const foreign = await insert(`INSERT INTO exercises (gym_id, name, status) VALUES (?, 'Foreign', 'active')`, [otherGymId]);
    expect((await form(foreign)).status).toBe(404);
  });
});
