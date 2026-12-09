/**
 * #3895 stage 2 — the rolling 7-day booking horizon of a recurring slot:
 *
 *   7. Saving (Book) reserves a unit only for the occurrences inside the next seven
 *      gym-local days; every later matching occurrence is Pre-booked even while the
 *      member's balance would cover it.
 *   8. The nightly run keeps that horizon: a Pre-booked occurrence is confirmed only
 *      once its date enters it.
 *
 * Since #4137 the manual Book Pre-books past the horizon whatever the source of the
 * member's balance (a one-off package included); such a pre-booking is released only
 * once it enters the horizon with no unit for it (`prebooking-one-off-source.test.ts`).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DateTime } from 'luxon';
import { db } from '../infra/db';
import {
  TEST_AUTH_HEADER, cleanupTestGyms, createTestDraftAssignment, createTestGym, createTestMembership, request,
} from './helpers';

const SECRET = 'test-recurring-horizon-secret';
const SQL = 'yyyy-MM-dd HH:mm:ss';
let seq = 0;
const uniq = () => `${Date.now()}-${(seq += 1)}-${Math.random().toString(36).slice(2, 6)}`;

let gymId: string;
let otherGymId: string;
let serviceId: number;
let productId: number;
let activityId: number;
/** The weekday three days from today: one occurrence inside the horizon, the rest past it. */
const weekday = DateTime.utc().plus({ days: 3 }).weekday;

const auth = (r: any, gym = gymId) => r.set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym);
const must = (res: any, what: string) => {
  if (res.status >= 300) throw new Error(`${what}: ${res.status} ${JSON.stringify(res.body)}`);
  return res;
};

async function member(): Promise<number> {
  const { insertId } = await db.query('INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)',
    [gymId, 'Horizon Member', `hz-${uniq()}@test.com`]);
  return Number(insertId);
}

/** A running plan including `sessions` sessions of the service — a renewing source. */
async function withPlan(memberId: number, sessions: number): Promise<void> {
  const { insertId: planId } = await db.query(
    `INSERT INTO membership_plans (gym_id, name, lifecycle_status, enrollment_status, member_limit)
     VALUES (?, ?, 'active', 'public', 1)`, [gymId, `HZ Plan ${uniq()}`]);
  await db.query(`INSERT INTO membership_plan_prices (gym_id, membership_plan_id, price, valid_from, status)
                  VALUES (?, ?, 10, '2020-01-01', 'active')`, [gymId, planId]);
  await db.query(`INSERT INTO billing_policies (gym_id, membership_plan_id, recurring_billing_interval, recurring_billing_unit)
                  VALUES (?, ?, 1, 'month')`, [gymId, planId]);
  await db.query('INSERT INTO membership_plan_session (gym_id, membership_plan_id, product_id, quantity) VALUES (?, ?, ?, ?)',
    [gymId, planId, productId, sessions]);
  const um = await createTestDraftAssignment(gymId, memberId, Number(planId));
  must(await auth(request.post(`/user-memberships/${um}/activate`)).send({ on_conflict: 'add' }), 'activate');
}

/** A one-off Sessions package of the service — not a renewing source. */
async function withPackage(memberId: number, sessions: number): Promise<void> {
  const name = `HZ Package ${uniq()}`;
  const { insertId: pkg } = await db.query(
    `INSERT INTO class_packages (gym_id, name, number_of_sessions, price, validity_days, status)
     VALUES (?, ?, ?, 100.00, 365, 'active')`, [gymId, name, sessions]);
  const { insertId: product } = await db.query(
    `INSERT INTO products (gym_id, name, type, units, amount, currency, billing_frequency, status, availability, is_system, class_package_id)
     VALUES (?, ?, 'sessions', ?, 100.00, 'EUR', NULL, 'active', 'available', 0, ?)`, [gymId, name, sessions, pkg]);
  await db.query('INSERT INTO product_professional_services (gym_id, product_id, professional_service_id) VALUES (?, ?, ?)',
    [gymId, product, serviceId]);
  await db.query(
    `INSERT INTO user_class_packages (gym_id, member_id, class_package_id, expires_at, sessions_remaining, status)
     VALUES (?, ?, ?, ?, ?, 'active')`,
    [gymId, memberId, pkg, DateTime.utc().plus({ days: 120 }).toFormat('yyyy-MM-dd'), sessions]);
}

async function bookSlot(memberId: number) {
  const grid = must(await auth(request.get(`/members/${memberId}/personal-training-slots`)), 'grid').body;
  const slot = grid.days.flatMap((d: any) => d.slots)[0];
  expect(slot).toBeDefined();
  return must(await auth(request.post(`/members/${memberId}/personal-training-slots/book`)).send({
    slots: [{
      weekday: slot.weekday, start_time: slot.start_time, end_time: slot.end_time,
      activity_type_id: slot.activity_type_id, professional_service_id: slot.professional_service_id,
      center_id: slot.center_id ?? null,
    }],
  }), 'book').body;
}

interface BookingState { id: number; days_ahead: number; prebooked: boolean; reserved: number }
async function bookingsOf(memberId: number): Promise<BookingState[]> {
  const { rows } = await db.query<any>(
    `SELECT ceb.id, DATEDIFF(DATE(ce.starts_at), UTC_DATE()) AS days_ahead, ceb.status = 'pre_booked' AS prebooked,
            (SELECT COUNT(*) FROM professional_service_reservations r
              WHERE r.calendar_event_booking_id = ceb.id AND r.status = 'reserved') AS reserved
       FROM calendar_event_bookings ceb
       JOIN calendar_events ce ON ce.id = ceb.calendar_event_id
      WHERE ceb.gym_id = ? AND ceb.member_id = ? AND ceb.status IN ('booked','pre_booked')
      ORDER BY ce.starts_at`, [gymId, memberId]);
  return rows.map((r: any) => ({
    id: Number(r.id), days_ahead: Number(r.days_ahead), prebooked: Boolean(Number(r.prebooked)), reserved: Number(r.reserved),
  }));
}

beforeAll(async () => {
  process.env.INTERNAL_JOBS_SECRET = SECRET;
  gymId = await createTestGym('Booking Horizon Gym');
  otherGymId = await createTestGym('Booking Horizon Other Gym');
  await db.query('UPDATE gyms SET timezone = ? WHERE id IN (?, ?)', ['UTC', gymId, otherGymId]);
  await createTestMembership(gymId, 'admin');
  await createTestMembership(otherGymId, 'admin');
  ({ insertId: serviceId } = await db.query(
    'INSERT INTO professional_services (gym_id, name, is_system, system_key) VALUES (?, ?, 0, NULL)', [gymId, `HZ-PT-${uniq()}`]));
  await db.query("INSERT INTO gym_professional_services (gym_id, professional_service_id, status) VALUES (?, ?, 'active')", [gymId, serviceId]);
  ({ insertId: productId } = await db.query(
    `INSERT INTO products (gym_id, name, type, units, amount, currency, billing_frequency, status, availability, is_system)
     VALUES (?, ?, 'sessions', 1, 20.00, 'EUR', 'once', 'active', 'available', 0)`, [gymId, `HZ Session ${uniq()}`]));
  await db.query('INSERT INTO product_professional_services (gym_id, product_id, professional_service_id) VALUES (?, ?, ?)',
    [gymId, productId, serviceId]);
  ({ insertId: activityId } = await db.query(
    "INSERT INTO activity_types (gym_id, name, max_capacity, status, public_event) VALUES (?, ?, 5, 'active', 0)", [gymId, `HZ-${uniq()}`]));
  await db.query('INSERT INTO activity_type_eligible_professional_services (gym_id, activity_type_id, professional_service_id) VALUES (?, ?, ?)',
    [gymId, activityId, serviceId]);

  // Weekly at 09:00 UTC on `weekday`, across the two-month window.
  const now = DateTime.utc();
  let cursor = now.plus({ days: 1 }).startOf('day');
  cursor = cursor.plus({ days: (weekday - cursor.weekday + 7) % 7 });
  while (cursor < now.plus({ months: 2 })) {
    const start = cursor.set({ hour: 9 });
    await db.query(
      `INSERT INTO calendar_events (gym_id, title, activity_type_id, starts_at, ends_at, status, capacity)
       VALUES (?, 'HZ', ?, ?, ?, 'scheduled', 5)`,
      [gymId, activityId, start.toFormat(SQL), start.plus({ hours: 1 }).toFormat(SQL)]);
    cursor = cursor.plus({ weeks: 1 });
  }
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

describe('Book: reserve inside the 7-day horizon, Pre-book past it', () => {
  it('reserves only the occurrence inside the horizon, though the plan covers them all', async () => {
    const m = await member();
    await withPlan(m, 20);
    const run = await bookSlot(m);
    const rows = await bookingsOf(m);

    expect(rows.length).toBeGreaterThanOrEqual(5);
    expect(run.created).toBe(rows.length);
    expect(run.prebooked).toBe(rows.length - 1);
    const [first, ...later] = rows;
    expect(first.days_ahead).toBeLessThan(7);
    expect(first).toMatchObject({ prebooked: false, reserved: 1 });
    for (const r of later) {
      expect(r.days_ahead).toBeGreaterThanOrEqual(7);
      expect(r).toMatchObject({ prebooked: true, reserved: 0 });
    }

    // Only the one unit is taken from the balance.
    const wallet = must(await auth(request.get(`/members/${m}/professional-services/wallet`)), 'wallet').body
      .find((w: any) => w.professional_service_id === serviceId);
    expect(Number(wallet.booked_items)).toBe(1);
    expect(Number(wallet.total_items)).toBe(20);
  });

  it('#4137: Pre-books past the horizon for a member whose only source is a one-off package', async () => {
    const m = await member();
    await withPackage(m, 20);
    const run = await bookSlot(m);
    const rows = await bookingsOf(m);
    expect(rows.length).toBeGreaterThanOrEqual(5);
    expect(run.prebooked).toBe(rows.length - 1);
    const [first, ...later] = rows;
    expect(first).toMatchObject({ prebooked: false, reserved: 1 });
    expect(later.every((r) => r.prebooked && r.reserved === 0)).toBe(true);
  });

  it("another gym cannot book the member's slots", async () => {
    const m = await member();
    const res = await auth(request.post(`/members/${m}/personal-training-slots/book`), otherGymId).send({});
    expect(res.status).toBe(404);
  });
});

describe('nightly run: a Pre-booked occurrence is confirmed only once it enters the horizon', () => {
  it('confirms the date that moved inside the horizon and keeps the later ones Pre-booked', async () => {
    const m = await member();
    await withPlan(m, 20);
    await bookSlot(m);
    const before = await bookingsOf(m);
    const second = before[1];
    expect(second).toMatchObject({ prebooked: true, reserved: 0 });

    // A run while every Pre-booked date is still past the horizon confirms nothing.
    must(await request.post('/recurring-bookings/run').set('x-internal-secret', SECRET).send({ member_id: m }), 'run 1');
    expect((await bookingsOf(m)).filter((r) => !r.prebooked)).toHaveLength(1);

    // Time passes: the second occurrence now starts in two days.
    const { rows: ev } = await db.query<any>('SELECT calendar_event_id FROM calendar_event_bookings WHERE id = ?', [second.id]);
    const start = DateTime.utc().plus({ days: 2 }).set({ hour: 9, minute: 0, second: 0, millisecond: 0 });
    await db.query('UPDATE calendar_events SET starts_at = ?, ends_at = ? WHERE id = ?',
      [start.toFormat(SQL), start.plus({ hours: 1 }).toFormat(SQL), ev[0].calendar_event_id]);

    must(await request.post('/recurring-bookings/run').set('x-internal-secret', SECRET).send({ member_id: m }), 'run 2');
    const after = await bookingsOf(m);
    const moved = after.find((r) => r.id === second.id)!;
    expect(moved).toMatchObject({ prebooked: false, reserved: 1 });
    for (const r of after.filter((x) => x.days_ahead >= 7)) {
      expect(r).toMatchObject({ prebooked: true, reserved: 0 });
    }
  });
});
