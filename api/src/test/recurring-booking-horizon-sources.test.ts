/**
 * #4568 — the 7-day rolling booking window of Recurring Bookings, on the scheduled run:
 *
 *   1. A recurring occurrence more than 7 days ahead is never stored `booked`.
 *   2. It is `pre_booked` even while the member holds balance from a one-off or
 *      non-renewing source (a package, a staff correction) — as from a plan.
 *   3. No unit is reserved for it.
 *   4. Once it enters the horizon, it becomes `booked` only with a unit reserved.
 *   5. Inside the horizon with no unit available, it stays `pre_booked` and reserves nothing.
 *   7. The boundary: the sixth gym-local day ahead books, the seventh pre-books; a
 *      zero balance books nothing.
 *
 * The manual staff paths share `bookSelectedSlots()` (`recurring-slot-booking-horizon.test.ts`,
 * `prebooking-one-off-source.test.ts`); the Debug / Sandbox wording is in
 * `recurring-bookings-diagnostics.test.ts`.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DateTime } from 'luxon';
import { db } from '../infra/db';
import {
  TEST_AUTH_HEADER, cleanupTestGyms, createTestDraftAssignment, createTestGym, createTestMembership, request,
} from './helpers';

const SECRET = 'test-recurring-horizon-sources-secret';
const SQL = 'yyyy-MM-dd HH:mm:ss';
let seq = 0;
const uniq = () => `${Date.now()}-${(seq += 1)}-${Math.random().toString(36).slice(2, 6)}`;

let gymId: string;

const auth = (r: any) => r.set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);
const must = (res: any, what: string) => {
  if (res.status >= 300) throw new Error(`${what}: ${res.status} ${JSON.stringify(res.body)}`);
  return res;
};
const nightly = (memberId: number) =>
  request.post('/recurring-bookings/run').set('x-internal-secret', SECRET).send({ member_id: memberId });

interface Fixture { serviceId: number; activityId: number; productId: number }

/**
 * A service and Activity of their own, with a 09:00 UTC session on each of `offsets` days from
 * today, so each test owns its dates.
 */
async function fixture(offsets: number[]): Promise<Fixture> {
  const { insertId: serviceId } = await db.query(
    'INSERT INTO professional_services (gym_id, name, is_system, system_key) VALUES (?, ?, 0, NULL)', [gymId, `HS-PT-${uniq()}`]);
  await db.query("INSERT INTO gym_professional_services (gym_id, professional_service_id, status) VALUES (?, ?, 'active')", [gymId, serviceId]);
  const { insertId: productId } = await db.query(
    `INSERT INTO products (gym_id, name, type, units, amount, currency, billing_frequency, status, availability, is_system)
     VALUES (?, ?, 'sessions', 1, 20.00, 'EUR', 'once', 'active', 'available', 0)`, [gymId, `HS Session ${uniq()}`]);
  await db.query('INSERT INTO product_professional_services (gym_id, product_id, professional_service_id) VALUES (?, ?, ?)',
    [gymId, productId, serviceId]);
  const { insertId: activityId } = await db.query(
    "INSERT INTO activity_types (gym_id, name, max_capacity, status, public_event) VALUES (?, ?, 5, 'active', 0)", [gymId, `HS-${uniq()}`]);
  await db.query('INSERT INTO activity_type_eligible_professional_services (gym_id, activity_type_id, professional_service_id) VALUES (?, ?, ?)',
    [gymId, activityId, serviceId]);
  for (const days of offsets) {
    const start = DateTime.utc().plus({ days }).set({ hour: 9, minute: 0, second: 0, millisecond: 0 });
    await db.query(
      `INSERT INTO calendar_events (gym_id, title, activity_type_id, starts_at, ends_at, status, capacity)
       VALUES (?, 'HS', ?, ?, ?, 'scheduled', 5)`,
      [gymId, activityId, start.toFormat(SQL), start.plus({ hours: 1 }).toFormat(SQL)]);
  }
  return { serviceId: Number(serviceId), activityId: Number(activityId), productId: Number(productId) };
}

async function member(): Promise<number> {
  const { insertId } = await db.query('INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)',
    [gymId, 'Horizon Sources Member', `hs-${uniq()}@test.com`]);
  return Number(insertId);
}

/** A one-off Sessions package of the service — not a renewing source. */
async function withPackage(f: Fixture, memberId: number, sessions: number): Promise<void> {
  const name = `HS Package ${uniq()}`;
  const { insertId: pkg } = await db.query(
    `INSERT INTO class_packages (gym_id, name, number_of_sessions, price, validity_days, status)
     VALUES (?, ?, ?, 100.00, 365, 'active')`, [gymId, name, Math.max(sessions, 1)]);
  const { insertId: product } = await db.query(
    `INSERT INTO products (gym_id, name, type, units, amount, currency, billing_frequency, status, availability, is_system, class_package_id)
     VALUES (?, ?, 'sessions', ?, 100.00, 'EUR', NULL, 'active', 'available', 0, ?)`, [gymId, name, Math.max(sessions, 1), pkg]);
  await db.query('INSERT INTO product_professional_services (gym_id, product_id, professional_service_id) VALUES (?, ?, ?)',
    [gymId, product, f.serviceId]);
  await db.query(
    `INSERT INTO user_class_packages (gym_id, member_id, class_package_id, expires_at, sessions_remaining, status)
     VALUES (?, ?, ?, ?, ?, 'active')`,
    [gymId, memberId, pkg, DateTime.utc().plus({ days: 120 }).toFormat('yyyy-MM-dd'), sessions]);
}

/** A running plan including `sessions` sessions of the service — a renewing source. */
async function withPlan(f: Fixture, memberId: number, sessions: number): Promise<void> {
  const { insertId: planId } = await db.query(
    `INSERT INTO membership_plans (gym_id, name, lifecycle_status, enrollment_status, member_limit)
     VALUES (?, ?, 'active', 'public', 1)`, [gymId, `HS Plan ${uniq()}`]);
  await db.query(`INSERT INTO membership_plan_prices (gym_id, membership_plan_id, price, valid_from, status)
                  VALUES (?, ?, 10, '2020-01-01', 'active')`, [gymId, planId]);
  await db.query(`INSERT INTO billing_policies (gym_id, membership_plan_id, recurring_billing_interval, recurring_billing_unit)
                  VALUES (?, ?, 1, 'month')`, [gymId, planId]);
  await db.query('INSERT INTO membership_plan_session (gym_id, membership_plan_id, product_id, quantity) VALUES (?, ?, ?, ?)',
    [gymId, planId, f.productId, sessions]);
  const um = await createTestDraftAssignment(gymId, memberId, Number(planId));
  must(await auth(request.post(`/user-memberships/${um}/activate`)).send({ on_conflict: 'add' }), 'activate');
}

/** A staff correction of the balance — a one-off source. */
async function withAdjustment(f: Fixture, memberId: number, newBalance: number): Promise<void> {
  must(await auth(request.post(`/members/${memberId}/professional-services/${f.serviceId}/adjust`))
    .send({ new_balance: newBalance, reason: 'test' }), 'adjust');
}

/** Store the member's weekly slots for every weekday that has a session, as the run reads them. */
async function storeSlots(f: Fixture, memberId: number, offsets: number[]): Promise<void> {
  for (const weekday of new Set(offsets.map((d) => DateTime.utc().plus({ days: d }).weekday))) {
    await db.query(
      `INSERT INTO member_recurring_slots
         (gym_id, member_id, iso_weekday, start_time, end_time, activity_type_id, professional_service_id, center_id)
       VALUES (?, ?, ?, '09:00:00', '10:00:00', ?, ?, NULL)`,
      [gymId, memberId, weekday, f.activityId, f.serviceId]);
  }
}

interface Row { id: number; event_id: number; days_ahead: number; status: string; reserved: number }
async function bookingsOf(memberId: number): Promise<Row[]> {
  const { rows } = await db.query<any>(
    `SELECT ceb.id, ceb.calendar_event_id, DATEDIFF(DATE(ce.starts_at), UTC_DATE()) AS days_ahead, ceb.status,
            (SELECT COUNT(*) FROM professional_service_reservations r
              WHERE r.calendar_event_booking_id = ceb.id AND r.status = 'reserved') AS reserved
       FROM calendar_event_bookings ceb
       JOIN calendar_events ce ON ce.id = ceb.calendar_event_id
      WHERE ceb.gym_id = ? AND ceb.member_id = ?
      ORDER BY ce.starts_at`, [gymId, memberId]);
  return rows.map((r: any) => ({
    id: Number(r.id), event_id: Number(r.calendar_event_id), days_ahead: Number(r.days_ahead),
    status: String(r.status), reserved: Number(r.reserved),
  }));
}

async function reservationsOf(memberId: number): Promise<number> {
  const { rows } = await db.query<{ n: number }>(
    "SELECT COUNT(*) AS n FROM professional_service_reservations WHERE gym_id = ? AND member_id = ? AND status = 'reserved'",
    [gymId, memberId]);
  return Number(rows[0].n);
}

async function moveEvent(eventId: number, days: number): Promise<void> {
  const start = DateTime.utc().plus({ days }).set({ hour: 9, minute: 0, second: 0, millisecond: 0 });
  await db.query('UPDATE calendar_events SET starts_at = ?, ends_at = ? WHERE id = ?',
    [start.toFormat(SQL), start.plus({ hours: 1 }).toFormat(SQL), eventId]);
}

/** Every place-holding row past the horizon is Pre-booked with no reservation. */
function expectNothingBookedPastHorizon(rows: Row[]) {
  for (const r of rows.filter((x) => x.days_ahead >= 7)) {
    expect(r).toMatchObject({ status: 'pre_booked', reserved: 0 });
  }
}

beforeAll(async () => {
  process.env.INTERNAL_JOBS_SECRET = SECRET;
  gymId = await createTestGym('Horizon Sources Gym');
  await db.query('UPDATE gyms SET timezone = ? WHERE id = ?', ['UTC', gymId]);
  await createTestMembership(gymId, 'admin');
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

describe('scheduled run: a date past the 7-day horizon is Pre-booked whatever the source of the balance', () => {
  const OFFSETS = [3, 10, 17, 24];

  it.each([
    ['a one-off package', (f: Fixture, m: number) => withPackage(f, m, 20)],
    ['a staff balance correction', (f: Fixture, m: number) => withAdjustment(f, m, 20)],
    ['a plan Session Benefit', (f: Fixture, m: number) => withPlan(f, m, 20)],
  ])('with %s: the date inside the horizon reserves a unit, the later ones reserve nothing', async (_label, give) => {
    const f = await fixture(OFFSETS);
    const m = await member();
    await give(f, m);
    await storeSlots(f, m, OFFSETS);

    must(await nightly(m), 'run');
    const rows = await bookingsOf(m);
    expect(rows.map((r) => r.days_ahead)).toEqual(OFFSETS);
    expect(rows[0]).toMatchObject({ status: 'booked', reserved: 1 });
    expectNothingBookedPastHorizon(rows);
    expect(rows.filter((r) => r.status === 'booked')).toHaveLength(1);
    expect(await reservationsOf(m)).toBe(1);

    // Idempotent: a second run creates nothing and changes no status.
    must(await nightly(m), 'run 2');
    expect(await bookingsOf(m)).toEqual(rows);
  });

  it('the boundary: the sixth day ahead books, the seventh is Pre-booked', async () => {
    const offsets = [6, 7, 13, 14];
    const f = await fixture(offsets);
    const m = await member();
    await withPackage(f, m, 20);
    await storeSlots(f, m, offsets);

    must(await nightly(m), 'run');
    const rows = await bookingsOf(m);
    expect(rows.map((r) => [r.days_ahead, r.status, r.reserved])).toEqual([
      [6, 'booked', 1], [7, 'pre_booked', 0], [13, 'pre_booked', 0], [14, 'pre_booked', 0],
    ]);
  });

  it('a zero balance books nothing and reserves nothing', async () => {
    const f = await fixture(OFFSETS);
    const m = await member();
    await withPackage(f, m, 0);
    await storeSlots(f, m, OFFSETS);

    must(await nightly(m), 'run');
    expect((await bookingsOf(m)).filter((r) => r.status === 'booked' || r.status === 'pre_booked')).toEqual([]);
    expect(await reservationsOf(m)).toBe(0);
  });
});

describe('scheduled run: a Pre-booked date that enters the horizon', () => {
  it('becomes booked once a unit is reserved for it', async () => {
    const offsets = [3, 10, 17];
    const f = await fixture(offsets);
    const m = await member();
    await withPackage(f, m, 20);
    await storeSlots(f, m, offsets);
    must(await nightly(m), 'run 1');
    const second = (await bookingsOf(m))[1];
    expect(second).toMatchObject({ status: 'pre_booked', reserved: 0 });

    // Time passes: the second date now starts in two days.
    await moveEvent(second.event_id, 2);
    must(await nightly(m), 'run 2');
    const after = await bookingsOf(m);
    expect(after.find((r) => r.id === second.id)).toMatchObject({ status: 'booked', reserved: 1 });
    expectNothingBookedPastHorizon(after);
    expect(await reservationsOf(m)).toBe(2);
  });

  it('stays Pre-booked, reserving nothing, while no unit is available', async () => {
    const offsets = [3, 10, 17];
    const f = await fixture(offsets);
    const m = await member();
    // One unit of a renewing source: the first date takes it; the credit is still due, so a
    // later Pre-booking is kept, not released, when it enters the horizon without one.
    await withPlan(f, m, 1);
    await storeSlots(f, m, offsets);
    must(await nightly(m), 'run 1');
    const before = await bookingsOf(m);
    expect(before.map((r) => [r.status, r.reserved])).toEqual([['booked', 1], ['pre_booked', 0], ['pre_booked', 0]]);

    await moveEvent(before[1].event_id, 2);
    must(await nightly(m), 'run 2');
    const after = await bookingsOf(m);
    expect(after.find((r) => r.id === before[1].id)).toMatchObject({ status: 'pre_booked', reserved: 0 });
    expectNothingBookedPastHorizon(after);
    expect(await reservationsOf(m)).toBe(1);
  });
});
