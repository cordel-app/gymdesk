/**
 * #4137 — the manual staff Book of recurring Professional Services slots needs a
 * positive balance on the slot's service, from any source, and Pre-books every date
 * past the 7-day horizon whatever that source is:
 *
 *   1. A one-off package: near-term dates Booked, later ones Pre-booked.
 *   3. A zero balance cannot start the action (409, nothing written).
 *   4. A Pre-booked date holds the place and debits nothing.
 *   5. The per-date result reports the Pre-bookings distinctly.
 *   6. A one-off pre-booking is not released while outside the horizon; once inside
 *      it with no unit available and no credit due, it is released.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DateTime } from 'luxon';
import { db } from '../infra/db';
import {
  TEST_AUTH_HEADER, cleanupTestGyms, createTestDraftAssignment, createTestGym, createTestMembership, request,
} from './helpers';
import { settlePrebookings } from '../api/prebookings';

const SQL = 'yyyy-MM-dd HH:mm:ss';
let seq = 0;
const uniq = () => `${Date.now()}-${(seq += 1)}-${Math.random().toString(36).slice(2, 6)}`;
/** The weekday three days from today: one occurrence inside the horizon, the rest past it. */
const weekday = DateTime.utc().plus({ days: 3 }).weekday;

let gymId: string;
let otherGymId: string;

const auth = (r: any, gym = gymId) => r.set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym);
const must = (res: any, what: string) => {
  if (res.status >= 300) throw new Error(`${what}: ${res.status} ${JSON.stringify(res.body)}`);
  return res;
};

/** A service of its own with a weekly series across the window, so each test moves only its own events. */
async function serviceWithSeries(): Promise<{ serviceId: number; activityId: number }> {
  const { insertId: serviceId } = await db.query(
    'INSERT INTO professional_services (gym_id, name, is_system, system_key) VALUES (?, ?, 0, NULL)', [gymId, `OO-PT-${uniq()}`]);
  await db.query("INSERT INTO gym_professional_services (gym_id, professional_service_id, status) VALUES (?, ?, 'active')", [gymId, serviceId]);
  const { insertId: activityId } = await db.query(
    "INSERT INTO activity_types (gym_id, name, max_capacity, status, public_event) VALUES (?, ?, 5, 'active', 0)", [gymId, `OO-${uniq()}`]);
  await db.query('INSERT INTO activity_type_eligible_professional_services (gym_id, activity_type_id, professional_service_id) VALUES (?, ?, ?)',
    [gymId, activityId, serviceId]);
  const now = DateTime.utc();
  let cursor = now.plus({ days: 1 }).startOf('day');
  cursor = cursor.plus({ days: (weekday - cursor.weekday + 7) % 7 });
  while (cursor < now.plus({ months: 2 })) {
    const start = cursor.set({ hour: 9 });
    await db.query(
      `INSERT INTO calendar_events (gym_id, title, activity_type_id, starts_at, ends_at, status, capacity)
       VALUES (?, 'OO', ?, ?, ?, 'scheduled', 5)`,
      [gymId, activityId, start.toFormat(SQL), start.plus({ hours: 1 }).toFormat(SQL)]);
    cursor = cursor.plus({ weeks: 1 });
  }
  return { serviceId: Number(serviceId), activityId: Number(activityId) };
}

async function member(): Promise<number> {
  const { insertId } = await db.query('INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)',
    [gymId, 'One-off Member', `oo-${uniq()}@test.com`]);
  return Number(insertId);
}

/** A one-off Sessions package of the service. */
async function withPackage(memberId: number, serviceId: number, sessions: number): Promise<void> {
  const name = `OO Package ${uniq()}`;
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

/** A running plan including `sessions` sessions of the service — a renewing source. */
async function withPlan(memberId: number, serviceId: number, sessions: number): Promise<void> {
  const { insertId: productId } = await db.query(
    `INSERT INTO products (gym_id, name, type, units, amount, currency, billing_frequency, status, availability, is_system)
     VALUES (?, ?, 'sessions', 1, 20.00, 'EUR', 'once', 'active', 'available', 0)`, [gymId, `OO Session ${uniq()}`]);
  await db.query('INSERT INTO product_professional_services (gym_id, product_id, professional_service_id) VALUES (?, ?, ?)',
    [gymId, productId, serviceId]);
  const { insertId: planId } = await db.query(
    `INSERT INTO membership_plans (gym_id, name, lifecycle_status, enrollment_status, member_limit)
     VALUES (?, ?, 'active', 'public', 1)`, [gymId, `OO Plan ${uniq()}`]);
  await db.query(`INSERT INTO membership_plan_prices (gym_id, membership_plan_id, price, valid_from, status)
                  VALUES (?, ?, 10, '2020-01-01', 'active')`, [gymId, planId]);
  await db.query(`INSERT INTO billing_policies (gym_id, membership_plan_id, recurring_billing_interval, recurring_billing_unit)
                  VALUES (?, ?, 1, 'month')`, [gymId, planId]);
  await db.query('INSERT INTO membership_plan_session (gym_id, membership_plan_id, product_id, quantity) VALUES (?, ?, ?, ?)',
    [gymId, planId, productId, sessions]);
  const um = await createTestDraftAssignment(gymId, memberId, Number(planId));
  must(await auth(request.post(`/user-memberships/${um}/activate`)).send({ on_conflict: 'add' }), 'activate');
}

async function slotOf(memberId: number, serviceId: number) {
  const grid = must(await auth(request.get(`/members/${memberId}/personal-training-slots`)), 'grid').body;
  const slot = grid.days.flatMap((d: any) => d.slots).find((s: any) => s.professional_service_id === serviceId);
  expect(slot).toBeDefined();
  return {
    weekday: slot.weekday, start_time: slot.start_time, end_time: slot.end_time,
    activity_type_id: slot.activity_type_id, professional_service_id: slot.professional_service_id,
    center_id: slot.center_id ?? null,
  };
}

interface BookingState { id: number; event_id: number; status: string; days_ahead: number; reserved: number; released: boolean }
async function bookingsOf(memberId: number): Promise<BookingState[]> {
  const { rows } = await db.query<any>(
    `SELECT ceb.id, ceb.calendar_event_id, ceb.status, DATEDIFF(DATE(ce.starts_at), UTC_DATE()) AS days_ahead,
            ceb.prebooking_released_at IS NOT NULL AS released,
            (SELECT COUNT(*) FROM professional_service_reservations r
              WHERE r.calendar_event_booking_id = ceb.id AND r.status = 'reserved') AS reserved
       FROM calendar_event_bookings ceb
       JOIN calendar_events ce ON ce.id = ceb.calendar_event_id
      WHERE ceb.gym_id = ? AND ceb.member_id = ?
      ORDER BY ce.starts_at`, [gymId, memberId]);
  return rows.map((r: any) => ({
    id: Number(r.id), event_id: Number(r.calendar_event_id), status: r.status, days_ahead: Number(r.days_ahead),
    reserved: Number(r.reserved), released: Boolean(Number(r.released)),
  }));
}

async function moveInsideHorizon(eventId: number) {
  const start = DateTime.utc().plus({ days: 2 }).set({ hour: 9, minute: 0, second: 0, millisecond: 0 });
  await db.query('UPDATE calendar_events SET starts_at = ?, ends_at = ? WHERE id = ?',
    [start.toFormat(SQL), start.plus({ hours: 1 }).toFormat(SQL), eventId]);
}

beforeAll(async () => {
  gymId = await createTestGym('Prebooking One-off Gym');
  otherGymId = await createTestGym('Prebooking One-off Other Gym');
  await db.query('UPDATE gyms SET timezone = ? WHERE id IN (?, ?)', ['UTC', gymId, otherGymId]);
  await createTestMembership(gymId, 'admin');
  await createTestMembership(otherGymId, 'admin');
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

describe('manual Book with a one-off package', () => {
  it('Books the near-term date, Pre-books the later ones and debits only the Booked one', async () => {
    const { serviceId } = await serviceWithSeries();
    const m = await member();
    await withPackage(m, serviceId, 5);
    const slot = await slotOf(m, serviceId);
    const res = must(await auth(request.post(`/members/${m}/personal-training-slots/book`)).send({ slots: [slot] }), 'book');

    const rows = await bookingsOf(m);
    expect(rows.length).toBeGreaterThanOrEqual(5);
    const [first, ...later] = rows;
    expect(first.days_ahead).toBeLessThan(7);
    expect(first).toMatchObject({ status: 'booked', reserved: 1 });
    expect(later.every((r) => r.status === 'pre_booked' && r.reserved === 0)).toBe(true);

    // The per-date result reports the Pre-bookings distinctly.
    expect(res.body.prebooked).toBe(later.length);
    const results = res.body.slots[0].results as any[];
    expect(results.filter((r) => r.outcome === 'booked' && r.prebooked === true)).toHaveLength(later.length);
    expect(results.find((r) => r.calendar_event_id === first.event_id).prebooked).toBeUndefined();

    // Only the Booked date holds a unit; the balance is untouched.
    const wallet = must(await auth(request.get(`/members/${m}/professional-services/wallet`)), 'wallet').body
      .find((w: any) => w.professional_service_id === serviceId);
    expect(Number(wallet.total_items)).toBe(5);
    expect(Number(wallet.booked_items)).toBe(1);

    // The grid shows the later dates as Pre-booked, not free.
    const grid = must(await auth(request.get(`/members/${m}/personal-training-slots`)), 'grid').body;
    const gridSlot = grid.days.flatMap((d: any) => d.slots).find((s: any) => s.professional_service_id === serviceId);
    expect(gridSlot.prebooked_count).toBe(later.length);
    expect(gridSlot.available_count).toBe(0);
  });

  it('keeps one-off pre-bookings outside the horizon, and releases one that enters it with no unit', async () => {
    const { serviceId } = await serviceWithSeries();
    const m = await member();
    await withPackage(m, serviceId, 1);
    const slot = await slotOf(m, serviceId);
    must(await auth(request.post(`/members/${m}/personal-training-slots/book`)).send({ slots: [slot] }), 'book');
    const before = await bookingsOf(m);
    expect(before[0]).toMatchObject({ status: 'booked', reserved: 1 });
    const pre = before.slice(1);
    expect(pre.length).toBeGreaterThanOrEqual(3);
    expect(pre.every((r) => r.status === 'pre_booked')).toBe(true);

    // Outside the horizon, a one-off source is not a reason to release.
    expect((await settlePrebookings({ gymId, memberId: m })).released).toBe(0);
    expect((await bookingsOf(m)).filter((r) => r.status === 'pre_booked')).toHaveLength(pre.length);

    // The second date enters the horizon: its unit is the first date's, nothing renews.
    await moveInsideHorizon(pre[0].event_id);
    const run = await settlePrebookings({ gymId, memberId: m });
    expect(run).toMatchObject({ confirmed: 0, released: 1 });
    const after = await bookingsOf(m);
    expect(after.find((r) => r.id === pre[0].id)).toMatchObject({ status: 'cancelled', released: true });
    // The later ones, still outside the horizon, keep their place.
    expect(after.filter((r) => r.status === 'pre_booked')).toHaveLength(pre.length - 1);
  });

  it('confirms a one-off pre-booking that enters the horizon while a unit is available', async () => {
    const { serviceId } = await serviceWithSeries();
    const m = await member();
    await withPackage(m, serviceId, 3);
    const slot = await slotOf(m, serviceId);
    must(await auth(request.post(`/members/${m}/personal-training-slots/book`)).send({ slots: [slot] }), 'book');
    const pre = (await bookingsOf(m)).filter((r) => r.status === 'pre_booked');
    await moveInsideHorizon(pre[0].event_id);
    expect(await settlePrebookings({ gymId, memberId: m })).toMatchObject({ confirmed: 1, released: 0 });
    expect((await bookingsOf(m)).find((r) => r.id === pre[0].id)).toMatchObject({ status: 'booked', reserved: 1 });
  });
});

describe('manual Book with a renewing source', () => {
  it('Pre-books past the horizon as with a package', async () => {
    const { serviceId } = await serviceWithSeries();
    const m = await member();
    await withPlan(m, serviceId, 8);
    const slot = await slotOf(m, serviceId);
    const res = must(await auth(request.post(`/members/${m}/personal-training-slots/book`)).send({ slots: [slot] }), 'book');
    const rows = await bookingsOf(m);
    expect(rows[0]).toMatchObject({ status: 'booked', reserved: 1 });
    expect(rows.slice(1).every((r) => r.status === 'pre_booked' && r.reserved === 0)).toBe(true);
    expect(res.body.prebooked).toBe(rows.length - 1);
  });
});

describe('a zero balance cannot start the manual Book', () => {
  it('refuses with 409 and writes nothing, even with a renewing source', async () => {
    const { serviceId } = await serviceWithSeries();
    const m = await member();
    await withPlan(m, serviceId, 1);
    must(await auth(request.post(`/members/${m}/professional-services/${serviceId}/adjust`)).send({ new_balance: 0, reason: 'used' }), 'adjust');
    const slot = await slotOf(m, serviceId);

    const res = await auth(request.post(`/members/${m}/personal-training-slots/book`)).send({ slots: [slot] });
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ code: 'no_available_balance', professional_services: [{ id: serviceId }] });
    expect(await bookingsOf(m)).toHaveLength(0);
    const { rows } = await db.query<any>('SELECT COUNT(*) AS n FROM member_recurring_slots WHERE gym_id = ? AND member_id = ?', [gymId, m]);
    expect(Number(rows[0].n)).toBe(0);

    // The family route refuses the same way.
    const fam = await auth(request.post(`/members/${m}/personal-training-slots/book-family`)).send({ member_ids: [m], slots: [slot] });
    expect(fam.status).toBe(409);
    expect(fam.body.code).toBe('no_available_balance');
    expect(await bookingsOf(m)).toHaveLength(0);

    // So does a schedule rule, even when its shortfall warning is confirmed.
    const rule = await auth(request.post(`/members/${m}/personal-training-slots/entries`))
      .send({ slots: [slot], member_ids: [m], confirm_balance_shortfall: true });
    expect(rule.status).toBe(409);
    expect(rule.body.code).toBe('no_available_balance');
    expect(await bookingsOf(m)).toHaveLength(0);
  });

  it("another gym cannot book the member's slots", async () => {
    const m = await member();
    const res = await auth(request.post(`/members/${m}/personal-training-slots/book`), otherGymId).send({});
    expect(res.status).toBe(404);
  });
});
