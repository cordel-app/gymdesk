// #3804 — the daily retention cleanup of members' alerts.
//
// Integration: POST /alerts-retention/run against the real stack. Alerts are
// written directly with a chosen `created_at`, the run is fired over HTTP and the
// surviving rows are read back. The job is system-wide, so assertions are made
// on this file's own gyms' rows only.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import { cleanupTestGyms, createTestGym, request } from './helpers';
import { SYSTEM_JOBS } from '../domain/systemJobs';
import { JOB_RUN_JOBS, JOB_RUN_SOURCES } from '../domain/jobRuns';
import { DELETE_EXPIRED_ALERTS_SQL } from '../domain/alertsRetention';

const SECRET = 'alerts-retention-test-secret';

let gymA: string;
let gymB: string;
let memberA: number;
let memberB: number;

function run(secret: string | null = SECRET) {
  const r = request.post('/alerts-retention/run');
  return secret === null ? r : r.set('X-Internal-Secret', secret);
}

async function createMember(gymId: string): Promise<number> {
  const { insertId } = await db.query(
    'INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)',
    [gymId, 'Retention Member', `retention-${Date.now()}-${Math.random().toString(36).slice(2, 7)}@test.com`],
  );
  return insertId;
}

/** Inserts an alert created `ageSql` ago (an SQL interval), read or not. */
async function insertAlert(
  gymId: string, memberId: number, ageSql: string, opts: { type?: string; read?: boolean } = {},
): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO member_notifications (gym_id, member_id, type, payload, read_at, created_at)
     VALUES (?, ?, ?, ?, ${opts.read ? 'UTC_TIMESTAMP()' : 'NULL'}, DATE_SUB(UTC_TIMESTAMP(), INTERVAL ${ageSql}))`,
    [gymId, memberId, opts.type ?? 'booking_confirmed', JSON.stringify({ title: 'T' })],
  );
  return insertId;
}

async function alertIds(gymId: string): Promise<number[]> {
  const { rows } = await db.query<{ id: number }>(
    'SELECT id FROM member_notifications WHERE gym_id = ? ORDER BY id', [gymId],
  );
  return rows.map((r) => Number(r.id));
}

beforeAll(async () => {
  process.env.INTERNAL_JOBS_SECRET = SECRET;
  gymA = await createTestGym('Alerts Retention A');
  gymB = await createTestGym('Alerts Retention B');
  memberA = await createMember(gymA);
  memberB = await createMember(gymB);
});

afterAll(async () => {
  await db.query("DELETE FROM job_run_log WHERE job = 'alerts_retention_cleanup'");
  await cleanupTestGyms();
  await db.end();
});

describe('POST /alerts-retention/run — auth', () => {
  it('answers 401 without the secret, and deletes nothing', async () => {
    const old = await insertAlert(gymA, memberA, '40 DAY');
    expect((await run(null)).status).toBe(401);
    expect((await run('wrong')).status).toBe(401);
    expect(await alertIds(gymA)).toContain(old);
    await db.query('DELETE FROM member_notifications WHERE id = ?', [old]);
  });
});

describe('POST /alerts-retention/run — the 30-day rule', () => {
  let kept: number[];
  let expired: number[];

  beforeAll(async () => {
    expired = [
      await insertAlert(gymA, memberA, '31 DAY'),
      await insertAlert(gymA, memberA, '31 DAY', { read: true }),
      await insertAlert(gymA, memberA, '90 DAY', { type: 'staff_message' }),
      await insertAlert(gymA, memberA, '43201 MINUTE'),
      await insertAlert(gymB, memberB, '45 DAY', { type: 'event_cancelled', read: true }),
    ];
    kept = [
      await insertAlert(gymA, memberA, '0 SECOND'),
      await insertAlert(gymA, memberA, '29 DAY', { read: true }),
      await insertAlert(gymA, memberA, '43199 MINUTE'),
      await insertAlert(gymB, memberB, '1 DAY'),
    ];
  });

  it('deletes every alert older than 30 days, read or unread, any type, in every gym', async () => {
    const res = await run();
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ retention_days: 30 });
    expect(res.body.alerts_deleted).toBeGreaterThanOrEqual(expired.length);
    expect(typeof res.body.cutoff).toBe('string');

    const remaining = [...(await alertIds(gymA)), ...(await alertIds(gymB))];
    for (const id of expired) expect(remaining).not.toContain(id);
    for (const id of kept) expect(remaining).toContain(id);
  });

  it('is idempotent: a second run deletes nothing of what is left', async () => {
    const before = [...(await alertIds(gymA)), ...(await alertIds(gymB))];
    const res = await run();
    expect(res.status).toBe(200);
    const after = [...(await alertIds(gymA)), ...(await alertIds(gymB))];
    expect(after).toEqual(before);
  });

  it('records each run in job_run_log with the number deleted', async () => {
    const { rows } = await db.query<{ status: string; http_status: number; details: any }>(
      `SELECT status, http_status, details FROM job_run_log
        WHERE job = 'alerts_retention_cleanup' ORDER BY id DESC LIMIT 1`,
    );
    expect(rows[0]).toMatchObject({ status: 'completed', http_status: 200 });
    const details = typeof rows[0].details === 'string' ? JSON.parse(rows[0].details) : rows[0].details;
    expect(details).toMatchObject({ retention_days: 30, alerts_deleted: expect.any(Number) });
    // #3804 (reopened): the standard counters, one Alert each, every one of them deleted.
    expect(details.metrics).toEqual({
      processed: details.alerts_deleted, created: 0, updated: 0, skipped: 0, failed: 0, deleted: details.alerts_deleted,
    });
    const m = details.metrics;
    expect(m.processed).toBe(m.created + m.updated + m.skipped + m.failed + m.deleted);
  });
});

describe('POST /alerts-retention/run — batching', () => {
  it('deletes more expired alerts than one batch holds', async () => {
    const limit = Number(/LIMIT (\d+)/.exec(DELETE_EXPIRED_ALERTS_SQL)![1]);
    const total = limit + 3;
    const values = Array.from({ length: total }, () => '(?, ?, ?, ?, DATE_SUB(UTC_TIMESTAMP(), INTERVAL 60 DAY))').join(', ');
    const params = Array.from({ length: total }, () => [gymB, memberB, 'booking_confirmed', '{}']).flat();
    await db.query(
      `INSERT INTO member_notifications (gym_id, member_id, type, payload, created_at) VALUES ${values}`, params,
    );
    const res = await run();
    expect(res.status).toBe(200);
    expect(res.body.alerts_deleted).toBeGreaterThanOrEqual(total);
    expect(res.body.batches).toBeGreaterThanOrEqual(2);
    const { rows } = await db.query<{ n: number }>(
      `SELECT COUNT(*) AS n FROM member_notifications
        WHERE gym_id = ? AND created_at < DATE_SUB(UTC_TIMESTAMP(), INTERVAL 30 DAY)`, [gymB],
    );
    expect(Number(rows[0].n)).toBe(0);
  });
});

describe('POST /alerts-retention/run — the recurring-booking skip dedupe', () => {
  it('prunes a skip notice once its date has passed and keeps the future ones', async () => {
    await db.query(
      `INSERT INTO recurring_booking_skip_notices (gym_id, member_id, slot_key, skip_date) VALUES
         (?, ?, 'k', DATE_SUB(UTC_DATE(), INTERVAL 1 DAY)),
         (?, ?, 'k', UTC_DATE()),
         (?, ?, 'k', DATE_ADD(UTC_DATE(), INTERVAL 45 DAY))`,
      [gymA, memberA, gymA, memberA, gymA, memberA],
    );
    const res = await run();
    expect(res.status).toBe(200);
    const { rows } = await db.query<{ d: string }>(
      `SELECT DATEDIFF(skip_date, UTC_DATE()) AS d FROM recurring_booking_skip_notices
        WHERE gym_id = ? ORDER BY skip_date`, [gymA],
    );
    expect(rows.map((r) => Number(r.d))).toEqual([0, 45]);
  });
});

describe('alerts_retention_cleanup — registration', () => {
  it('is a system job with its history in job_run_log, scheduled every Sunday at 22:00 UTC', () => {
    expect(JOB_RUN_JOBS).toContain('alerts_retention_cleanup');
    expect(JOB_RUN_SOURCES.alerts_retention_cleanup).toBe('job_run_log');
    const job = SYSTEM_JOBS.find((j) => j.job === 'alerts_retention_cleanup')!;
    expect(job).toMatchObject({ path: '/alerts-retention/run', manual: true });
    expect(job.schedule).toHaveLength(1);
    // #4569: every Sunday at 22:00 UTC.
    expect(job.schedule).toEqual(['0 22 * * 0']);
  });
});
