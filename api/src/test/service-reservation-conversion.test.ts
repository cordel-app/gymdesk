// #4529 — the Professional Service reservation conversion job
// (`POST /service-reservation-conversion/run`, api/src/api/service-reservation-conversion-job.ts):
// a booking's reservation becomes the consumption once its session has started (#2604), from
// a job of its own rather than the booking reminder run. A member with no balance is left
// exactly as they were; one reservation failing costs no other; the standard metrics count
// reservations.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, request } from './helpers';
import { JOB_RUN_JOBS, JOB_RUN_SOURCES } from '../domain/jobRuns';
import { SYSTEM_JOBS } from '../domain/systemJobs';

// Failure injection only: the spend writer is real for every booking except the ones a test
// names here, which throw as a database fault would. There is no real input that makes the
// writer fail mid-transaction, and per-reservation isolation is the behaviour under test.
const failFor = new Set<number>();
vi.mock('../api/service-consumption', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/service-consumption')>();
  return {
    ...actual,
    spendSessionForBooking: vi.fn(async (...args: Parameters<typeof actual.spendSessionForBooking>) => {
      if (failFor.has(Number(args[2]))) throw new Error('injected spend failure');
      return actual.spendSessionForBooking(...args);
    }),
  };
});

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

const SECRET = 'test-service-reservation-conversion-secret';
const run = () => request.post('/service-reservation-conversion/run').set('X-Internal-Secret', SECRET);
const auth = (r: any) => r.set('Authorization', TEST_AUTH_HEADER);
const platformRun = (body: object) =>
  auth(request.post('/platform/job-runs/jobs/service_reservation_conversion/run')).send(body);
const report = (runId: string) => auth(request.get(`/platform/job-runs/runs/${encodeURIComponent(runId)}/report`));

const savedSecret = process.env.INTERNAL_JOBS_SECRET;

afterAll(async () => {
  if (savedSecret === undefined) delete process.env.INTERNAL_JOBS_SECRET;
  else process.env.INTERNAL_JOBS_SECRET = savedSecret;
  await db.query("DELETE FROM job_run_log WHERE job = 'service_reservation_conversion'");
  await cleanupTestGyms();
  await db.end();
});

interface Gym { gymId: string; centerId: number; activityTypeId: number; serviceId: number; bareActivityTypeId: number }

/** A gym with one activity that requires a Professional Service and one that requires none. */
async function setupGym(name: string): Promise<Gym> {
  const gymId = await createTestGym(name);
  const { insertId: centerId } = await db.query('INSERT INTO centers (gym_id, name) VALUES (?, ?)', [gymId, `C-${Date.now()}`]);
  const { insertId: activityTypeId } = await db.query(
    "INSERT INTO activity_types (gym_id, name, max_capacity, status, public_event) VALUES (?, 'PT', 5, 'active', 0)", [gymId]);
  const { insertId: bareActivityTypeId } = await db.query(
    "INSERT INTO activity_types (gym_id, name, max_capacity, status, public_event) VALUES (?, 'Open', 5, 'active', 0)", [gymId]);
  const { insertId: serviceId } = await db.query(
    'INSERT INTO professional_services (gym_id, name, is_system, system_key) VALUES (?, ?, 0, NULL)', [gymId, `S-${Date.now()}`]);
  await db.query("INSERT INTO gym_professional_services (gym_id, professional_service_id, status) VALUES (?, ?, 'active')", [gymId, serviceId]);
  await db.query('INSERT INTO activity_type_eligible_professional_services (gym_id, activity_type_id, professional_service_id) VALUES (?, ?, ?)',
    [gymId, activityTypeId, serviceId]);
  return { gymId, centerId, activityTypeId, serviceId, bareActivityTypeId };
}

const uniq = () => `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

/**
 * A member holding `sessions` units of a class package, booked on a session starting
 * `startsMinutes` from now, with the booking's reservation held against that package.
 */
async function scenario(g: Gym, opts: { startsMinutes: number; sessions?: number; eventStatus?: string; bare?: boolean }) {
  const sessions = opts.sessions ?? 5;
  const { insertId: memberId } = await db.query(
    "INSERT INTO members (gym_id, name, email) VALUES (?, 'Conv Member', ?)", [g.gymId, `conv-${uniq()}@test.com`]);
  const { insertId: cpId } = await db.query(
    "INSERT INTO class_packages (gym_id, name, number_of_sessions, price, validity_days, status) VALUES (?, ?, 5, 50, 180, 'active')",
    [g.gymId, `P-${uniq()}`]);
  const { insertId: productId } = await db.query(
    `INSERT INTO products (gym_id, name, type, units, amount, currency, billing_frequency, status, availability, is_system, class_package_id)
     VALUES (?, ?, 'sessions', 5, 50.00, 'EUR', NULL, 'active', 'available', 0, ?)`, [g.gymId, `Pr-${uniq()}`, cpId]);
  await db.query('INSERT INTO product_professional_services (gym_id, product_id, professional_service_id) VALUES (?, ?, ?)', [g.gymId, productId, g.serviceId]);
  const { insertId: ucpId } = await db.query(
    `INSERT INTO user_class_packages (gym_id, member_id, class_package_id, purchased_at, expires_at, sessions_remaining, status)
     VALUES (?, ?, ?, UTC_TIMESTAMP(), DATE_ADD(UTC_DATE(), INTERVAL 180 DAY), ?, ?)`,
    [g.gymId, memberId, cpId, sessions, sessions > 0 ? 'active' : 'consumed']);
  const { insertId: eventId } = await db.query(
    `INSERT INTO calendar_events (gym_id, center_id, title, activity_type_id, starts_at, ends_at, status)
     VALUES (?, ?, 'PT session', ?, DATE_ADD(UTC_TIMESTAMP(), INTERVAL ? MINUTE), DATE_ADD(UTC_TIMESTAMP(), INTERVAL ? MINUTE), ?)`,
    [g.gymId, g.centerId, opts.bare ? g.bareActivityTypeId : g.activityTypeId, opts.startsMinutes, opts.startsMinutes + 60, opts.eventStatus ?? 'scheduled']);
  const { insertId: bookingId } = await db.query(
    "INSERT INTO calendar_event_bookings (gym_id, calendar_event_id, member_id, status, booked_at) VALUES (?, ?, ?, 'booked', UTC_TIMESTAMP())",
    [g.gymId, eventId, memberId]);
  const { insertId: reservationId } = await db.query(
    `INSERT INTO professional_service_reservations
       (gym_id, member_id, calendar_event_booking_id, calendar_event_id, professional_service_id, source_kind, source_reference_id)
     VALUES (?, ?, ?, ?, ?, 'class_package', ?)`, [g.gymId, memberId, bookingId, eventId, g.serviceId, ucpId]);
  return { bookingId: Number(bookingId), ucpId: Number(ucpId), eventId: Number(eventId), memberId: Number(memberId), reservationId: Number(reservationId) };
}

const reservationRow = async (bookingId: number) =>
  (await db.query('SELECT status, released_at, consumed_at FROM professional_service_reservations WHERE calendar_event_booking_id = ?', [bookingId])).rows[0];
const spends = async (bookingId: number) =>
  (await db.query('SELECT reason FROM professional_service_consumptions WHERE calendar_event_booking_id = ?', [bookingId])).rows;
const remaining = async (id: number) =>
  Number((await db.query('SELECT sessions_remaining FROM user_class_packages WHERE id = ?', [id])).rows[0].sessions_remaining);

beforeAll(() => {
  process.env.INTERNAL_JOBS_SECRET = SECRET;
});

describe('POST /service-reservation-conversion/run — auth and registration', () => {
  it('answers 401 without the internal secret, and with a wrong one', async () => {
    expect((await request.post('/service-reservation-conversion/run')).status).toBe(401);
    expect((await request.post('/service-reservation-conversion/run').set('X-Internal-Secret', 'nope')).status).toBe(401);
  });

  it('is a registered system job, every 15 minutes, with Debug / Sandbox', () => {
    expect(JOB_RUN_JOBS).toContain('service_reservation_conversion');
    expect(JOB_RUN_SOURCES.service_reservation_conversion).toBe('job_run_log');
    const job = SYSTEM_JOBS.find((j) => j.job === 'service_reservation_conversion');
    expect(job?.path).toBe('/service-reservation-conversion/run');
    expect(job?.schedule).toEqual(['*/15 * * * *']);
    expect(job?.diagnostics).not.toBeNull();
  });
});

describe('event-start conversion (#2604, #4529)', () => {
  let g: Gym;
  beforeAll(async () => { g = await setupGym('Conversion Gym'); });

  it('spends once when the session has started, and a second pass changes nothing', async () => {
    const { bookingId, ucpId } = await scenario(g, { startsMinutes: -10 });
    const res = await run();
    expect(res.status).toBe(200);
    expect(res.body.consumed).toBeGreaterThanOrEqual(1);
    expect((await reservationRow(bookingId)).status).toBe('consumed');
    expect((await spends(bookingId)).map((r: any) => r.reason)).toEqual(['event_start']);
    expect(await remaining(ucpId)).toBe(4);
    await run();
    expect(await remaining(ucpId)).toBe(4);
    expect(await spends(bookingId)).toHaveLength(1);
  });

  it('spends nothing for a session that has not started', async () => {
    const { bookingId, ucpId } = await scenario(g, { startsMinutes: 180 });
    await run();
    expect((await reservationRow(bookingId)).status).toBe('reserved');
    expect(await spends(bookingId)).toHaveLength(0);
    expect(await remaining(ucpId)).toBe(5);
  });

  it('spends nothing for a cancelled session', async () => {
    const { bookingId, ucpId } = await scenario(g, { startsMinutes: -10, eventStatus: 'cancelled' });
    await run();
    expect(await spends(bookingId)).toHaveLength(0);
    expect(await remaining(ucpId)).toBe(5);
  });

  it('leaves a reservation exactly as it is when the member has no balance, and converts it once a balance exists', async () => {
    const { bookingId, ucpId } = await scenario(g, { startsMinutes: -10, sessions: 0 });
    const before = await reservationRow(bookingId);
    await run();
    await run();
    expect(await reservationRow(bookingId)).toEqual(before);
    expect(before.status).toBe('reserved');
    expect(await spends(bookingId)).toHaveLength(0);
    expect(await remaining(ucpId)).toBe(0);

    // The member's balance is topped up: the next pass converts the reservation it left.
    await db.query("UPDATE user_class_packages SET sessions_remaining = 2, status = 'active' WHERE id = ?", [ucpId]);
    await run();
    expect((await reservationRow(bookingId)).status).toBe('consumed');
    expect(await remaining(ucpId)).toBe(1);
  });

  it('releases the reservation of a session that no longer requires any Professional Service', async () => {
    const { bookingId, ucpId } = await scenario(g, { startsMinutes: -10, bare: true });
    await run();
    expect((await reservationRow(bookingId)).status).toBe('released');
    expect(await spends(bookingId)).toHaveLength(0);
    expect(await remaining(ucpId)).toBe(5);
  });

  it('isolates a failing reservation: the others are converted and the failure is reported', async () => {
    const bad = await scenario(g, { startsMinutes: -20 });
    const good = await scenario(g, { startsMinutes: -10 });
    failFor.add(bad.bookingId);
    try {
      const res = await run();
      expect(res.status).toBe(200);
      expect(res.body.failures).toEqual(expect.arrayContaining([
        expect.objectContaining({ gym_id: g.gymId, reservation_id: bad.reservationId, error: 'injected spend failure' }),
      ]));
      expect(res.body.failed).toBeGreaterThanOrEqual(1);
      expect((await reservationRow(bad.bookingId)).status).toBe('reserved');
      expect(await spends(bad.bookingId)).toHaveLength(0);
      expect((await reservationRow(good.bookingId)).status).toBe('consumed');
    } finally {
      failFor.delete(bad.bookingId);
    }
    // The failed one rolled back and stays a candidate: the next pass converts it.
    await run();
    expect((await reservationRow(bad.bookingId)).status).toBe('consumed');
  });

  it('records the run in job_run_log with metrics that reconcile', async () => {
    await scenario(g, { startsMinutes: -10 });
    const res = await run();
    const m = res.body.metrics;
    expect(m.processed).toBe(m.created + m.updated + m.skipped + m.failed + m.deleted);
    expect(m.processed).toBe(res.body.processed);
    expect(m.updated).toBe(res.body.consumed + res.body.released);
    expect(m.skipped).toBe(res.body.no_balance + res.body.already_settled);
    expect(m.created).toBe(0);
    expect(m.deleted).toBe(0);
    const { rows } = await db.query<{ status: string; details: any }>(
      "SELECT status, details FROM job_run_log WHERE job = 'service_reservation_conversion' AND run_mode IS NULL ORDER BY id DESC LIMIT 1");
    const details = typeof rows[0].details === 'string' ? JSON.parse(rows[0].details) : rows[0].details;
    expect(rows[0].status).toBe('completed');
    expect(details.metrics).toEqual(m);
  });

  it('the booking reminder run no longer converts reservations', async () => {
    const { bookingId, ucpId } = await scenario(g, { startsMinutes: -10 });
    const res = await request.post('/booking-reminders/run').set('X-Internal-Secret', SECRET);
    expect(res.status).toBe(200);
    expect(res.body).not.toHaveProperty('reservations_consumed');
    expect(res.body).not.toHaveProperty('reservations_released');
    expect((await reservationRow(bookingId)).status).toBe('reserved');
    expect(await remaining(ucpId)).toBe(5);
  });
});

describe('Debug and Sandbox from Cordel → Jobs', () => {
  let a: Gym;
  let b: Gym;
  beforeAll(async () => {
    a = await setupGym('Conv Diag Gym A');
    b = await setupGym('Conv Diag Gym B');
  });

  it('Sandbox reports each outcome within the gym scope and writes nothing', async () => {
    const convert = await scenario(a, { startsMinutes: -15 });
    const noBalance = await scenario(a, { startsMinutes: -10, sessions: 0 });
    const other = await scenario(b, { startsMinutes: -10 });

    const res = await platformRun({ mode: 'sandbox', gym_id: a.gymId });
    expect(res.status).toBe(200);
    const latest = res.body.latest_run;
    expect(latest).toMatchObject({ mode: 'sandbox', gym_scope: { id: a.gymId }, report_available: true });
    expect(latest.metrics).toEqual({ processed: 2, created: 0, updated: 1, skipped: 1, failed: 0, deleted: 0 });

    expect((await reservationRow(convert.bookingId)).status).toBe('reserved');
    expect(await remaining(convert.ucpId)).toBe(5);
    expect(await spends(convert.bookingId)).toHaveLength(0);
    expect((await reservationRow(other.bookingId)).status).toBe('reserved');

    const rep = await report(latest.id);
    expect(rep.status).toBe(200);
    const byEvent = Object.fromEntries(rep.body.rows.map((r: any) => [r.entity_id, r]));
    expect(rep.body.rows).toHaveLength(2);
    expect(byEvent[String(convert.eventId)]).toMatchObject({
      gym_id: a.gymId, gym_name: 'Conv Diag Gym A', member_id: String(convert.memberId), process_status: 'processed',
      related_entity_id: String(a.serviceId),
    });
    expect(byEvent[String(convert.eventId)].internal_message).toMatch(/^Would convert/);
    expect(byEvent[String(noBalance.eventId)]).toMatchObject({ process_status: 'skipped' });
    expect(byEvent[String(noBalance.eventId)].internal_message).toMatch(/^No balance to consume/);
  });

  it('Debug converts within the gym scope only, and a second run converts nothing', async () => {
    const res = await platformRun({ mode: 'debug', gym_id: a.gymId });
    expect(res.status).toBe(200);
    expect(res.body.latest_run.metrics).toEqual({ processed: 2, created: 0, updated: 1, skipped: 1, failed: 0, deleted: 0 });

    const { rows: aRows } = await db.query<{ status: string }>(
      'SELECT status FROM professional_service_reservations WHERE gym_id = ? ORDER BY id', [a.gymId]);
    expect(aRows.map((r) => r.status)).toEqual(['consumed', 'reserved']);
    const { rows: bRows } = await db.query<{ status: string }>(
      'SELECT status FROM professional_service_reservations WHERE gym_id = ?', [b.gymId]);
    expect(bRows.map((r) => r.status)).toEqual(['reserved']);

    const again = await platformRun({ mode: 'debug', gym_id: a.gymId });
    expect(again.body.latest_run.metrics).toEqual({ processed: 1, created: 0, updated: 0, skipped: 1, failed: 0, deleted: 0 });
  });
});
