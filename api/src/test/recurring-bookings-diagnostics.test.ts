// #3808 stage 5 — Cordel → Jobs: Debug and Sandbox runs for the Recurring Bookings job.
// Debug is the real run (books the free dates of each stored weekly slot and alerts the member
// about the dates it cannot take) and reports every evaluated date; Sandbox reports the same and
// writes nothing — no booking, no alert, no skip ledger row; the gym scope narrows the members
// the job walks. Each diagnostic run is recorded in `job_run_log`, never in the nightly
// `recurring_booking_run_log`.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { DateTime } from 'luxon';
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

const auth = (r: any) => r.set('Authorization', TEST_AUTH_HEADER);
const run = (body: object) => auth(request.post('/platform/job-runs/jobs/recurring_bookings/run')).send(body);
const report = (runId: string) => auth(request.get(`/platform/job-runs/runs/${encodeURIComponent(runId)}/report`));

let seq = 0;
const uniq = () => `${Date.now()}-${(seq += 1)}-${Math.random().toString(36).slice(2, 6)}`;
const SQL = 'yyyy-MM-dd HH:mm:ss';

/**
 * A UTC gym whose member holds a stored weekly slot (weekday three days from today, 10:00)
 * with a session package for its Professional Service. The weekly occurrences cover the whole
 * two-month window except the first date, which has none (a `no_occurrence` date to alert on).
 */
async function memberWithSlot(gymName: string, memberName: string, activityName: string) {
  const gymId = await createTestGym(gymName);
  await db.query("UPDATE gyms SET timezone = 'UTC' WHERE id = ?", [gymId]);
  const { insertId: memberId } = await db.query('INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)',
    [gymId, memberName, `rb-diag-${uniq()}@test.com`]);
  const { insertId: serviceId } = await db.query(
    'INSERT INTO professional_services (gym_id, name, is_system, system_key) VALUES (?, ?, 0, NULL)',
    [gymId, `${activityName} PT`]);
  await db.query(`INSERT INTO gym_professional_services (gym_id, professional_service_id, status) VALUES (?, ?, 'active')`,
    [gymId, serviceId]);
  const { insertId: packageId } = await db.query(
    `INSERT INTO class_packages (gym_id, name, number_of_sessions, price, validity_days, status)
     VALUES (?, ?, 60, 100.00, 365, 'active')`, [gymId, `RB Diag Package ${uniq()}`]);
  const { insertId: productId } = await db.query(
    `INSERT INTO products (gym_id, name, type, units, amount, currency, billing_frequency, status, availability, is_system, class_package_id)
     VALUES (?, ?, 'sessions', 60, 100.00, 'EUR', NULL, 'active', 'available', 0, ?)`,
    [gymId, `RB Diag Product ${uniq()}`, packageId]);
  await db.query('INSERT INTO product_professional_services (gym_id, product_id, professional_service_id) VALUES (?, ?, ?)',
    [gymId, productId, serviceId]);
  await db.query(
    `INSERT INTO user_class_packages (gym_id, member_id, class_package_id, expires_at, sessions_remaining, status)
     VALUES (?, ?, ?, ?, 60, 'active')`,
    [gymId, memberId, packageId, DateTime.utc().plus({ days: 120 }).toFormat('yyyy-MM-dd')]);
  const { insertId: activityTypeId } = await db.query(
    `INSERT INTO activity_types (gym_id, name, max_capacity, public_event, status) VALUES (?, ?, 5, 1, 'active')`,
    [gymId, activityName]);

  const weekday = DateTime.utc().plus({ days: 3 }).weekday;
  const now = DateTime.utc();
  let cursor = now.minus({ days: 10 }).startOf('day');
  cursor = cursor.plus({ days: (weekday - cursor.weekday + 7) % 7 });
  const firstFuture = cursor < now ? cursor.plus({ weeks: 1 }) : cursor;
  const skipDate = firstFuture.toFormat('yyyy-MM-dd');
  while (cursor < now.plus({ months: 2, days: 10 })) {
    const start = cursor.set({ hour: 10, minute: 0, second: 0, millisecond: 0 });
    if (start.toFormat('yyyy-MM-dd') !== skipDate) {
      await db.query(
        `INSERT INTO calendar_events (gym_id, title, activity_type_id, professional_service_id, capacity, starts_at, ends_at, status)
         VALUES (?, ?, ?, ?, NULL, ?, ?, 'scheduled')`,
        [gymId, `RB Diag ${uniq()}`, activityTypeId, serviceId, start.toFormat(SQL), start.plus({ hours: 1 }).toFormat(SQL)]);
    }
    cursor = cursor.plus({ weeks: 1 });
  }

  // The slot identity off the router's own grid, so the stored selection matches the projection.
  const grid = await auth(request.get(`/members/${memberId}/personal-training-slots`)).set('x-gym-id', gymId);
  expect(grid.status).toBe(200);
  const slot = grid.body.days.find((d: any) => d.weekday === weekday).slots[0];
  await db.query(
    `INSERT INTO member_recurring_slots
       (gym_id, member_id, iso_weekday, start_time, end_time, activity_type_id, professional_service_id, center_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [gymId, memberId, slot.weekday, `${slot.start_time}:00`, `${slot.end_time}:00`,
      slot.activity_type_id, slot.professional_service_id, slot.center_id ?? null]);
  return { gymId, memberId: Number(memberId), serviceId: Number(serviceId), skipDate };
}

/** The member's place-holding bookings (`booked` and `pre_booked`). */
async function bookings(memberId: number, status: 'booked' | 'pre_booked' | 'any' = 'any'): Promise<number> {
  const { rows } = await db.query<{ n: number }>(
    `SELECT COUNT(*) AS n FROM calendar_event_bookings WHERE member_id = ? AND status IN (${status === 'any' ? "'booked','pre_booked'" : `'${status}'`})`,
    [memberId]);
  return Number(rows[0].n);
}

async function alertsAndNotices(memberId: number): Promise<{ alerts: number; notices: number }> {
  const { rows: a } = await db.query<{ n: number }>(
    "SELECT COUNT(*) AS n FROM member_notifications WHERE member_id = ? AND type = 'recurring_booking_skipped'", [memberId]);
  const { rows: n } = await db.query<{ n: number }>(
    'SELECT COUNT(*) AS n FROM recurring_booking_skip_notices WHERE member_id = ?', [memberId]);
  return { alerts: Number(a[0].n), notices: Number(n[0].n) };
}

describe('Recurring Bookings diagnostics (#3808 stage 5)', () => {
  const savedSecret = process.env.INTERNAL_JOBS_SECRET;
  let a: Awaited<ReturnType<typeof memberWithSlot>>;
  let b: Awaited<ReturnType<typeof memberWithSlot>>;
  let nightlyRuns = 0;

  beforeAll(async () => {
    process.env.INTERNAL_JOBS_SECRET = savedSecret || 'test-internal-jobs-secret';
    a = await memberWithSlot('RB Diag Gym A', 'Ana Slot', 'RB Diag Boxing A');
    b = await memberWithSlot('RB Diag Gym B', 'Bo Slot', 'RB Diag Boxing B');
    const { rows } = await db.query<{ n: number }>('SELECT COUNT(*) AS n FROM recurring_booking_run_log');
    nightlyRuns = Number(rows[0].n);
  });
  afterAll(async () => {
    if (savedSecret === undefined) delete process.env.INTERNAL_JOBS_SECRET;
    else process.env.INTERNAL_JOBS_SECRET = savedSecret;
    await db.query(`DELETE FROM job_run_log WHERE job = 'recurring_bookings' AND run_mode IS NOT NULL`);
    await cleanupTestGyms();
    await db.end();
  });

  it('the Jobs tab offers Debug / Sandbox for the job', async () => {
    const res = await auth(request.get('/platform/job-runs/jobs'));
    const byJob = Object.fromEntries(res.body.items.map((i: any) => [i.job, i.diagnostics]));
    expect(byJob.recurring_bookings).toBe(true);
  });

  it('Sandbox books nothing, alerts nobody and reports every date of the scoped gym\'s slot', async () => {
    const res = await run({ mode: 'sandbox', gym_id: a.gymId });
    expect(res.status).toBe(200);
    const latest = res.body.latest_run;
    expect(latest).toMatchObject({ job: 'recurring_bookings', mode: 'sandbox', gym_scope: { id: a.gymId }, report_available: true });

    expect(await bookings(a.memberId)).toBe(0);
    expect(await bookings(b.memberId)).toBe(0);
    expect(await alertsAndNotices(a.memberId)).toEqual({ alerts: 0, notices: 0 });

    const rep = await report(latest.id);
    expect(rep.status).toBe(200);
    expect(rep.body.amount).toBe('count');
    const rows = rep.body.rows;
    expect(rows.length).toBeGreaterThan(2);
    expect(rows.every((r: any) => r.gym_id === a.gymId && r.member_name === 'Ana Slot')).toBe(true);

    const processed = rows.filter((r: any) => r.process_status === 'processed');
    expect(processed.length).toBe(rows.length - 1);
    expect(processed[0]).toMatchObject({
      gym_name: 'RB Diag Gym A', member_id: String(a.memberId), amount: 1,
      related_entity_name: 'RB Diag Boxing A PT', related_entity_id: String(a.serviceId),
      provider_status: null, provider_message: null,
    });
    expect(processed[0].entity_id).not.toBeNull();
    expect(processed[0].entity_name).toMatch(/^RB Diag Boxing A \d{4}-\d{2}-\d{2} 10:00-11:00$/);
    // #4568: every bookable date of the slot lies past the 7-day booking horizon (the first one,
    // three days out, has no session), so the Sandbox reports the Pre-booking the run stores.
    expect(processed.every((r: any) => /^Would pre-book: the date is past the 7-day booking horizon/.test(r.internal_message))).toBe(true);

    const skipped = rows.filter((r: any) => r.process_status === 'skipped');
    expect(skipped).toHaveLength(1);
    expect(skipped[0]).toMatchObject({ entity_id: null, amount: null });
    expect(skipped[0].entity_name).toContain(a.skipDate);
    expect(skipped[0].internal_message).toBe('Skipped: no session is scheduled on this date; would alert the member');

    // #4521: a date the run would book is created (one booking occurrence), never updated.
    expect(latest.metrics).toEqual({ processed: rows.length, created: processed.length, updated: 0, skipped: 1, failed: 0, deleted: 0 });
  });

  it('Debug books and alerts within the scope only, and a second run finds the dates already held', async () => {
    const res = await run({ mode: 'debug', gym_id: a.gymId });
    expect(res.status).toBe(200);
    const rep = await report(res.body.latest_run.id);
    const processed = rep.body.rows.filter((r: any) => r.process_status === 'processed');
    expect(processed.length).toBeGreaterThan(1);
    // #4568: past the horizon the one-off package is not drawn on: every date is Pre-booked.
    expect(processed.every((r: any) => /^Pre-booked: no unit reserved .* \(booking \d+\)$/.test(r.internal_message))).toBe(true);
    expect(processed.every((r: any) => r.amount === 1)).toBe(true);
    const skipped = rep.body.rows.filter((r: any) => r.process_status === 'skipped');
    expect(skipped[0].internal_message).toBe('Skipped: no session is scheduled on this date; alerted the member');

    expect(await bookings(a.memberId, 'pre_booked')).toBe(processed.length);
    expect(await bookings(a.memberId, 'booked')).toBe(0);
    expect(await alertsAndNotices(a.memberId)).toEqual({ alerts: 1, notices: 1 });
    expect(await bookings(b.memberId)).toBe(0);
    expect(await alertsAndNotices(b.memberId)).toEqual({ alerts: 0, notices: 0 });

    const again = await run({ mode: 'debug', gym_id: a.gymId });
    const rep2 = await report(again.body.latest_run.id);
    expect(rep2.body.rows.every((r: any) => r.process_status === 'skipped' && r.amount === null)).toBe(true);
    expect(rep2.body.rows.filter((r: any) => r.internal_message === 'Skipped: the member already holds this date'))
      .toHaveLength(processed.length);
    expect(again.body.latest_run.metrics).toMatchObject({ created: 0, updated: 0 });
    expect(await bookings(a.memberId, 'pre_booked')).toBe(processed.length);
    expect(await bookings(a.memberId, 'booked')).toBe(0);
    expect(await alertsAndNotices(a.memberId)).toEqual({ alerts: 1, notices: 1 });

    // A diagnostic run is recorded in job_run_log, never as a nightly run.
    const { rows } = await db.query<{ n: number }>('SELECT COUNT(*) AS n FROM recurring_booking_run_log');
    expect(Number(rows[0].n)).toBe(nightlyRuns);
  });
});
