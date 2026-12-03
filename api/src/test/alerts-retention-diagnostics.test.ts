// #3808 stage 8 — Cordel → Jobs: Play with Debug and Play Sandbox for the Alerts Retention
// job. Debug deletes the expired alerts and past skip notices of the scoped gym (as the
// ordinary run does) and reports each; Sandbox reports the same and deletes nothing; the gym
// scope narrows what the job selects.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, request } from './helpers';
import { alertReportTitle } from '../domain/alertsRetention';

vi.mock('@clerk/backend', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@clerk/backend')>();
  return {
    ...actual,
    verifyToken: vi.fn().mockResolvedValue({ sub: 'test-user-id' }),
    createClerkClient: vi.fn(() => ({
      users: {
        getUser: vi.fn().mockResolvedValue({
          publicMetadata: { platform_role: 'superadmin' }, fullName: 'Tester', firstName: 'Test', lastName: 'Er',
        }),
        getUserList: vi.fn().mockResolvedValue({ data: [], totalCount: 0 }),
      },
      invitations: { createInvitation: vi.fn(), revokeInvitation: vi.fn() },
      emailAddresses: { getEmailAddress: vi.fn() },
    })),
  };
});

const auth = (r: any) => r.set('Authorization', TEST_AUTH_HEADER);
const run = (body: object) => auth(request.post('/platform/job-runs/jobs/alerts_retention_cleanup/run')).send(body);
const report = (runId: string) => auth(request.get(`/platform/job-runs/runs/${encodeURIComponent(runId)}/report`));

let seq = 0;
const uniq = () => `${Date.now()}-${(seq += 1)}-${Math.random().toString(36).slice(2, 6)}`;

async function member(gymId: string, name: string): Promise<number> {
  const { insertId } = await db.query('INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)',
    [gymId, name, `ar-diag-${uniq()}@test.com`]);
  return insertId as number;
}

async function alert(gymId: string, memberId: number, ageDays: number, payload: object, type = 'staff_message'): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO member_notifications (gym_id, member_id, type, entity_type, entity_id, payload, created_at)
     VALUES (?, ?, ?, 'calendar_event', 77, ?, DATE_SUB(UTC_TIMESTAMP(), INTERVAL ? DAY))`,
    [gymId, memberId, type, JSON.stringify(payload), ageDays]);
  return insertId as number;
}

async function skipNotice(gymId: string, memberId: number, offsetDays: number): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO recurring_booking_skip_notices (gym_id, member_id, slot_key, skip_date)
     VALUES (?, ?, ?, UTC_DATE() + INTERVAL ? DAY)`, [gymId, memberId, `slot-${uniq()}`, offsetDays]);
  return insertId as number;
}

async function exists(table: string, id: number): Promise<boolean> {
  const { rows } = await db.query<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table} WHERE id = ?`, [id]);
  return Number(rows[0].n) === 1;
}

describe('alertReportTitle', () => {
  it('reads the payload title, else the type', () => {
    expect(alertReportTitle('staff_message', { title: 'Hello' })).toBe('Hello');
    expect(alertReportTitle('staff_message', '{"title":"Hi"}')).toBe('Hi');
    expect(alertReportTitle('booking_confirmed', { title: '  ' })).toBe('booking_confirmed');
    expect(alertReportTitle('booking_confirmed', null)).toBe('booking_confirmed');
    expect(alertReportTitle('booking_confirmed', 'not json')).toBe('booking_confirmed');
  });
});

describe('Alerts Retention diagnostics (#3808 stage 8)', () => {
  const savedSecret = process.env.INTERNAL_JOBS_SECRET;
  let gymA: string;
  let gymB: string;
  let memberA: number;
  let oldA: number;
  let freshA: number;
  let oldB: number;
  let pastNoticeA: number;
  let futureNoticeA: number;
  let pastNoticeB: number;

  beforeAll(async () => {
    process.env.INTERNAL_JOBS_SECRET = savedSecret || 'test-internal-jobs-secret';
    gymA = await createTestGym('AR Diag Gym A');
    gymB = await createTestGym('AR Diag Gym B');
    memberA = await member(gymA, 'Ana Alerts');
    const memberB = await member(gymB, 'Bo Alerts');
    oldA = await alert(gymA, memberA, 40, { title: 'Old news' });
    freshA = await alert(gymA, memberA, 2, { title: 'Fresh news' });
    oldB = await alert(gymB, memberB, 40, { title: 'Other gym' });
    pastNoticeA = await skipNotice(gymA, memberA, -1);
    futureNoticeA = await skipNotice(gymA, memberA, 3);
    pastNoticeB = await skipNotice(gymB, memberB, -1);
  });
  afterAll(async () => {
    if (savedSecret === undefined) delete process.env.INTERNAL_JOBS_SECRET;
    else process.env.INTERNAL_JOBS_SECRET = savedSecret;
    await db.query(`DELETE FROM job_run_log WHERE job = 'alerts_retention_cleanup' AND run_mode IS NOT NULL`);
    await cleanupTestGyms();
    await db.end();
  });

  it('the Jobs tab offers Debug / Sandbox for the job', async () => {
    const res = await auth(request.get('/platform/job-runs/jobs'));
    const byJob = Object.fromEntries(res.body.items.map((i: any) => [i.job, i.diagnostics]));
    expect(byJob.alerts_retention_cleanup).toBe(true);
  });

  it('Sandbox deletes nothing and reports the gym\'s expired alerts and past skip notices', async () => {
    const res = await run({ mode: 'sandbox', gym_id: gymA });
    expect(res.status).toBe(200);
    const latest = res.body.latest_run;
    expect(latest).toMatchObject({ mode: 'sandbox', gym_scope: { id: gymA }, report_available: true });

    for (const id of [oldA, freshA, oldB]) expect(await exists('member_notifications', id)).toBe(true);
    for (const id of [pastNoticeA, futureNoticeA, pastNoticeB]) expect(await exists('recurring_booking_skip_notices', id)).toBe(true);

    const rep = await report(latest.id);
    expect(rep.status).toBe(200);
    expect(rep.body.rows.map((r: any) => r.entity_id).sort()).toEqual([String(oldA), String(pastNoticeA)].sort());
    const a = rep.body.rows.find((r: any) => r.entity_id === String(oldA) && r.entity_name === 'Old news');
    expect(a).toMatchObject({
      gym_id: gymA, gym_name: 'AR Diag Gym A', member_id: String(memberA), member_name: 'Ana Alerts',
      related_entity_name: 'calendar_event', related_entity_id: '77',
      process_status: 'processed', amount: null, provider_status: null,
    });
    expect(a.internal_message).toMatch(/^Would delete/);
    const n = rep.body.rows.find((r: any) => r.entity_id === String(pastNoticeA) && r.entity_name !== 'Old news');
    expect(n.internal_message).toMatch(/^Would delete/);
  });

  it('Debug deletes within the scope only, and a second run finds nothing', async () => {
    const res = await run({ mode: 'debug', gym_id: gymA });
    expect(res.status).toBe(200);
    expect(await exists('member_notifications', oldA)).toBe(false);
    expect(await exists('member_notifications', freshA)).toBe(true);
    expect(await exists('member_notifications', oldB)).toBe(true);
    expect(await exists('recurring_booking_skip_notices', pastNoticeA)).toBe(false);
    expect(await exists('recurring_booking_skip_notices', futureNoticeA)).toBe(true);
    expect(await exists('recurring_booking_skip_notices', pastNoticeB)).toBe(true);

    const rep = await report(res.body.latest_run.id);
    expect(rep.body.rows).toHaveLength(2);
    expect(rep.body.rows.every((r: any) => /^Deleted/.test(r.internal_message))).toBe(true);

    const again = await run({ mode: 'debug', gym_id: gymA });
    const rep2 = await report(again.body.latest_run.id);
    expect(rep2.body.rows).toEqual([]);
  });
});
