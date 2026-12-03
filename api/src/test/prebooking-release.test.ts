// #3648 stage 2: a member with no balance left is still Pre-booked on the slot path when a
// renewing source is held, and a Pre-booked session whose credit is no longer due (the plan
// was paused after its billing failed, or ended) is released: cancelled, its place freed,
// nothing spent, and staff told through Home's *Pre-bookings released* task. While the plan
// is still entitled (a charge pending or being retried) the pre-booking keeps its place.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import {
  TEST_AUTH_HEADER, cleanupTestGyms, createTestDraftAssignment, createTestGym, createTestMembership, request,
} from './helpers';
import { bookMemberOnSession } from './../api/bookings';
import { settlePrebookings } from '../api/prebookings';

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
async function withPlan(memberId: number, sessions: number): Promise<number> {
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
  return Number(um);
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
  gymId = await createTestGym('Prebooking Release Gym');
  otherGymId = await createTestGym('Prebooking Release Other Gym');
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

async function releasedAt(bookingId: number) {
  const { rows } = await db.query<any>('SELECT status, prebooking_released_at FROM calendar_event_bookings WHERE id = ?', [bookingId]);
  return rows[0];
}
async function homeTask(gym = gymId) {
  const res = must(await auth(request.get('/dashboard/home'), gym), 'home');
  return (res.body.tasks as any[]).find((t) => t.key === 'prebookings_released');
}

describe('a member with no balance left', () => {
  it('is Pre-booked on the slot path when a renewing source is held, and refused elsewhere', async () => {
    const m = await member();
    await withPlan(m, 1);
    must(await auth(request.post(`/members/${m}/professional-services/${serviceId}/adjust`)).send({ new_balance: 0, reason: 'used' }), 'adjust');
    const eventId = await event(8);
    // The gate refuses a plain booking: no balance on the required service.
    await expect(db.transaction((tx) => bookMemberOnSession(gymId, m, eventId, false, false, tx)))
      .rejects.toMatchObject({ code: 'professional_service_required' });
    const b = await slotBook(m, eventId);
    expect(b.prebooked).toBe(true);
    expect((await bookingRow(Number(b.id))).entitlement_state).toBe('pre_booked');
    expect(await reservations(Number(b.id))).toBe(0);

    // The staff slot grid offers the service's slots too, at the balance it really has.
    const grid = must(await auth(request.get(`/members/${m}/personal-training-slots`)), 'grid').body;
    expect(grid.professional_services).toEqual(
      expect.arrayContaining([expect.objectContaining({ professional_service_id: serviceId, sessions: 0 })]));
  });
});

describe('releasing Pre-booked sessions', () => {
  it('keeps a pre-booking while the plan is still entitled', async () => {
    const m = await member();
    await withPlan(m, 1);
    // #3895 stage 2: inside the 7-day booking horizon, where a confirmation pass looks.
    await slotBook(m, await event(1));
    const pre = await slotBook(m, await event(3));
    expect(pre.prebooked).toBe(true);
    const run = await settlePrebookings({ gymId, memberId: m });
    expect(run).toMatchObject({ confirmed: 0, released: 0, still_prebooked: 1 });
    expect((await bookingRow(Number(pre.id))).entitlement_state).toBe('pre_booked');
  });

  it('releases it when the plan is paused: cancelled, place freed, nothing spent, staff told', async () => {
    expect(await homeTask()).toBeUndefined();
    const m = await member();
    const um = await withPlan(m, 1);
    const booked = await slotBook(m, await event(9));
    const preEvent = await event(16);
    const pre = await slotBook(m, preEvent);
    expect(pre.prebooked).toBe(true);

    // A terminal billing failure pauses the plan (#785): its sessions are no longer due.
    must(await auth(request.post(`/user-memberships/${um}/pause`)).send({}), 'pause');
    const run = await settlePrebookings({ gymId, memberId: m });
    expect(run.released).toBe(1);

    const row = await releasedAt(Number(pre.id));
    expect(row.status).toBe('cancelled');
    expect(row.prebooking_released_at).not.toBeNull();
    // The Booked session (it holds a reservation) is not this pass's to touch.
    expect((await bookingRow(Number(booked.id))).status).toBe('booked');
    // Nothing was spent for the released session.
    const { rows: spent } = await db.query<any>(
      'SELECT COUNT(*) AS n FROM professional_service_consumptions WHERE calendar_event_booking_id = ?', [pre.id]);
    expect(Number(spent[0].n)).toBe(0);

    // The place is free: another member books it.
    const other = await member();
    await withPlan(other, 2);
    const taken = await db.transaction((tx) => bookMemberOnSession(gymId, other, preEvent, false, false, tx));
    expect(taken.status).toBe('booked');

    // Staff are told on Home; another gym is not.
    const task = await homeTask();
    expect(task.count).toBe(1);
    expect(task.samples[0]).toMatchObject({ id: m });
    expect(await homeTask(otherGymId)).toBeUndefined();

    // A second pass releases nothing more.
    expect((await settlePrebookings({ gymId, memberId: m })).released).toBe(0);
  });

  it('a person cancelling a pre-booking is not a release', async () => {
    const m = await member();
    await withPlan(m, 1);
    await slotBook(m, await event(17));
    const pre = await slotBook(m, await event(18));
    expect((await auth(request.delete(`/bookings/${pre.id}`))).status).toBe(204);
    expect((await releasedAt(Number(pre.id))).prebooking_released_at).toBeNull();
  });
});
