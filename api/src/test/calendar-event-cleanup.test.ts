// #4498 — the calendar event cleanup job: execution statuses are consolidated and
// stored, then events that ended more than two years ago are hard-deleted.
//
// Integration: POST /calendar-event-cleanup/run against the real stack. Events and
// bookings are written directly with times relative to the database clock, the run
// is fired over HTTP and the rows are read back. The job is system-wide, so the
// assertions read this file's own gym's rows only.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';
import { SYSTEM_JOBS } from '../domain/systemJobs';
import { JOB_RUN_JOBS, JOB_RUN_SOURCES } from '../domain/jobRuns';

const SECRET = 'calendar-event-cleanup-test-secret';

let gymId: string;
let otherGymId: string;
let centerId: number;
let activityTypeId: number;

function run(secret: string | null = SECRET) {
  const r = request.post('/calendar-event-cleanup/run');
  return secret === null ? r : r.set('X-Internal-Secret', secret);
}

const ago = (interval: string) => `UTC_TIMESTAMP() - INTERVAL ${interval}`;
const ahead = (interval: string) => `UTC_TIMESTAMP() + INTERVAL ${interval}`;

/** An event ending at the SQL expression `ends` (an hour long unless `starts` says otherwise). */
async function createEvent(opts: {
  ends: string;
  starts?: string;
  status?: string;
  deleted?: boolean;
  gym?: string;
  image?: string | null;
}): Promise<number> {
  const gid = opts.gym ?? gymId;
  const { insertId } = await db.query(
    `INSERT INTO calendar_events
       (gym_id, center_id, title, activity_type_id, starts_at, ends_at, status, deleted_at, image_url)
     VALUES (?, ?, 'Cleanup class', ?,
             ${opts.starts ?? `${opts.ends} - INTERVAL 1 HOUR`},
             ${opts.ends}, ?, ${opts.deleted ? 'UTC_TIMESTAMP()' : 'NULL'}, ?)`,
    [gid, gid === gymId ? centerId : null, gid === gymId ? activityTypeId : null, opts.status ?? 'scheduled', opts.image ?? null],
  );
  return insertId;
}

async function createMember(): Promise<number> {
  const { insertId } = await db.query(
    'INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)',
    [gymId, 'Cleanup Member', `cleanup-${Date.now()}-${Math.random().toString(36).slice(2, 7)}@test.com`],
  );
  await db.query(
    `INSERT INTO member_centers (gym_id, member_id, center_id, is_default, assigned_at)
     VALUES (?, ?, ?, 1, UTC_TIMESTAMP())`,
    [gymId, insertId, centerId],
  );
  return insertId;
}

async function book(eventId: number, status: 'booked' | 'pre_booked' | 'waitlisted' | 'cancelled'): Promise<{ bookingId: number; memberId: number }> {
  const memberId = await createMember();
  const { insertId } = await db.query(
    `INSERT INTO calendar_event_bookings (gym_id, center_id, member_id, calendar_event_id, status, booked_at)
     VALUES (?, ?, ?, ?, ?, ${status === 'booked' ? 'UTC_TIMESTAMP()' : 'NULL'})`,
    [gymId, centerId, memberId, eventId, status],
  );
  return { bookingId: insertId, memberId };
}

async function statusOf(id: number): Promise<string | null> {
  const { rows } = await db.query<{ status: string }>('SELECT status FROM calendar_events WHERE id = ?', [id]);
  return rows[0]?.status ?? null;
}

async function exists(table: string, column: string, id: number): Promise<boolean> {
  const { rows } = await db.query(`SELECT 1 FROM ${table} WHERE ${column} = ? LIMIT 1`, [id]);
  return rows.length > 0;
}

beforeAll(async () => {
  process.env.INTERNAL_JOBS_SECRET = SECRET;
  gymId = await createTestGym('Event Cleanup Gym');
  otherGymId = await createTestGym('Event Cleanup Other Gym');
  await createTestMembership(gymId, 'admin');
  const { insertId: cid } = await db.query(
    `INSERT INTO centers (gym_id, name, status) VALUES (?, 'Cleanup Center', 'active')`, [gymId],
  );
  centerId = cid;
  const { insertId: atid } = await db.query(
    `INSERT INTO activity_types (gym_id, name, max_capacity, status) VALUES (?, ?, 10, 'active')`,
    [gymId, `CleanupClass-${Date.now()}`],
  );
  activityTypeId = atid;
});

afterAll(async () => {
  await db.query("DELETE FROM job_run_log WHERE job = 'calendar_event_cleanup'");
  await cleanupTestGyms();
  await db.end();
});

describe('POST /calendar-event-cleanup/run — auth and registration', () => {
  it('answers 401 without the secret, and changes nothing', async () => {
    const id = await createEvent({ ends: ago('2 HOUR') });
    expect((await run(null)).status).toBe(401);
    expect((await run('wrong')).status).toBe(401);
    expect(await statusOf(id)).toBe('scheduled');
    await db.query('DELETE FROM calendar_events WHERE id = ?', [id]);
  });

  it('is a registered system job with its history in job_run_log', () => {
    expect(JOB_RUN_JOBS).toContain('calendar_event_cleanup');
    expect(JOB_RUN_SOURCES.calendar_event_cleanup).toBe('job_run_log');
    expect(SYSTEM_JOBS.find((j) => j.job === 'calendar_event_cleanup')?.path).toBe('/calendar-event-cleanup/run');
  });
});

describe('POST /calendar-event-cleanup/run — status consolidation', () => {
  const ids: Record<string, number> = {};

  beforeAll(async () => {
    ids.booked = await createEvent({ ends: ago('2 HOUR') });
    await book(ids.booked, 'booked');
    ids.preBooked = await createEvent({ ends: ago('3 HOUR') });
    await book(ids.preBooked, 'pre_booked');
    ids.empty = await createEvent({ ends: ago('4 HOUR') });
    ids.onlyWaitlistAndCancelled = await createEvent({ ends: ago('5 HOUR') });
    await book(ids.onlyWaitlistAndCancelled, 'waitlisted');
    await book(ids.onlyWaitlistAndCancelled, 'cancelled');
    ids.future = await createEvent({ ends: ahead('2 HOUR'), starts: ahead('1 HOUR') });
    ids.running = await createEvent({ ends: ahead('1 HOUR'), starts: ago('1 HOUR') });
    ids.completedEmpty = await createEvent({ ends: ago('2 HOUR'), status: 'completed' });
    ids.cancelledBooked = await createEvent({ ends: ago('2 HOUR'), status: 'cancelled' });
    await book(ids.cancelledBooked, 'booked');
    ids.draft = await createEvent({ ends: ago('2 HOUR'), status: 'draft' });
    ids.softDeleted = await createEvent({ ends: ago('2 HOUR'), deleted: true });
    ids.manual = await createEvent({ ends: ago('2 HOUR'), gym: otherGymId });

    // A booked member whose reservation the event-start conversion has not spent yet.
    ids.pendingReservation = await createEvent({ ends: ago('2 HOUR') });
    const { bookingId, memberId } = await book(ids.pendingReservation, 'booked');
    await db.query(
      `INSERT INTO professional_service_reservations
         (gym_id, member_id, calendar_event_booking_id, calendar_event_id, professional_service_id,
          source_kind, source_reference_id, status)
       VALUES (?, ?, ?, ?, 1, 'plan_session', 1, 'reserved')`,
      [gymId, memberId, bookingId, ids.pendingReservation],
    );
  });

  it('stores completed with a booked or pre-booked booking, not_used without one', async () => {
    const res = await run();
    expect(res.status).toBe(200);
    expect(res.body.marked_completed).toBeGreaterThanOrEqual(2);
    expect(res.body.marked_not_used).toBeGreaterThanOrEqual(3);

    expect(await statusOf(ids.booked)).toBe('completed');
    expect(await statusOf(ids.preBooked)).toBe('completed');
    expect(await statusOf(ids.empty)).toBe('not_used');
    // A waiting-list place and a cancelled booking are not participation.
    expect(await statusOf(ids.onlyWaitlistAndCancelled)).toBe('not_used');
    // Any gym's events: the job is system-wide (an ad-hoc entry with no Activity too).
    expect(await statusOf(ids.manual)).toBe('not_used');
  });

  it('leaves events that have not ended, explicit decisions, drafts and deleted rows alone', async () => {
    expect(await statusOf(ids.future)).toBe('scheduled');
    expect(await statusOf(ids.running)).toBe('scheduled');
    expect(await statusOf(ids.completedEmpty)).toBe('completed');
    expect(await statusOf(ids.cancelledBooked)).toBe('cancelled');
    expect(await statusOf(ids.draft)).toBe('draft');
    expect(await statusOf(ids.softDeleted)).toBe('scheduled');
  });

  it('waits for an unconverted reservation before deciding the event', async () => {
    expect(await statusOf(ids.pendingReservation)).toBe('scheduled');
    await db.query(
      "UPDATE professional_service_reservations SET status = 'consumed', consumed_at = UTC_TIMESTAMP() WHERE calendar_event_id = ?",
      [ids.pendingReservation],
    );
    expect((await run()).status).toBe(200);
    expect(await statusOf(ids.pendingReservation)).toBe('completed');
  });

  it('is idempotent: a rerun changes none of the decided rows', async () => {
    const { rows: before } = await db.query(
      'SELECT id, status, modified_at FROM calendar_events WHERE gym_id = ? ORDER BY id', [gymId],
    );
    expect((await run()).status).toBe(200);
    const { rows: after } = await db.query(
      'SELECT id, status, modified_at FROM calendar_events WHERE gym_id = ? ORDER BY id', [gymId],
    );
    expect(after).toEqual(before);
  });

  it('is what the admin reads report afterwards', async () => {
    const res = await request.get(`/class-sessions/${ids.empty}`)
      .set({ Authorization: TEST_AUTH_HEADER, 'x-gym-id': gymId });
    expect(res.status).toBe(200);
    expect(res.body.execution_status).toBe('not_used');
  });

  it('records the run in job_run_log with its counts', async () => {
    const { rows } = await db.query<{ status: string; details: any }>(
      "SELECT status, details FROM job_run_log WHERE job = 'calendar_event_cleanup' ORDER BY id DESC LIMIT 1",
    );
    expect(rows[0].status).toBe('completed');
    const details = typeof rows[0].details === 'string' ? JSON.parse(rows[0].details) : rows[0].details;
    expect(details).toHaveProperty('marked_completed');
    expect(details).toHaveProperty('marked_not_used');
    expect(details).toHaveProperty('deleted');
    expect(details.metrics.processed).toBe(details.metrics.updated + details.metrics.deleted);
  });
});

describe('a staff booking on a not_used slot reopens it', () => {
  it('books the late walk-in and the next run stores completed', async () => {
    const id = await createEvent({ ends: ago('6 HOUR') });
    expect((await run()).status).toBe(200);
    expect(await statusOf(id)).toBe('not_used');

    const memberId = await createMember();
    const res = await request.post('/bookings')
      .set({ Authorization: TEST_AUTH_HEADER, 'x-gym-id': gymId })
      .send({ member_id: memberId, class_session_id: id, override_eligibility: true });
    expect(res.status).toBe(201);
    expect(await statusOf(id)).toBe('scheduled');

    expect((await run()).status).toBe(200);
    expect(await statusOf(id)).toBe('completed');
  });
});

describe('POST /calendar-event-cleanup/run — two-year purge', () => {
  it('hard-deletes events that ended more than two years ago, with their dependants', async () => {
    const old = await createEvent({ ends: ago('2 YEAR') + ' - INTERVAL 1 DAY', status: 'completed' });
    const { bookingId, memberId } = await book(old, 'booked');
    await db.query(
      `INSERT INTO calendar_event_translations (calendar_event_id, locale, name) VALUES (?, 'es', 'Clase')`,
      [old],
    );
    const { insertId: reservationId } = await db.query(
      `INSERT INTO professional_service_reservations
         (gym_id, member_id, calendar_event_booking_id, calendar_event_id, professional_service_id,
          source_kind, source_reference_id, status, consumed_at)
       VALUES (?, ?, ?, ?, 1, 'plan_session', 1, 'consumed', UTC_TIMESTAMP())`,
      [gymId, memberId, bookingId, old],
    );
    const { insertId: consumptionId } = await db.query(
      `INSERT INTO professional_service_consumptions
         (gym_id, member_id, calendar_event_booking_id, calendar_event_id, professional_service_id,
          source_kind, source_reference_id, product_id, reason)
       VALUES (?, ?, ?, ?, 1, 'plan_session', 1, 1, 'attendance')`,
      [gymId, memberId, bookingId, old],
    );
    const oldDeleted = await createEvent({ ends: ago('3 YEAR'), deleted: true });
    const recent = await createEvent({ ends: ago('2 YEAR') + ' + INTERVAL 1 DAY', status: 'completed' });

    const res = await run();
    expect(res.status).toBe(200);
    expect(res.body.deleted).toBeGreaterThanOrEqual(2);
    expect(res.body.retention_years).toBe(2);

    expect(await exists('calendar_events', 'id', old)).toBe(false);
    expect(await exists('calendar_events', 'id', oldDeleted)).toBe(false);
    expect(await exists('calendar_event_bookings', 'id', bookingId)).toBe(false);
    expect(await exists('professional_service_reservations', 'id', reservationId)).toBe(false);
    expect(await exists('calendar_event_translations', 'calendar_event_id', old)).toBe(false);
    expect(await exists('calendar_events', 'id', recent)).toBe(true);

    // The spend ledger is the balance's: it survives, detached from the purged booking.
    const { rows } = await db.query(
      'SELECT calendar_event_booking_id, calendar_event_id FROM professional_service_consumptions WHERE id = ?',
      [consumptionId],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].calendar_event_booking_id).toBeNull();
    expect(Number(rows[0].calendar_event_id)).toBe(old);
    // The member is untouched.
    expect(await exists('members', 'id', memberId)).toBe(true);
  });

  it('a rerun deletes nothing more of what it kept', async () => {
    const recent = await createEvent({ ends: ago('700 DAY'), status: 'not_used' });
    expect((await run()).status).toBe(200);
    expect((await run()).status).toBe(200);
    expect(await exists('calendar_events', 'id', recent)).toBe(true);
  });
});
