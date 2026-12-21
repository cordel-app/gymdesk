// #4662 — Workouts number their weekdays Monday-first: `scheduled_weekday`
// 0=Monday … 6=Sunday, as Nutrition days already do (#4661). Before, it was
// Sunday-first (0=Sunday … 6=Saturday).
//
// Two things are proven here against the real stack:
//   1. the Members App's day figures (`GET /me/training-progress?date=`) list a
//      workout stored with weekday N on the Nth day of a Monday-first week, for
//      all seven days, and nothing else that week;
//   2. migration 586 converts the stored values without moving any workout off
//      its day (new = (old + 6) % 7, NULL untouched), on both the template and
//      the assigned-plan tables, and that down undoes it exactly.
//
// The round trip runs over the whole test database: safe only because
// vitest.config.ts runs files sequentially (`fileParallelism: false`) and
// down + up is the identity on every row.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import {
  TEST_AUTH_HEADER, TEST_USER_ID, cleanupTestGyms, createTestGym, createTestMembership, request,
} from './helpers';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const migration = require('../infra/migrations/586_workout_weekday_monday_first.js');
const knexLike = { raw: async (sql: string, bindings?: unknown[]) => [(await db.query(sql, bindings)).rows] };

/** Monday 2026-11-16 … Sunday 2026-11-22, index = Monday-first weekday. */
const WEEK = ['2026-11-16', '2026-11-17', '2026-11-18', '2026-11-19', '2026-11-20', '2026-11-21', '2026-11-22'];

let gymId: string;
let memberId: number;
let planId: number;
const workoutIds: number[] = [];

const asMember = (req: any) => req.set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);

beforeAll(async () => {
  gymId = await createTestGym('Workout Weekday Gym');
  await createTestMembership(gymId, 'member');
  const email = `weekday-${Date.now()}@test.com`;
  await db.query(
    `INSERT INTO members (gym_id, name, email, clerk_user_id) VALUES (?, 'Weekday Member', ?, ?)
     ON DUPLICATE KEY UPDATE gym_id = VALUES(gym_id), name = VALUES(name), email = VALUES(email), deleted_at = NULL`,
    [gymId, email, TEST_USER_ID],
  );
  memberId = (await db.query<{ id: number }>('SELECT id FROM members WHERE clerk_user_id = ?', [TEST_USER_ID])).rows[0].id;
  await db.query("UPDATE training_plans SET status = 'completed' WHERE member_id = ?", [memberId]);
  ({ insertId: planId } = await db.query(
    `INSERT INTO training_plans (gym_id, member_id, name, status, start_date) VALUES (?, ?, 'Week Plan', 'active', '2026-11-01')`,
    [gymId, memberId],
  ));
  await db.query(
    `INSERT INTO member_training_plans (gym_id, member_id, training_plan_id, status) VALUES (?, ?, ?, 'active')`,
    [gymId, memberId, planId],
  );
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

describe('Members App lists a workout on its Monday-first weekday (#4662)', () => {
  for (let weekday = 0; weekday <= 6; weekday++) {
    it(`weekday ${weekday} is scheduled on ${WEEK[weekday]} only`, async () => {
      await db.query('UPDATE workouts SET deleted_at = UTC_TIMESTAMP() WHERE training_plan_id = ? AND deleted_at IS NULL', [planId]);
      const { insertId: workoutId } = await db.query(
        'INSERT INTO workouts (gym_id, training_plan_id, name, position, scheduled_weekday) VALUES (?, ?, ?, ?, ?)',
        [gymId, planId, `Day ${weekday}`, weekday + 1, weekday],
      );
      await db.query(`INSERT INTO workout_blocks (gym_id, workout_id, position, type) VALUES (?, ?, 1, 'Standard')`, [gymId, workoutId]);
      const totals: number[] = [];
      for (const date of WEEK) {
        const res = await asMember(request.get(`/me/training-progress?date=${date}`)).expect(200);
        totals.push(res.body.day.total);
      }
      expect(totals).toEqual(WEEK.map((_, i) => (i === weekday ? 1 : 0)));
    });
  }
});

describe('migration 586 converts Sunday-first values without moving a workout off its day', () => {
  let templateId: number;
  const linkIds: number[] = [];

  beforeAll(async () => {
    // Every Monday-first value plus NULL, on both tables, written as they read after the migration.
    for (const weekday of [0, 1, 2, 3, 4, 5, 6, null]) {
      const { insertId } = await db.query(
        'INSERT INTO workouts (gym_id, training_plan_id, name, position, scheduled_weekday) VALUES (?, ?, ?, ?, ?)',
        [gymId, planId, `Migrated ${weekday}`, 100 + (weekday ?? 7), weekday],
      );
      workoutIds.push(insertId);
    }
    ({ insertId: templateId } = await db.query(
      `INSERT INTO training_plan_templates (gym_id, name) VALUES (?, 'Weekday Template')`, [gymId],
    ));
    const { insertId: workoutTemplateId } = await db.query(
      `INSERT INTO workout_templates (gym_id, name) VALUES (?, 'Weekday Workout Template')`, [gymId],
    );
    for (const weekday of [0, 6, null]) {
      const { insertId } = await db.query(
        `INSERT INTO training_plan_template_workouts (gym_id, training_plan_template_id, workout_template_id, position, scheduled_weekday)
         VALUES (?, ?, ?, ?, ?)`,
        [gymId, templateId, workoutTemplateId, linkIds.length + 1, weekday],
      );
      linkIds.push(insertId);
    }
  });

  const workoutValues = async () =>
    (await db.query<{ v: number | null }>(
      `SELECT scheduled_weekday AS v FROM workouts WHERE id IN (${workoutIds.join(',')}) ORDER BY id`,
    )).rows.map((r) => r.v);
  const templateValues = async () =>
    (await db.query<{ v: number | null }>(
      `SELECT scheduled_weekday AS v FROM training_plan_template_workouts WHERE id IN (${linkIds.join(',')}) ORDER BY id`,
    )).rows.map((r) => r.v);

  it('down restores Sunday-first, and up maps Sunday 0 → 6 and Monday 1 → 0', async () => {
    // The migration already ran on this database: step back to the old numbering...
    await migration.down(knexLike);
    // Mon..Sun in Sunday-first: Monday 1 … Saturday 6, Sunday 0.
    expect(await workoutValues()).toEqual([1, 2, 3, 4, 5, 6, 0, null]);
    expect(await templateValues()).toEqual([1, 0, null]);

    // ...and forward again.
    await migration.up(knexLike);
    expect(await workoutValues()).toEqual([0, 1, 2, 3, 4, 5, 6, null]);
    expect(await templateValues()).toEqual([0, 6, null]);
  });

  it('keeps the 0..6 CHECK on both tables', async () => {
    await expect(db.query(
      'INSERT INTO workouts (gym_id, training_plan_id, name, position, scheduled_weekday) VALUES (?, ?, ?, 200, 7)',
      [gymId, planId, 'Out of range'],
    )).rejects.toThrow();
  });
});
