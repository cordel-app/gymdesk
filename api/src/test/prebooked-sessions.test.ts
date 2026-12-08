// #3648 stage 1: a staff recurring-slot booking past the member's available units is kept
// as Pre-booked when a renewing source of the service is held — it holds the place, reserves
// and debits nothing — and becomes Booked once a unit is available.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import {
  TEST_AUTH_HEADER, cleanupTestGyms, createTestDraftAssignment, createTestGym, createTestMembership, request,
} from './helpers';
import { bookMemberOnSession } from './../api/bookings';
import { confirmPrebookings } from '../api/prebookings';

let gymId: string;
let otherGymId: string;
let serviceId: number;
let productId: number;
let centerId: number;
let typeId: number;
let seq = 0;
const uniq = () => `${Date.now()}-${(seq += 1)}-${Math.random().toString(36).slice(2, 6)}`;
const auth = (r: any, gym = gymId) => r.set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym);
const must = (res: any, what: string) => {
  if (res.status >= 300) throw new Error(`${what}: ${res.status} ${JSON.stringify(res.body)}`);
  return res;
};

async function member(): Promise<number> {
  return Number(must(await auth(request.post('/members')).send({ name: 'Prebook', email: `pb-${uniq()}@test.com`, default_center_id: centerId }), 'member').body.id);
}
/** A running plan including `sessions` sessions of the service. */
async function withPlan(memberId: number, sessions: number): Promise<void> {
  const { insertId: planId } = await db.query(
    `INSERT INTO membership_plans (gym_id, name, lifecycle_status, enrollment_status, member_limit)
     VALUES (?, ?, 'active', 'public', 1)`, [gymId, `PB Plan ${uniq()}`]);
  await db.query(`INSERT INTO membership_plan_prices (gym_id, membership_plan_id, price, valid_from, status)
                  VALUES (?, ?, 10, '2020-01-01', 'active')`, [gymId, planId]);
  await db.query(`INSERT INTO billing_policies (gym_id, membership_plan_id, recurring_billing_interval, recurring_billing_unit)
                  VALUES (?, ?, 1, 'month')`, [gymId, planId]);
  await db.query('INSERT INTO membership_plan_session (gym_id, membership_plan_id, product_id, quantity) VALUES (?, ?, ?, ?)',
    [gymId, planId, productId, sessions]);
  const um = await createTestDraftAssignment(gymId, memberId, Number(planId));
  must(await auth(request.post(`/user-memberships/${um}/activate`)).send({ on_conflict: 'add' }), 'activate');
}
async function event(daysAhead: number, capacity = 1): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO calendar_events (gym_id, center_id, activity_type_id, title, starts_at, ends_at, status, capacity)
     VALUES (?, ?, ?, 'PB', UTC_TIMESTAMP() + INTERVAL ? DAY, UTC_TIMESTAMP() + INTERVAL ? DAY + INTERVAL 1 HOUR, 'scheduled', ?)`,
    [gymId, centerId, typeId, daysAhead, daysAhead, capacity]);
  return Number(insertId);
}
const slotBook = (memberId: number, eventId: number) =>
  db.transaction((tx) => bookMemberOnSession(gymId, memberId, eventId, false, false, tx, false, 'Staff', undefined, true, true));
async function bookingRow(id: number) {
  return must(await auth(request.get(`/bookings/${id}`)), 'booking').body;
}
async function reservations(bookingId: number): Promise<number> {
  const { rows } = await db.query<any>(
    "SELECT COUNT(*) AS n FROM professional_service_reservations WHERE calendar_event_booking_id = ? AND status = 'reserved'", [bookingId]);
  return Number(rows[0].n);
}
async function wallet(memberId: number) {
  const res = must(await auth(request.get(`/members/${memberId}/professional-services/wallet`)), 'wallet');
  return (res.body as any[]).find((w) => w.professional_service_id === serviceId);
}

beforeAll(async () => {
  gymId = await createTestGym('Prebooked Sessions Gym');
  otherGymId = await createTestGym('Prebooked Sessions Other Gym');
  await createTestMembership(gymId, 'admin');
  await createTestMembership(otherGymId, 'admin');
  ({ insertId: centerId } = await db.query('INSERT INTO centers (gym_id, name, status) VALUES (?, ?, ?)', [gymId, 'PB Center', 'active']));
  ({ insertId: serviceId } = await db.query(
    'INSERT INTO professional_services (gym_id, name, is_system, system_key) VALUES (?, ?, 0, NULL)', [gymId, `PB-PT-${uniq()}`]));
  await db.query("INSERT INTO gym_professional_services (gym_id, professional_service_id, status) VALUES (?, ?, 'active')", [gymId, serviceId]);
  ({ insertId: productId } = await db.query(
    `INSERT INTO products (gym_id, name, type, units, amount, currency, billing_frequency, status, availability, is_system)
     VALUES (?, ?, 'sessions', 1, 20.00, 'EUR', 'once', 'active', 'available', 0)`, [gymId, `PB Session ${uniq()}`]));
  await db.query('INSERT INTO product_professional_services (gym_id, product_id, professional_service_id) VALUES (?, ?, ?)',
    [gymId, productId, serviceId]);
  ({ insertId: typeId } = await db.query(
    "INSERT INTO activity_types (gym_id, name, max_capacity, status, public_event) VALUES (?, ?, 1, 'active', 0)", [gymId, `PB-${uniq()}`]));
  await db.query('INSERT INTO activity_type_eligible_professional_services (gym_id, activity_type_id, professional_service_id) VALUES (?, ?, ?)',
    [gymId, typeId, serviceId]);
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

describe('a slot booking past the available units', () => {
  it('is Pre-booked for a member whose plan grants the service: holds the place, reserves and debits nothing', async () => {
    const m = await member();
    await withPlan(m, 1);
    const first = await slotBook(m, await event(3));
    const secondEvent = await event(10);
    const second = await slotBook(m, secondEvent);

    expect(first.prebooked).toBe(false);
    expect(second.prebooked).toBe(true);
    expect((await bookingRow(Number(first.id))).entitlement_state).toBe('booked');
    expect((await bookingRow(Number(second.id))).entitlement_state).toBe('pre_booked');
    expect(await reservations(Number(second.id))).toBe(0);
    // The balance is the plan's one unit, booked by the first session — nothing more claimed.
    const w = await wallet(m);
    expect(Number(w.total_items)).toBe(1);
    expect(Number(w.booked_items)).toBe(1);

    // The place is taken: another member cannot book the occurrence.
    const other = await member();
    await withPlan(other, 2);
    await expect(db.transaction((tx) => bookMemberOnSession(gymId, other, secondEvent, false, false, tx)))
      .rejects.toMatchObject({ status: 409 });

    // Another gym does not see the booking.
    expect((await auth(request.get(`/bookings/${second.id}`), otherGymId)).status).toBe(404);
  });

  it('is still refused when the member holds no renewing source (a one-off package)', async () => {
    const m = await member();
    const { insertId: pkg } = await db.query(
      `INSERT INTO class_packages (gym_id, name, number_of_sessions, price, validity_days, status) VALUES (?, ?, 1, 10, 90, 'active')`,
      [gymId, `PB Pack ${uniq()}`]);
    const { insertId: pkgProduct } = await db.query(
      `INSERT INTO products (gym_id, name, type, units, amount, currency, billing_frequency, status, availability, is_system, class_package_id)
       VALUES (?, ?, 'sessions', 1, 10, 'EUR', 'once', 'active', 'available', 0, ?)`, [gymId, `PB Pack P ${uniq()}`, pkg]);
    await db.query('INSERT INTO product_professional_services (gym_id, product_id, professional_service_id) VALUES (?, ?, ?)',
      [gymId, pkgProduct, serviceId]);
    await db.query(
      `INSERT INTO user_class_packages (gym_id, member_id, class_package_id, expires_at, sessions_remaining, status)
       VALUES (?, ?, ?, UTC_TIMESTAMP() + INTERVAL 90 DAY, 1, 'active')`, [gymId, m, pkg]);
    await slotBook(m, await event(4));
    const eventId = await event(11);
    await expect(slotBook(m, eventId)).rejects.toMatchObject({ code: 'no_available_balance' });
    const { rows } = await db.query<any>('SELECT COUNT(*) AS n FROM calendar_event_bookings WHERE calendar_event_id = ?', [eventId]);
    expect(Number(rows[0].n)).toBe(0);
  });

  it('is never Pre-booked outside the slot path (a member or staff booking keeps the 409)', async () => {
    const m = await member();
    await withPlan(m, 1);
    await slotBook(m, await event(5));
    const eventId = await event(12);
    await expect(db.transaction((tx) => bookMemberOnSession(gymId, m, eventId, false, false, tx)))
      .rejects.toMatchObject({ code: 'no_available_balance' });
  });
});

describe('confirming Pre-booked sessions', () => {
  it('becomes Booked, with its reservation, once a unit is available; earliest session first; idempotent', async () => {
    const m = await member();
    await withPlan(m, 1);
    // #3895 stage 2: all inside the 7-day booking horizon, which a confirmation pass honours.
    await slotBook(m, await event(1));
    const later = await slotBook(m, await event(4));
    const earlier = await slotBook(m, await event(3));
    expect(later.prebooked && earlier.prebooked).toBe(true);

    // Nothing available yet: both stay Pre-booked.
    await confirmPrebookings({ gymId, memberId: m });
    expect((await bookingRow(Number(earlier.id))).entitlement_state).toBe('pre_booked');

    // One more unit (a correction to a balance of 2): the earlier session takes it.
    must(await auth(request.post(`/members/${m}/professional-services/${serviceId}/adjust`)).send({ new_balance: 2, reason: 'renewal' }), 'adjust');
    const run = await confirmPrebookings({ gymId, memberId: m });
    expect(run).toMatchObject({ checked: 2, confirmed: 1, still_prebooked: 1 });
    expect((await bookingRow(Number(earlier.id))).entitlement_state).toBe('booked');
    expect(await reservations(Number(earlier.id))).toBe(1);
    expect((await bookingRow(Number(later.id))).entitlement_state).toBe('pre_booked');
    expect(await reservations(Number(later.id))).toBe(0);

    // A second pass changes nothing and never reserves twice.
    const again = await confirmPrebookings({ gymId, memberId: m });
    expect(again.confirmed).toBe(0);
    expect(await reservations(Number(earlier.id))).toBe(1);
    expect(Number((await wallet(m)).total_items)).toBe(2);
  });
});

describe('#3648 stage 3: the Admin reads Booked vs Pre-booked', () => {
  it("the Member's Bookings tab and the recurring slots grid report the Pre-booked place", async () => {
    const m = await member();
    await withPlan(m, 1);
    const pbEvent = async (daysAhead: number) => {
      const { insertId } = await db.query(
        `INSERT INTO calendar_events (gym_id, center_id, activity_type_id, professional_service_id, title, starts_at, ends_at, status, capacity)
         VALUES (?, ?, ?, ?, 'PB', UTC_TIMESTAMP() + INTERVAL ? DAY, UTC_TIMESTAMP() + INTERVAL ? DAY + INTERVAL 1 HOUR, 'scheduled', 1)`,
        [gymId, centerId, typeId, serviceId, daysAhead, daysAhead]);
      return Number(insertId);
    };
    const bookedEvent = await pbEvent(14);
    const prebookedEvent = await pbEvent(21);
    const booked = await slotBook(m, bookedEvent);
    const prebooked = await slotBook(m, prebookedEvent);
    expect(booked.prebooked).toBe(false);
    expect(prebooked.prebooked).toBe(true);

    const tab = must(await auth(request.get(`/members/${m}/bookings?scope=upcoming`)), 'bookings tab').body;
    const state = (id: number) => tab.upcoming.find((b: any) => b.id === id)?.entitlement_state;
    expect(state(Number(booked.id))).toBe('booked');
    expect(state(Number(prebooked.id))).toBe('pre_booked');

    const grid = must(await auth(request.get(`/members/${m}/personal-training-slots`)), 'slots').body;
    expect(grid.window.months).toBe(2);
    const dates = grid.days.flatMap((d: any) => d.slots).flatMap((s: any) => s.dates);
    const byEvent = (id: number) => dates.find((d: any) => d.calendar_event_id === id);
    expect(byEvent(bookedEvent)).toMatchObject({ status: 'already_booked' });
    expect(byEvent(bookedEvent).entitlement_state).toBeUndefined();
    expect(byEvent(prebookedEvent)).toMatchObject({ status: 'already_booked', entitlement_state: 'pre_booked' });
    const slots = grid.days.flatMap((d: any) => d.slots);
    expect(slots.reduce((n: number, s: any) => n + s.prebooked_count, 0)).toBe(1);

    // Another gym cannot read the member's bookings.
    expect((await auth(request.get(`/members/${m}/bookings?scope=upcoming`), otherGymId)).status).toBe(404);
  });
});

describe('#4098: Pre-booked is the explicit `pre_booked` booking status', () => {
  const sessionRow = async (eventId: number) => must(await auth(request.get(`/class-sessions/${eventId}`)), 'session').body;
  async function prebookedFor(m: number) {
    await slotBook(m, await event(2));          // takes the plan's one unit
    const eventId = await event(12);
    const pre = await slotBook(m, eventId);     // nothing left: Pre-booked
    return { eventId, pre };
  }

  it('stores the row as `pre_booked`, counts it toward the occurrence and lists it in the roster', async () => {
    const m = await member();
    await withPlan(m, 1);
    const { eventId, pre } = await prebookedFor(m);

    expect(pre.status).toBe('pre_booked');
    const row = await bookingRow(Number(pre.id));
    expect(row.status).toBe('pre_booked');
    expect(row.entitlement_state).toBe('pre_booked');
    expect(Number((await sessionRow(eventId)).booked_count)).toBe(1);
    const roster = must(await auth(request.get(`/bookings?session_id=${eventId}`)), 'roster').body as any[];
    expect(roster.map((b) => b.id)).toContain(Number(pre.id));
    // A second booking of the same member on the occurrence is a duplicate.
    await expect(slotBook(m, eventId)).rejects.toBeTruthy();
  });

  it('consumes nothing when attendance is taken on it', async () => {
    const m = await member();
    await withPlan(m, 1);
    const { pre } = await prebookedFor(m);

    must(await auth(request.post(`/bookings/${pre.id}/attendance`)).send({ status: 'present' }), 'attendance');
    const { rows } = await db.query<any>(
      'SELECT COUNT(*) AS n FROM professional_service_consumptions WHERE calendar_event_booking_id = ?', [pre.id]);
    expect(Number(rows[0].n)).toBe(0);
    expect(await reservations(Number(pre.id))).toBe(0);
  });

  it('frees its place and promotes the waiting list when it is cancelled', async () => {
    const m = await member();
    await withPlan(m, 1);
    const { eventId, pre } = await prebookedFor(m);
    await db.query("UPDATE calendar_events SET waitlist_mode = 'open' WHERE id = ?", [eventId]);
    const other = await member();
    await withPlan(other, 2);
    const waiting = await db.transaction((tx) => bookMemberOnSession(gymId, other, eventId, false, true, tx));
    expect(waiting.status).toBe('waitlisted');

    expect((await auth(request.delete(`/bookings/${pre.id}`))).status).toBe(204);
    expect((await bookingRow(Number(waiting.id))).status).toBe('booked');
  });

  it('migration 553 turns a #3648-shaped row (`booked` + `prebooked_at`) into `pre_booked`, and leaves a Booked one', async () => {
    const m = await member();
    await withPlan(m, 1);
    const legacyEvent = await event(20, 3);
    const bookedEvent = await event(21, 3);
    const { insertId: legacy } = await db.query(
      `INSERT INTO calendar_event_bookings (gym_id, center_id, member_id, calendar_event_id, status, booked_at, prebooked_at, created_by)
       VALUES (?, ?, ?, ?, 'booked', UTC_TIMESTAMP(), UTC_TIMESTAMP(), 'Staff')`, [gymId, centerId, m, legacyEvent]);
    const { insertId: plain } = await db.query(
      `INSERT INTO calendar_event_bookings (gym_id, center_id, member_id, calendar_event_id, status, booked_at, created_by)
       VALUES (?, ?, ?, ?, 'booked', UTC_TIMESTAMP(), 'Staff')`, [gymId, centerId, m, bookedEvent]);
    const knexLike = {
      raw: async (sql: string, bindings: unknown[] = []) => [(await db.query<any>(sql, bindings as any[])).rows],
    };
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    await require('../infra/migrations/553_booking_status_pre_booked.js').up(knexLike);

    expect((await bookingRow(Number(legacy))).status).toBe('pre_booked');
    expect((await bookingRow(Number(plain))).status).toBe('booked');
  });
});
