import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';

/**
 * #3827: an Assigned Nutrition Plan's name carries no dates (migration 527 moves a legacy
 * `[start - end]` suffix into start_date / end_date), and a Training Plan assignment's dates
 * are `start_date` / `end_date`.
 */

let gymId: string;
let memberId: number;
const auth = (r: any) => r.set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);

beforeAll(async () => {
  gymId = await createTestGym('Plan Names 3827 Gym');
  await createTestMembership(gymId, 'admin');
  memberId = (await db.query(
    `INSERT INTO members (gym_id, name, email) VALUES (?, 'Xavier', ?)`, [gymId, `pn3827-${Date.now()}@test.com`],
  )).insertId;
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

describe('migration 527 moves a Nutrition Plan name suffix into the date columns', () => {
  // The migration's own `up`, run through the test pool. The training-plan columns are
  // already renamed in the test schema, so their guards report nothing to rename.
  const knexLike = {
    raw: async (sql: string, bindings: unknown[] = []) => [(await db.query<any>(sql, bindings as any[])).rows],
    schema: { hasColumn: async () => false },
  };
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const migration = require('../infra/migrations/527_plan_names_and_assignment_dates.js');

  const insertPlan = async (name: string, status: string, start: string | null, end: string | null) => (await db.query(
    `INSERT INTO member_nutrition_plans (gym_id, member_id, name, status, start_date, end_date) VALUES (?, ?, ?, ?, ?, ?)`,
    [gymId, memberId, name, status, start, end],
  )).insertId;
  const read = async (id: number) => {
    const row = (await db.query<any>(
      `SELECT name, DATE_FORMAT(start_date, '%Y-%m-%d') AS start_date, DATE_FORMAT(end_date, '%Y-%m-%d') AS end_date
         FROM member_nutrition_plans WHERE id = ?`, [id])).rows[0];
    return { name: row.name, start_date: row.start_date, end_date: row.end_date };
  };

  it('parses Open End and finite suffixes, keeps every other row, and is idempotent', async () => {
    const openEnd = await insertPlan("Xavier's Nutrition Plan [2026-12-03 - Open End]", 'active', null, null);
    const finite = await insertPlan('Cut [2026-10-01 - 2026-10-22]', 'completed', null, null);
    // A version completed without being renamed holds the real end date; a stale Open End must not erase it.
    const stale = await insertPlan('Bulk [2026-09-01 - Open End]', 'completed', '2026-09-01', '2026-09-30');
    const brackets = await insertPlan('Plain [phase 1] plan', 'active', '2026-05-05', '2026-06-06');
    const plain = await insertPlan('Plain', 'active', null, null);
    // An impossible date is not a recognized suffix: skipped, never a failed deploy.
    const impossible = await insertPlan('Odd [2026-02-30 - Open End]', 'active', null, null);

    await migration.up(knexLike);
    await migration.up(knexLike);

    expect(await read(openEnd)).toEqual({ name: "Xavier's Nutrition Plan", start_date: '2026-12-03', end_date: null });
    expect(await read(finite)).toEqual({ name: 'Cut', start_date: '2026-10-01', end_date: '2026-10-22' });
    expect(await read(stale)).toEqual({ name: 'Bulk', start_date: '2026-09-01', end_date: '2026-09-30' });
    expect(await read(brackets)).toEqual({ name: 'Plain [phase 1] plan', start_date: '2026-05-05', end_date: '2026-06-06' });
    expect(await read(plain)).toEqual({ name: 'Plain', start_date: null, end_date: null });
    expect(await read(impossible)).toEqual({ name: 'Odd [2026-02-30 - Open End]', start_date: null, end_date: null });
  });
});

describe('Training Plan assignments report start_date / end_date and their stored name', () => {
  it('a new assignment is listed with start_date, an open end_date and its full name', async () => {
    const created = await auth(request.post(`/members/${memberId}/member-training-plans`).send({ name: 'TP1 - Xavi' }));
    expect(created.status).toBe(201);
    expect(created.body.start_date).not.toBeNull();
    expect(created.body.end_date).toBeNull();
    expect(created.body).not.toHaveProperty('valid_from');

    // A legacy assignment name keeps its suffix: the migration does not rewrite it.
    await db.query('UPDATE member_training_plans SET name = ? WHERE id = ?', ['TP1 - Xavi [2026-10-31 - Open End]', created.body.id]);
    const list = await auth(request.get(`/members/${memberId}/member-training-plans`));
    expect(list.status).toBe(200);
    const row = list.body.find((r: any) => r.id === created.body.id);
    expect(row.name).toBe('TP1 - Xavi [2026-10-31 - Open End]');
    expect(row).toHaveProperty('start_date');
    expect(row.end_date).toBeNull();

    const done = await auth(request.patch(`/members/${memberId}/member-training-plans/${created.body.id}`).send({ status: 'completed' }));
    expect(done.status).toBe(200);
    expect(done.body.end_date).not.toBeNull();
  });

  it('is refused without authentication', async () => {
    expect((await request.get(`/members/${memberId}/member-training-plans`)).status).toBe(401);
  });
});
