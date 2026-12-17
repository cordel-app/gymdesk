// #4536 — a Member hears from the Members App when staff book them into a
// session, or remove or cancel their place on one, as a **Staff** alert that
// names the staff member who acted. Only after the change succeeds, once per
// action, never for the person who acted on their own member record, and
// without disturbing the waiting-list alerts.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import { notificationCategory } from '../domain/notificationCategory';
import {
  TEST_AUTH_HEADER,
  TEST_USER_ID,
  cleanupTestGyms,
  createTestGym,
  createTestMembership,
  createTestStaffForMembership,
  eventually,
  request,
} from './helpers';

let gymId: string;
let otherGymId: string;
let centerId: number;
let activityTypeId: number;
/** The alert's title is the session's Activity name. */
const activityName = `Yoga-${Date.now()}`;
let staffId: number;
let seq = 0;
const uniq = () => `${Date.now()}-${(seq += 1)}`;
const headers = (gym = gymId) => ({ Authorization: TEST_AUTH_HEADER, 'x-gym-id': gym });

beforeAll(async () => {
  gymId = await createTestGym('Staff Booking Alerts Gym');
  await createTestMembership(gymId, 'admin');
  otherGymId = await createTestGym('Staff Booking Alerts Other Gym');
  await createTestMembership(otherGymId, 'admin');
  const { rows } = await db.query<{ id: number }>(
    'SELECT id FROM gym_memberships WHERE gym_id = ? AND user_id = ?', [gymId, TEST_USER_ID]);
  staffId = await createTestStaffForMembership(gymId, Number(rows[0].id), 'Laura', 'Staff');
  ({ insertId: centerId } = await db.query('INSERT INTO centers (gym_id, name) VALUES (?, ?)', [gymId, `C-${uniq()}`]));
  ({ insertId: activityTypeId } = await db.query(
    "INSERT INTO activity_types (gym_id, name, max_capacity, status) VALUES (?, ?, 10, 'active')",
    [gymId, activityName]));
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

async function member(clerkUserId: string | null = null): Promise<number> {
  const { insertId } = await db.query(
    'INSERT INTO members (gym_id, name, email, clerk_user_id) VALUES (?, ?, ?, ?)',
    [gymId, `M ${uniq()}`, `sba-${uniq()}@test.com`, clerkUserId]);
  await db.query('INSERT INTO member_centers (gym_id, member_id, center_id, is_default, assigned_at) VALUES (?, ?, ?, 1, UTC_TIMESTAMP())',
    [gymId, insertId, centerId]);
  return insertId;
}

async function session(capacity = 5): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO calendar_events (gym_id, center_id, title, activity_type_id, starts_at, ends_at, capacity, waitlist_mode, status)
     VALUES (?, ?, 'Yoga', ?, DATE_ADD(UTC_TIMESTAMP(), INTERVAL 48 HOUR), DATE_ADD(UTC_TIMESTAMP(), INTERVAL 49 HOUR), ?, 'open', 'scheduled')`,
    [gymId, centerId, activityTypeId, capacity]);
  return insertId;
}

async function alerts(eventId: number, type?: string) {
  const { rows } = await db.query<any>(
    `SELECT member_id, type, payload FROM member_notifications
      WHERE gym_id = ? AND entity_id = ? ${type ? 'AND type = ?' : ''} ORDER BY id`,
    type ? [gymId, eventId, type] : [gymId, eventId]);
  return rows.map((r: any) => ({ ...r, payload: typeof r.payload === 'string' ? JSON.parse(r.payload) : r.payload }));
}

/** Fire-and-forget inserts land just after the response; wait briefly before asserting an absence. */
const settle = () => new Promise((r) => setTimeout(r, 300));

const book = (body: Record<string, unknown>, gym = gymId) => request.post('/bookings').set(headers(gym)).send(body);

describe('staff books a member into a session', () => {
  it('raises one Staff alert naming the session, its start and the staff member', async () => {
    const m = await member();
    const ev = await session();
    const res = await book({ member_id: m, class_session_id: ev });
    expect(res.status).toBe(201);
    expect(res.body.status).toBe('booked');

    const rows = await eventually(() => alerts(ev, 'staff_booking_added'), (r) => r.length >= 1);
    expect(rows).toHaveLength(1);
    expect(Number(rows[0].member_id)).toBe(m);
    expect(notificationCategory(rows[0].type)).toBe('staff');
    expect(rows[0].payload.title).toBe(activityName);
    expect(rows[0].payload.starts_at).toBeTruthy();
    expect(rows[0].payload.sender_staff_id).toBe(staffId);
    expect(rows[0].payload.sender_first_name).toBeTruthy();
    // #4602: the calendar icon is set on the alert, as a staff message's icon is.
    expect(rows[0].payload.icon).toBe('calendar');
    // Not the Auto booking alert as well.
    await settle();
    expect(await alerts(ev, 'booking_confirmed')).toHaveLength(0);
  });

  it('raises a Staff waitlisted alert for a staff-made waiting-list entry, not the Auto one (#4602)', async () => {
    const booked = await member();
    const waiting = await member();
    const ev = await session(1);
    await book({ member_id: booked, class_session_id: ev });
    const res = await book({ member_id: waiting, class_session_id: ev, waitlist: true });
    expect(res.status).toBe(201);
    expect(res.body.status).toBe('waitlisted');

    const rows = await eventually(() => alerts(ev, 'staff_booking_waitlisted'), (r) => r.length >= 1);
    expect(rows.map((r: any) => Number(r.member_id))).toEqual([waiting]);
    expect(notificationCategory(rows[0].type)).toBe('staff');
    expect(rows[0].payload.title).toBe(activityName);
    expect(rows[0].payload.starts_at).toBeTruthy();
    expect(rows[0].payload.sender_staff_id).toBe(staffId);
    expect(rows[0].payload.icon).toBe('calendar');
    await settle();
    expect(await alerts(ev, 'waitlist_joined')).toHaveLength(0);
    const added = await alerts(ev, 'staff_booking_added');
    expect(added.map((r: any) => Number(r.member_id))).toEqual([booked]);
  });

  it('alerts nobody when the booking is refused', async () => {
    const m = await member();
    const ev = await session();
    expect((await book({ member_id: m, class_session_id: ev })).status).toBe(201);
    // A second active booking for the same member and session is refused.
    const dup = await book({ member_id: m, class_session_id: ev });
    expect(dup.status).toBeGreaterThanOrEqual(400);
    await settle();
    expect(await alerts(ev, 'staff_booking_added')).toHaveLength(1);
  });

  it('does not alert the acting user about their own member record', async () => {
    // The staff user is also a member of this gym, linked to the same account.
    // clerk_user_id is globally unique: free it from any stale row first.
    await db.query('UPDATE members SET clerk_user_id = NULL WHERE clerk_user_id = ?', [TEST_USER_ID]);
    const self = await member(TEST_USER_ID);
    const ev = await session();
    try {
      const res = await book({ member_id: self, class_session_id: ev });
      expect(res.status).toBe(201);
      expect(res.body.status).toBe('booked');
      await settle();
      expect(await alerts(ev)).toHaveLength(0);
    } finally {
      await db.query('UPDATE members SET clerk_user_id = NULL WHERE id = ?', [self]);
    }
  });

  it('does not reach another gym\'s member (tenant isolation)', async () => {
    const m = await member();
    const ev = await session();
    const res = await book({ member_id: m, class_session_id: ev }, otherGymId);
    expect(res.status).toBe(404);
    await settle();
    expect(await alerts(ev)).toHaveLength(0);
  });

  it('answers 401 without a token and writes nothing', async () => {
    const m = await member();
    const ev = await session();
    const res = await request.post('/bookings').set({ 'x-gym-id': gymId }).send({ member_id: m, class_session_id: ev });
    expect(res.status).toBe(401);
    await settle();
    expect(await alerts(ev)).toHaveLength(0);
  });
});

describe('staff removes or cancels a member\'s booking', () => {
  it('raises one Staff alert, and a repeated cancel raises no second one', async () => {
    const m = await member();
    const ev = await session();
    const added = await book({ member_id: m, class_session_id: ev });
    await eventually(() => alerts(ev, 'staff_booking_added'), (r) => r.length >= 1);

    expect((await request.delete(`/bookings/${added.body.id}`).set(headers())).status).toBe(204);
    const rows = await eventually(() => alerts(ev, 'staff_booking_cancelled'), (r) => r.length >= 1);
    expect(rows.map((r: any) => Number(r.member_id))).toEqual([m]);
    expect(notificationCategory(rows[0].type)).toBe('staff');
    expect(rows[0].payload.title).toBe(activityName);
    expect(rows[0].payload.starts_at).toBeTruthy();
    expect(rows[0].payload.sender_staff_id).toBe(staffId);
    expect(rows[0].payload.icon).toBe('calendar');

    // Already cancelled: refused, so nothing more is sent.
    const again = await request.delete(`/bookings/${added.body.id}`).set(headers());
    expect(again.status).toBe(400);
    await settle();
    expect(await alerts(ev, 'staff_booking_cancelled')).toHaveLength(1);
    expect(await alerts(ev, 'waitlist_removed')).toHaveLength(0);
  });

  it('keeps waitlist_removed for a waiting-list entry and promotion for the next in line, with no cancel alert', async () => {
    const booked = await member();
    const waiting = await member();
    const ev = await session(1);
    const b = await book({ member_id: booked, class_session_id: ev });
    const w = await book({ member_id: waiting, class_session_id: ev, waitlist: true });

    // Taking the waiting-list entry off: waitlist_removed only.
    expect((await request.delete(`/bookings/${w.body.id}`).set(headers())).status).toBe(204);
    const removed = await eventually(() => alerts(ev, 'waitlist_removed'), (r) => r.length >= 1);
    expect(removed.map((r: any) => Number(r.member_id))).toEqual([waiting]);
    await settle();
    expect(await alerts(ev, 'staff_booking_cancelled')).toHaveLength(0);

    // Cancelling the booked place promotes a new waiting member: one cancel
    // alert for the booked member, the promotion alert for the promoted one.
    const next = await member();
    await book({ member_id: next, class_session_id: ev, waitlist: true });
    expect((await request.delete(`/bookings/${b.body.id}`).set(headers())).status).toBe(204);
    const cancelled = await eventually(() => alerts(ev, 'staff_booking_cancelled'), (r) => r.length >= 1);
    expect(cancelled.map((r: any) => Number(r.member_id))).toEqual([booked]);
    const promoted = await eventually(() => alerts(ev, 'promoted_from_waitlist'), (r) => r.length >= 1);
    expect(promoted.map((r: any) => Number(r.member_id))).toEqual([next]);
    await settle();
    expect(await alerts(ev, 'staff_booking_cancelled')).toHaveLength(1);
  });

  it('does not cancel or alert across gyms (tenant isolation)', async () => {
    const m = await member();
    const ev = await session();
    const added = await book({ member_id: m, class_session_id: ev });
    const res = await request.delete(`/bookings/${added.body.id}`).set(headers(otherGymId));
    expect(res.status).toBe(404);
    await settle();
    expect(await alerts(ev, 'staff_booking_cancelled')).toHaveLength(0);
  });
});
