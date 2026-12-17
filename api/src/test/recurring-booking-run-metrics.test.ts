// #4521 — the Recurring Bookings run counts booking occurrences, never Members, and every
// scheduled (unscoped) call leaves a run-log row carrying the HTTP status it answered.
//
// The run is unscoped here (only an unscoped call writes `recurring_booking_run_log`), so it
// walks every Member with stored slots in the database. Assertions on the whole run are
// therefore relations (the counters reconcile, the log and the Jobs API agree with the
// response); the exact per-outcome counts are asserted on this file's own Member entry.
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { DateTime } from 'luxon';
import { db } from '../infra/db';
import { invalidateFeatureFlagsCache } from '../infra/featureFlags';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';

const role = vi.hoisted(() => ({ value: 'superadmin' as string | undefined }));

vi.mock('@clerk/backend', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@clerk/backend')>();
  return {
    ...actual,
    verifyToken: vi.fn().mockResolvedValue({ sub: 'test-user-id' }),
    createClerkClient: vi.fn(() => ({
      users: {
        getUser: vi.fn().mockImplementation(async () => ({
          publicMetadata: role.value ? { platform_role: role.value } : {},
          fullName: 'Tester', firstName: 'Test', lastName: 'Er',
        })),
        getUserList: vi.fn().mockResolvedValue({ data: [], totalCount: 0 }),
      },
      invitations: { createInvitation: vi.fn(), revokeInvitation: vi.fn() },
      emailAddresses: { getEmailAddress: vi.fn() },
    })),
  };
});

const SECRET = 'test-recurring-booking-metrics-secret';
const FEATURE = 'organization.professional_services';
const SQL = 'yyyy-MM-dd HH:mm:ss';
let seq = 0;
const uniq = () => `${Date.now()}-${(seq += 1)}-${Math.random().toString(36).slice(2, 6)}`;

const runJob = () => request.post('/recurring-bookings/run').set('x-internal-secret', SECRET).send({ detail: true });

async function setFeature(enabled: boolean): Promise<void> {
  await db.query('UPDATE feature_flags SET enabled = ? WHERE feature_key = ?', [enabled ? 1 : 0, FEATURE]);
  invalidateFeatureFlagsCache();
}

async function lastLogRow(): Promise<Record<string, any>> {
  const { rows } = await db.query<Record<string, any>>(
    `SELECT status, http_status, skipped_reason, processed, created, updated, skipped, failed, notified
       FROM recurring_booking_run_log ORDER BY id DESC LIMIT 1`,
  );
  return rows[0];
}

async function latestJobRun(): Promise<any> {
  const res = await request.get('/platform/job-runs?job=recurring_bookings&limit=1').set('Authorization', TEST_AUTH_HEADER);
  expect(res.status).toBe(200);
  return res.body.items[0];
}

let gymId: string;
let memberId: number;
let prebookedEventId: number;

beforeAll(async () => {
  process.env.INTERNAL_JOBS_SECRET = SECRET;
  await setFeature(true);

  gymId = await createTestGym('RBM Gym');
  await db.query("UPDATE gyms SET timezone = 'UTC' WHERE id = ?", [gymId]);
  await createTestMembership(gymId, 'admin');
  ({ insertId: memberId } = await db.query(
    'INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)', [gymId, 'RBM Member', `rbm-${uniq()}@test.com`]));

  const { insertId: serviceId } = await db.query(
    'INSERT INTO professional_services (gym_id, name, is_system, system_key) VALUES (?, ?, 0, NULL)', [gymId, `RBM PT ${uniq()}`]);
  await db.query("INSERT INTO gym_professional_services (gym_id, professional_service_id, status) VALUES (?, ?, 'active')", [gymId, serviceId]);

  // A one-off package of 1 session: the confirmed Pre-booking takes it, so the second slot's date
  // inside the booking horizon fails for want of a unit, while every date past the horizon is
  // Pre-booked and reserves nothing (#4568).
  const pkgName = `RBM Package ${uniq()}`;
  const { insertId: pkgId } = await db.query(
    "INSERT INTO class_packages (gym_id, name, number_of_sessions, price, validity_days, status) VALUES (?, ?, 1, 30, 365, 'active')",
    [gymId, pkgName]);
  const { insertId: productId } = await db.query(
    `INSERT INTO products (gym_id, name, type, units, amount, currency, billing_frequency, status, availability, is_system, class_package_id)
     VALUES (?, ?, 'sessions', 1, 30, 'EUR', NULL, 'active', 'available', 0, ?)`, [gymId, pkgName, pkgId]);
  await db.query('INSERT INTO product_professional_services (gym_id, product_id, professional_service_id) VALUES (?, ?, ?)',
    [gymId, productId, serviceId]);
  await db.query(
    `INSERT INTO user_class_packages (gym_id, member_id, class_package_id, expires_at, sessions_remaining, status)
     VALUES (?, ?, ?, UTC_TIMESTAMP() + INTERVAL 120 DAY, 1, 'active')`, [gymId, memberId, pkgId]);

  const { insertId: activityId } = await db.query(
    "INSERT INTO activity_types (gym_id, name, max_capacity, public_event, status) VALUES (?, ?, 5, 1, 'active')",
    [gymId, `RBM Activity ${uniq()}`]);
  // Eligible for the service, so each booking reserves one of the package's units.
  await db.query('INSERT INTO activity_type_eligible_professional_services (gym_id, activity_type_id, professional_service_id) VALUES (?, ?, ?)',
    [gymId, activityId, serviceId]);

  // A weekly series three days from today onwards, with the third week left out (a skipped date),
  // and a second one five days from today onwards.
  const weekday = DateTime.utc().plus({ days: 3 }).weekday;
  const weekday2 = DateTime.utc().plus({ days: 5 }).weekday;
  for (let c = DateTime.utc().plus({ days: 5 }).startOf('day'); c < DateTime.utc().plus({ months: 2, days: 10 }); c = c.plus({ weeks: 1 })) {
    const start = c.set({ hour: 10, minute: 0 });
    await db.query(
      `INSERT INTO calendar_events (gym_id, title, activity_type_id, professional_service_id, starts_at, ends_at, status)
       VALUES (?, ?, ?, ?, ?, ?, 'scheduled')`,
      [gymId, `RBM2 ${c.toFormat('yyyy-MM-dd')}`, activityId, serviceId, start.toFormat(SQL), start.plus({ hours: 1 }).toFormat(SQL)]);
  }
  let cursor = DateTime.utc().minus({ days: 10 }).startOf('day');
  cursor = cursor.plus({ days: (weekday - cursor.weekday + 7) % 7 });
  const end = DateTime.utc().plus({ months: 2, days: 10 });
  const firstFuture = DateTime.utc().plus({ days: 3 }).toFormat('yyyy-MM-dd');
  const missing = DateTime.utc().plus({ days: 3 + 14 }).toFormat('yyyy-MM-dd');
  for (; cursor < end; cursor = cursor.plus({ weeks: 1 })) {
    const date = cursor.toFormat('yyyy-MM-dd');
    if (date === missing) continue;
    const start = cursor.set({ hour: 10, minute: 0 });
    const { insertId } = await db.query(
      `INSERT INTO calendar_events (gym_id, title, activity_type_id, professional_service_id, starts_at, ends_at, status)
       VALUES (?, ?, ?, ?, ?, ?, 'scheduled')`,
      [gymId, `RBM ${date}`, activityId, serviceId, start.toFormat(SQL), start.plus({ hours: 1 }).toFormat(SQL)]);
    if (date === firstFuture) prebookedEventId = insertId;
  }

  // The first date already holds a Pre-booked place: the run's settlement confirms it (updated).
  await db.query(
    `INSERT INTO calendar_event_bookings (gym_id, calendar_event_id, member_id, professional_service_id, status, booked_at, prebooked_at)
     VALUES (?, ?, ?, ?, 'pre_booked', UTC_TIMESTAMP(), UTC_TIMESTAMP())`,
    [gymId, prebookedEventId, memberId, serviceId]);

  // The stored weekly pattern, taken from the grid the router itself draws.
  const grid = await request.get(`/members/${memberId}/personal-training-slots`)
    .set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);
  expect(grid.status).toBe(200);
  for (const wd of [weekday, weekday2]) {
    const slot = grid.body.days.find((d: any) => d.weekday === wd).slots[0];
    await db.query(
      `INSERT INTO member_recurring_slots (gym_id, member_id, iso_weekday, start_time, end_time, activity_type_id, professional_service_id, center_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [gymId, memberId, slot.weekday, `${slot.start_time}:00`, `${slot.end_time}:00`, slot.activity_type_id,
        slot.professional_service_id, slot.center_id ?? null]);
  }
});

afterEach(async () => {
  await setFeature(true);
  await db.query('DELETE FROM recurring_booking_run_log');
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

describe('POST /recurring-bookings/run counts booking occurrences (#4521)', () => {
  it('reports created, updated, skipped and failed occurrences that reconcile, in the response, the log and the Jobs API', async () => {
    const res = await runJob();
    expect(res.status).toBe(200);

    // This Member: the Pre-booked date confirmed with the package's unit (updated, counted once),
    // the second slot's date inside the horizon failed for want of a unit, the left-out week
    // skipped, every date past the horizon created as a Pre-booking.
    const mine = res.body.members.find((m: any) => m.gym_id === gymId && m.member_id === memberId);
    const dates = mine.slots.flatMap((s: any) => s.results);
    expect(mine.updated).toBe(1);
    expect(mine.failed).toBe(1);
    expect(mine.skipped).toBe(1);
    expect(mine.created).toBeGreaterThan(1);
    expect(dates.filter((d: any) => d.outcome === 'booked').every((d: any) => d.prebooked === true)).toBe(true);
    expect(dates.filter((d: any) => d.outcome === 'failed').every((d: any) => d.reason === 'no_available_balance')).toBe(true);
    expect(mine.created + mine.updated + mine.skipped + mine.failed).toBe(dates.length);
    const { rows: confirmed } = await db.query<any>(
      'SELECT status FROM calendar_event_bookings WHERE calendar_event_id = ? AND member_id = ?', [prebookedEventId, memberId]);
    expect(confirmed.map((r: any) => r.status)).toEqual(['booked']);

    // The run: occurrences, not Members; notifications are counted apart.
    const b = res.body;
    expect(b.processed).toBe(b.created + b.updated + b.skipped + b.failed);
    expect(b.updated).toBeGreaterThanOrEqual(1);
    expect(b.members_processed).toBe(b.members.length);
    expect(b.notified).toBeGreaterThanOrEqual(1);

    expect(await lastLogRow()).toMatchObject({
      status: 'completed', http_status: 200, skipped_reason: null,
      processed: b.processed, created: b.created, updated: b.updated, skipped: b.skipped, failed: b.failed, notified: b.notified,
    });

    const run = await latestJobRun();
    expect(run).toMatchObject({ status: 'completed', http_status: 200, result: 'warning' });
    expect(run.metrics).toEqual({
      processed: b.processed, created: b.created, updated: b.updated, skipped: b.skipped, failed: b.failed, deleted: 0,
    });
  });

  it('records a refused call as a skipped run with the status it answered', async () => {
    // Today's run already completed: 200, nothing done.
    await db.query(
      `INSERT INTO recurring_booking_run_log (run_date, status, started_at, finished_at, updated, http_status)
       VALUES (UTC_DATE(), 'completed', UTC_TIMESTAMP(), UTC_TIMESTAMP(), 0, 200)`);
    const done = await runJob();
    expect(done.status).toBe(200);
    expect(done.body).toMatchObject({ skipped_reason: 'already_completed_today', processed: 0, updated: 0 });
    expect(await lastLogRow()).toMatchObject({ status: 'skipped', http_status: 200, skipped_reason: 'already_completed_today' });
    await db.query('DELETE FROM recurring_booking_run_log');

    // Another run in progress: 429.
    await db.query(
      "INSERT INTO recurring_booking_run_log (run_date, status, started_at) VALUES (UTC_DATE(), 'in_progress', UTC_TIMESTAMP())");
    expect((await runJob()).status).toBe(429);
    expect(await lastLogRow()).toMatchObject({ status: 'skipped', http_status: 429, skipped_reason: 'in_progress' });
    await db.query('DELETE FROM recurring_booking_run_log');

    // Feature off: 403, and the skipped row neither blocks nor counts as today's run.
    await setFeature(false);
    expect((await runJob()).status).toBe(403);
    expect(await lastLogRow()).toMatchObject({ status: 'skipped', http_status: 403, skipped_reason: 'feature_disabled' });
    const run = await latestJobRun();
    expect(run).toMatchObject({ status: 'skipped', http_status: 403 });
    await setFeature(true);
    const after = await runJob();
    expect(after.status).toBe(200);
    expect(after.body).not.toHaveProperty('skipped_reason');
  });

  it('records a run that failed with 500', async () => {
    const original = db.query.bind(db);
    const spy = vi.spyOn(db, 'query').mockImplementation(((sql: string, params?: unknown[]) => {
      if (typeof sql === 'string' && sql.includes('FROM member_recurring_slots mrs')) {
        return Promise.reject(new Error('boom'));
      }
      return original(sql, params as any);
    }) as typeof db.query);

    const res = await runJob();
    spy.mockRestore();
    expect(res.status).toBe(500);
    expect(await lastLogRow()).toMatchObject({ status: 'failed', http_status: 500 });
    expect(await latestJobRun()).toMatchObject({ status: 'failed', http_status: 500, result: 'error' });
  });
});
