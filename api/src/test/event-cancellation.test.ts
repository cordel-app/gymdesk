// #4601 — staff cancelling a session takes everyone off it and gives their
// Professional Service balances back: booked, Pre-booked and waitlisted rows
// are cancelled, a session already spent is returned (a class package credited
// through its own ledger), outstanding reservations are released, all in the
// transaction that cancels the event, and never twice.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';

let gymId: string;
let otherGymId: string;
let centerId: number;
let activityTypeId: number;
let serviceId: number;
let classPackageId: number;
let seq = 0;
const uniq = () => `${Date.now()}-${(seq += 1)}`;
const headers = (gid = gymId) => ({ Authorization: TEST_AUTH_HEADER, 'x-gym-id': gid });

beforeAll(async () => {
  gymId = await createTestGym('Event Cancellation Gym');
  otherGymId = await createTestGym('Event Cancellation Other Gym');
  await createTestMembership(gymId, 'admin');
  await createTestMembership(otherGymId, 'admin');
  ({ insertId: centerId } = await db.query('INSERT INTO centers (gym_id, name) VALUES (?, ?)', [gymId, `C-${uniq()}`]));
  ({ insertId: activityTypeId } = await db.query(
    "INSERT INTO activity_types (gym_id, name, max_capacity, status, public_event) VALUES (?, 'PT', 10, 'active', 0)", [gymId]));
  ({ insertId: serviceId } = await db.query(
    'INSERT INTO professional_services (gym_id, name, is_system, system_key) VALUES (?, ?, 0, NULL)', [gymId, `S-${uniq()}`]));
  await db.query("INSERT INTO gym_professional_services (gym_id, professional_service_id, status) VALUES (?, ?, 'active')", [gymId, serviceId]);
  await db.query('INSERT INTO activity_type_eligible_professional_services (gym_id, activity_type_id, professional_service_id) VALUES (?, ?, ?)',
    [gymId, activityTypeId, serviceId]);

  const name = `Pack-${uniq()}`;
  ({ insertId: classPackageId } = await db.query(
    "INSERT INTO class_packages (gym_id, name, number_of_sessions, price, validity_days, status) VALUES (?, ?, 10, 50, 180, 'active')",
    [gymId, name]));
  const { insertId: productId } = await db.query(
    `INSERT INTO products (gym_id, name, type, units, amount, currency, billing_frequency, status, availability, is_system, class_package_id)
     VALUES (?, ?, 'sessions', 10, 50.00, 'EUR', NULL, 'active', 'available', 0, ?)`,
    [gymId, name, classPackageId]);
  await db.query('INSERT INTO product_professional_services (gym_id, product_id, professional_service_id) VALUES (?, ?, ?)',
    [gymId, productId, serviceId]);
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

async function member(): Promise<number> {
  const { insertId } = await db.query('INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)',
    [gymId, 'EC Member', `ec-${uniq()}@test.com`]);
  await db.query('INSERT INTO member_centers (gym_id, member_id, center_id, is_default, assigned_at) VALUES (?, ?, ?, 1, UTC_TIMESTAMP())',
    [gymId, insertId, centerId]);
  return insertId;
}
async function pack(memberId: number, sessions: number): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO user_class_packages (gym_id, member_id, class_package_id, purchased_at, expires_at, sessions_remaining, status)
     VALUES (?, ?, ?, UTC_TIMESTAMP(), DATE_ADD(UTC_DATE(), INTERVAL 180 DAY), ?, 'active')`,
    [gymId, memberId, classPackageId, sessions]);
  return insertId;
}
async function event(hours = 48, durationHours = 1): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO calendar_events (gym_id, center_id, title, activity_type_id, starts_at, ends_at, capacity, status)
     VALUES (?, ?, 'PT', ?, DATE_ADD(UTC_TIMESTAMP(), INTERVAL ? HOUR), DATE_ADD(UTC_TIMESTAMP(), INTERVAL ? HOUR), 10, 'scheduled')`,
    [gymId, centerId, activityTypeId, hours, hours + durationHours]);
  return insertId;
}
async function book(memberId: number, eventId: number): Promise<number> {
  const res = await request.post('/bookings').set(headers())
    .send({ member_id: memberId, class_session_id: eventId, professional_service_id: serviceId });
  expect(res.status).toBe(201);
  expect(res.body.status).toBe('booked');
  return res.body.id;
}
async function insertRow(memberId: number, eventId: number, status: 'pre_booked' | 'waitlisted'): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO calendar_event_bookings
       (gym_id, center_id, member_id, calendar_event_id, status, waitlist_position, waitlisted_at, prebooked_at, booked_at, professional_service_id)
     VALUES (?, ?, ?, ?, ?, ?, IF(? = 'waitlisted', UTC_TIMESTAMP(), NULL), IF(? = 'pre_booked', UTC_TIMESTAMP(), NULL), UTC_TIMESTAMP(), ?)`,
    [gymId, centerId, memberId, eventId, status, status === 'waitlisted' ? 1 : null, status, status, serviceId]);
  return insertId;
}
const cancel = (eventId: number, gid = gymId) =>
  request.post(`/class-sessions/${eventId}/cancel`).set(headers(gid)).send({ cancellation_reason: 'Trainer ill' });
const markPresent = async (bookingId: number) => {
  const res = await request.post(`/bookings/${bookingId}/attendance`).set(headers()).send({ status: 'present' });
  expect(res.status).toBe(200);
};
const statusOf = async (bookingId: number) =>
  (await db.query('SELECT status FROM calendar_event_bookings WHERE id = ?', [bookingId])).rows[0].status;
const remaining = async (userPackageId: number) =>
  Number((await db.query('SELECT sessions_remaining FROM user_class_packages WHERE id = ?', [userPackageId])).rows[0].sessions_remaining);
const reservations = async (bookingId: number) =>
  (await db.query('SELECT status FROM professional_service_reservations WHERE calendar_event_booking_id = ?', [bookingId]))
    .rows.map((r: any) => r.status);
const ledger = async (bookingId: number) =>
  (await db.query('SELECT returned_at FROM professional_service_consumptions WHERE calendar_event_booking_id = ?', [bookingId])).rows;
const returnTransactions = async (userPackageId: number) =>
  Number((await db.query(
    "SELECT COUNT(*) AS n FROM class_package_transactions WHERE user_class_package_id = ? AND amount = 1",
    [userPackageId])).rows[0].n);
const eventStatus = async (eventId: number) =>
  (await db.query('SELECT status, cancellation_reason FROM calendar_events WHERE id = ?', [eventId])).rows[0];

describe('POST /class-sessions/:id/cancel releases bookings and balances (#4601)', () => {
  it('cancels the booked, Pre-booked and waitlisted rows and releases the reserved unit', async () => {
    const eventId = await event();
    const bookedMember = await member();
    const bookedPack = await pack(bookedMember, 5);
    const bookedId = await book(bookedMember, eventId);
    expect(await reservations(bookedId)).toEqual(['reserved']);
    const prebookedId = await insertRow(await member(), eventId, 'pre_booked');
    const waitlistedId = await insertRow(await member(), eventId, 'waitlisted');

    expect((await cancel(eventId)).status).toBe(204);

    expect(await eventStatus(eventId)).toEqual({ status: 'cancelled', cancellation_reason: 'Trainer ill' });
    expect([await statusOf(bookedId), await statusOf(prebookedId), await statusOf(waitlistedId)])
      .toEqual(['cancelled', 'cancelled', 'cancelled']);
    expect(await reservations(bookedId)).toEqual(['released']);
    // Nothing had been spent, so nothing is credited: the unit was only held.
    expect(await remaining(bookedPack)).toBe(5);
    expect(await ledger(bookedId)).toEqual([]);
  });

  it('returns a session already spent to its class package, once, even when cancel is retried', async () => {
    const eventId = await event();
    const m = await member();
    const p = await pack(m, 5);
    const bookingId = await book(m, eventId);
    await markPresent(bookingId);
    expect(await remaining(p)).toBe(4);
    expect(await reservations(bookingId)).toEqual(['consumed']);

    expect((await cancel(eventId)).status).toBe(204);
    expect(await statusOf(bookingId)).toBe('cancelled');
    expect(await remaining(p)).toBe(5);
    const [row] = await ledger(bookingId);
    expect(row.returned_at).not.toBeNull();
    expect(await returnTransactions(p)).toBe(1);

    // A retry finds the event already cancelled and returns nothing more.
    expect((await cancel(eventId)).status).toBe(404);
    expect(await remaining(p)).toBe(5);
    expect(await returnTransactions(p)).toBe(1);
  });

  it('alerts the members who held a place, keeps the reason, and audits who was taken off', async () => {
    const eventId = await event();
    const bookedMember = await member();
    await pack(bookedMember, 2);
    await book(bookedMember, eventId);
    const prebookedMember = await member();
    await insertRow(prebookedMember, eventId, 'pre_booked');
    const waitlistedMember = await member();
    await insertRow(waitlistedMember, eventId, 'waitlisted');

    expect((await cancel(eventId)).status).toBe(204);
    await new Promise((r) => setTimeout(r, 300));

    const { rows: alerts } = await db.query(
      "SELECT member_id FROM member_notifications WHERE gym_id = ? AND entity_id = ? AND type = 'event_cancelled' ORDER BY member_id",
      [gymId, eventId]);
    expect(alerts.map((a: any) => a.member_id)).toEqual([bookedMember, prebookedMember].sort((a, b) => a - b));

    const { rows: audit } = await db.query(
      "SELECT new_values FROM audit_logs WHERE gym_id = ? AND entity_type = 'class_session' AND entity_id = ? AND action = 'cancel'",
      [gymId, String(eventId)]);
    expect(audit).toHaveLength(1);
    const next = typeof audit[0].new_values === 'string' ? JSON.parse(audit[0].new_values) : audit[0].new_values;
    expect(next).toMatchObject({ status: 'cancelled', cancellation_reason: 'Trainer ill', returned_sessions: 0 });
    expect([...next.cancelled_member_ids].sort()).toEqual([bookedMember, prebookedMember, waitlistedMember].sort());
  });

  it('leaves other events and a booking the member already cancelled alone', async () => {
    const eventId = await event();
    const otherEventId = await event(72);
    const m = await member();
    const p = await pack(m, 5);
    const onOther = await book(m, otherEventId);
    const leaver = await member();
    await pack(leaver, 1);
    const lateCancelled = await book(leaver, eventId);
    await db.query(
      "UPDATE calendar_event_bookings SET status = 'cancelled', cancelled_at = '2020-01-01 00:00:00', modified_by = 'leaver' WHERE id = ?",
      [lateCancelled]);

    expect((await cancel(eventId)).status).toBe(204);
    expect(await statusOf(onOther)).toBe('booked');
    expect(await reservations(onOther)).toEqual(['reserved']);
    expect(await remaining(p)).toBe(5);
    const { rows } = await db.query('SELECT modified_by FROM calendar_event_bookings WHERE id = ?', [lateCancelled]);
    expect(rows[0].modified_by).toBe('leaver');
  });

  it('returns a session already spent on an event in progress', async () => {
    const eventId = await event(-1, 2);
    const m = await member();
    const p = await pack(m, 3);
    const { insertId: bookingId } = await db.query(
      `INSERT INTO calendar_event_bookings (gym_id, center_id, member_id, calendar_event_id, status, booked_at, professional_service_id)
       VALUES (?, ?, ?, ?, 'booked', UTC_TIMESTAMP(), ?)`, [gymId, centerId, m, eventId, serviceId]);
    await markPresent(bookingId);
    expect(await remaining(p)).toBe(2);

    expect((await cancel(eventId)).status).toBe(204);
    expect(await statusOf(bookingId)).toBe('cancelled');
    expect(await remaining(p)).toBe(3);
  });

  it('leaves the bookings and attendance of an event that has already ended (#1666)', async () => {
    const eventId = await event(-3);
    const m = await member();
    const p = await pack(m, 3);
    const { insertId: bookingId } = await db.query(
      `INSERT INTO calendar_event_bookings (gym_id, center_id, member_id, calendar_event_id, status, booked_at, professional_service_id)
       VALUES (?, ?, ?, ?, 'booked', UTC_TIMESTAMP(), ?)`, [gymId, centerId, m, eventId, serviceId]);
    await markPresent(bookingId);

    const res = await request.post(`/class-sessions/${eventId}/cancel`).set(headers()).send({});
    expect(res.status).toBe(204);
    expect(await statusOf(bookingId)).toBe('booked');
    expect(await remaining(p)).toBe(2);
    expect((await ledger(bookingId))[0].returned_at).toBeNull();
  });

  it('is all or nothing: a failed return leaves the event and its bookings as they were', async () => {
    const eventId = await event();
    const m = await member();
    await pack(m, 5);
    const bookingId = await book(m, eventId);
    // A consumption naming a package that does not exist makes the package
    // ledger insert fail inside the return, after the bookings were written.
    await db.query(
      `INSERT INTO professional_service_consumptions
         (gym_id, member_id, professional_service_id, calendar_event_booking_id, calendar_event_id, reason, source_kind, source_reference_id, product_id)
       VALUES (?, ?, ?, ?, ?, 'attendance', 'class_package', 999999999, 0)`,
      [gymId, m, serviceId, bookingId, eventId]);

    const res = await cancel(eventId);
    expect(res.status).toBe(500);
    expect((await eventStatus(eventId)).status).toBe('scheduled');
    expect(await statusOf(bookingId)).toBe('booked');
    expect(await reservations(bookingId)).toEqual(['reserved']);
    expect((await ledger(bookingId))[0].returned_at).toBeNull();
  });

  it('404s a session from another gym and touches nothing', async () => {
    const eventId = await event();
    const m = await member();
    await pack(m, 1);
    const bookingId = await book(m, eventId);
    expect((await cancel(eventId, otherGymId)).status).toBe(404);
    expect(await statusOf(bookingId)).toBe('booked');
    expect((await eventStatus(eventId)).status).toBe('scheduled');
  });
});
