// #3808 stage 6 — Cordel → Jobs: Play with Debug and Play Sandbox for the Booking Reminders
// job. Debug raises the 2-hour reminders the scheduled pass would (through its own writer) and
// reports one row per booking it evaluated; Sandbox reports the same and writes no alert (so
// sends no push); the gym scope narrows what the job selects.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, request } from './helpers';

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

const REMINDER = 'booking_reminder_2h';
const auth = (r: any) => r.set('Authorization', TEST_AUTH_HEADER);
const run = (body: object) => auth(request.post('/platform/job-runs/jobs/booking_reminders/run')).send(body);
const report = (runId: string) => auth(request.get(`/platform/job-runs/runs/${encodeURIComponent(runId)}/report`));

/** A member of `gymId` booked on a session starting in 60 minutes; answers both ids. */
async function bookedSoon(gymId: string, memberName: string, title: string) {
  const { insertId: centerId } = await db.query(
    `INSERT INTO centers (gym_id, name, status) VALUES (?, ?, 'active')`, [gymId, `${title} Center`]);
  const { insertId: eventId } = await db.query(
    `INSERT INTO calendar_events (gym_id, center_id, title, starts_at, ends_at, status)
     VALUES (?, ?, ?, DATE_ADD(UTC_TIMESTAMP(), INTERVAL 60 MINUTE), DATE_ADD(UTC_TIMESTAMP(), INTERVAL 120 MINUTE), 'scheduled')`,
    [gymId, centerId, title]);
  const { insertId: memberId } = await db.query(
    'INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)',
    [gymId, memberName, `br-diag-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@test.com`]);
  await db.query(
    `INSERT INTO calendar_event_bookings (gym_id, center_id, member_id, calendar_event_id, status, attendance_status, booked_at)
     VALUES (?, ?, ?, ?, 'booked', 'pending', UTC_TIMESTAMP())`, [gymId, centerId, memberId, eventId]);
  return { memberId: Number(memberId), eventId: Number(eventId) };
}

async function reminderCount(memberId: number): Promise<number> {
  const { rows } = await db.query<{ n: number }>(
    'SELECT COUNT(*) AS n FROM member_notifications WHERE member_id = ? AND type = ?', [memberId, REMINDER]);
  return Number(rows[0].n);
}

describe('Booking Reminders diagnostics (#3808 stage 6)', () => {
  const savedSecret = process.env.INTERNAL_JOBS_SECRET;
  let gymA: string;
  let gymB: string;
  let a: { memberId: number; eventId: number };
  let b: { memberId: number; eventId: number };

  beforeAll(async () => {
    process.env.INTERNAL_JOBS_SECRET = savedSecret || 'test-internal-jobs-secret';
    gymA = await createTestGym('BR Diag Gym A');
    gymB = await createTestGym('BR Diag Gym B');
    a = await bookedSoon(gymA, 'Ana Remind', 'Spin A');
    b = await bookedSoon(gymB, 'Bo Remind', 'Spin B');
  });
  afterAll(async () => {
    if (savedSecret === undefined) delete process.env.INTERNAL_JOBS_SECRET;
    else process.env.INTERNAL_JOBS_SECRET = savedSecret;
    await db.query(`DELETE FROM job_run_log WHERE job = 'booking_reminders' AND run_mode IS NOT NULL`);
    await cleanupTestGyms();
    await db.end();
  });

  it('the Jobs tab offers Debug / Sandbox for the job', async () => {
    const res = await auth(request.get('/platform/job-runs/jobs'));
    const byJob = Object.fromEntries(res.body.items.map((i: any) => [i.job, i.diagnostics]));
    expect(byJob.booking_reminders).toBe(true);
  });

  it('Sandbox writes no alert and reports the gym\'s booking owed a reminder', async () => {
    const res = await run({ mode: 'sandbox', gym_id: gymA });
    expect(res.status).toBe(200);
    const latest = res.body.latest_run;
    expect(latest).toMatchObject({ mode: 'sandbox', gym_scope: { id: gymA }, report_available: true });
    // #4527: the unit is a reminder candidate, counted as Debug and the scheduled pass count it.
    expect(latest.metrics).toEqual({ processed: 1, created: 1, updated: 0, skipped: 0, failed: 0, deleted: 0 });

    expect(await reminderCount(a.memberId)).toBe(0);
    expect(await reminderCount(b.memberId)).toBe(0);

    const rep = await report(latest.id);
    expect(rep.status).toBe(200);
    expect(rep.body.rows).toHaveLength(1);
    expect(rep.body.rows[0]).toMatchObject({
      gym_id: gymA, gym_name: 'BR Diag Gym A', member_id: String(a.memberId), member_name: 'Ana Remind',
      entity_name: 'Spin A', entity_id: String(a.eventId),
      related_entity_name: null, process_status: 'processed', amount: null, provider_status: null,
    });
    expect(rep.body.rows[0].internal_message).toMatch(/^Would raise the 2-hour reminder/);
  });

  it('Debug raises the reminder within the scope only, and a second run finds nothing owed', async () => {
    const res = await run({ mode: 'debug', gym_id: gymA });
    expect(res.status).toBe(200);
    expect(res.body.latest_run.metrics).toEqual({ processed: 1, created: 1, updated: 0, skipped: 0, failed: 0, deleted: 0 });
    expect(await reminderCount(a.memberId)).toBe(1);
    expect(await reminderCount(b.memberId)).toBe(0);

    const rep = await report(res.body.latest_run.id);
    expect(rep.body.rows).toHaveLength(1);
    expect(rep.body.rows[0]).toMatchObject({ process_status: 'processed', entity_id: String(a.eventId) });
    expect(rep.body.rows[0].internal_message).toMatch(/^Raised the 2-hour reminder/);

    const again = await run({ mode: 'debug', gym_id: gymA });
    expect(again.status).toBe(200);
    const rep2 = await report(again.body.latest_run.id);
    expect(rep2.body.rows).toHaveLength(0);
    expect(await reminderCount(a.memberId)).toBe(1);
  });
});
