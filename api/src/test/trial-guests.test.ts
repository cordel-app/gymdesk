// #4877 — a Trial Guest on a future event: a place held by someone who is not a
// Member (`POST /bookings/trial-guests`). They count in the capacity of the
// Professional Service, carry their own contact details and remarks, are shown in
// the event's bookings and on Home, and leave nothing behind when removed.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DateTime } from 'luxon';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';

let gymId: string;
let otherGymId: string;
let trainerGymId: string;
let centerId: number;
let activityTypeId: number;
let service: number;
let otherService: number;
let notOffered: number;
let seq = 0;
const uniq = () => `${Date.now()}-${(seq += 1)}`;
const headers = (gym = gymId) => ({ Authorization: TEST_AUTH_HEADER, 'x-gym-id': gym });

beforeAll(async () => {
  gymId = await createTestGym('Trial Guest Gym');
  await createTestMembership(gymId, 'admin');
  otherGymId = await createTestGym('Trial Guest Other Gym');
  await createTestMembership(otherGymId, 'admin');
  trainerGymId = await createTestGym('Trial Guest Trainer Gym');
  await createTestMembership(trainerGymId, 'trainer_performance');
  ({ insertId: centerId } = await db.query('INSERT INTO centers (gym_id, name) VALUES (?, ?)', [gymId, `C-${uniq()}`]));
  ({ insertId: activityTypeId } = await db.query(
    "INSERT INTO activity_types (gym_id, name, max_capacity, waitlist_mode, status, public_event) VALUES (?, 'Trial PT', 10, 'open', 'active', 0)", [gymId]));
  const svc = async (name: string) => {
    const { insertId } = await db.query(
      "INSERT INTO professional_services (gym_id, name, is_system, system_key, max_capacity, min_participants, booking_type) VALUES (?, ?, 0, NULL, 2, 1, 'open_group')",
      [gymId, `${name}-${uniq()}`]);
    await db.query("INSERT INTO gym_professional_services (gym_id, professional_service_id, status) VALUES (?, ?, 'active')", [gymId, insertId]);
    return insertId;
  };
  service = await svc('Duo');
  otherService = await svc('Other');
  notOffered = await svc('NotOffered');
  for (const s of [service, otherService]) {
    await db.query('INSERT INTO activity_type_eligible_professional_services (gym_id, activity_type_id, professional_service_id) VALUES (?, ?, ?)',
      [gymId, activityTypeId, s]);
  }
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

async function event(opts: { startsAt?: string; status?: string; ruleId?: number } = {}): Promise<number> {
  const start = opts.startsAt ? DateTime.fromISO(opts.startsAt, { zone: 'utc' }) : DateTime.utc().plus({ hours: 48 });
  const { insertId } = await db.query(
    `INSERT INTO calendar_events (gym_id, center_id, title, activity_type_id, schedule_rule_id, starts_at, ends_at, status)
     VALUES (?, ?, 'Trial PT', ?, ?, ?, ?, ?)`,
    [gymId, centerId, activityTypeId, opts.ruleId ?? null, start.toFormat('yyyy-MM-dd HH:mm:ss'),
      start.plus({ hours: 1 }).toFormat('yyyy-MM-dd HH:mm:ss'), opts.status ?? 'scheduled']);
  return insertId;
}
async function memberWithSession(name: string, services = [service]): Promise<number> {
  const { insertId } = await db.query('INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)', [gymId, name, `tg-${uniq()}@test.com`]);
  await db.query('INSERT INTO member_centers (gym_id, member_id, center_id, is_default, assigned_at) VALUES (?, ?, ?, 1, UTC_TIMESTAMP())',
    [gymId, insertId, centerId]);
  for (const svc of services) {
    await db.query(
      `INSERT INTO professional_service_adjustments (gym_id, member_id, professional_service_id, delta, balance_before, balance_after, reason)
       VALUES (?, ?, ?, 3, 0, 3, 'test')`, [gymId, insertId, svc]);
  }
  return insertId;
}
const REMARKS = 'Knee injury\nCall before <b>class</b>';
const add = (eventId: number, body: Record<string, unknown> = {}, gym = gymId) =>
  request.post('/bookings/trial-guests').set(headers(gym)).send({
    class_session_id: eventId, professional_service_id: service, guest_name: 'Ada Guest', ...body,
  });
const list = async (eventId: number) =>
  (await request.get(`/bookings?session_id=${eventId}`).set(headers())).body as any[];
async function guestRows(eventId: number): Promise<number> {
  const { rows } = await db.query('SELECT COUNT(*) AS n FROM calendar_event_bookings WHERE calendar_event_id = ? AND member_id IS NULL', [eventId]);
  return Number((rows as any[])[0].n);
}

describe('POST /bookings/trial-guests — access and validation', () => {
  it('answers 401 without a token, 403 without write access to Members, 404 for another gym\'s event', async () => {
    const ev = await event();
    expect((await request.post('/bookings/trial-guests').set({ 'x-gym-id': gymId }).send({})).status).toBe(401);
    expect((await add(ev, {}, trainerGymId)).status).toBe(403);
    expect((await add(ev, {}, otherGymId)).status).toBe(404);
    expect(await guestRows(ev)).toBe(0);
  });

  it('refuses a malformed guest, a service the event does not offer, and an event that is not ahead', async () => {
    const ev = await event();
    for (const bad of [
      { guest_name: '   ' }, { guest_name: 7 }, { professional_service_id: null },
      { guest_email: 'nobody' }, { guest_phone: '1'.repeat(41) }, { guest_remarks: 'x'.repeat(1001) },
    ]) expect((await add(ev, bad)).status, JSON.stringify(bad)).toBe(400);
    expect((await add(ev, { professional_service_id: notOffered })).body.code).toBe('service_not_offered');
    expect((await add(ev, { professional_service_id: null })).body.code).toBe('professional_service_required');
    expect((await add(ev, { professional_service_id: 'x' })).status).toBe(400);
    const past = await event({ startsAt: DateTime.utc().minus({ minutes: 5 }).toISO()! });
    expect((await add(past)).body.code).toBe('session_started');
    expect((await add(await event({ status: 'cancelled' }))).status).toBe(400);
    expect(await guestRows(ev)).toBe(0);
  });
});

describe('a Trial Guest on an event', () => {
  it('is listed with their own details, marked as a guest, and counted', async () => {
    const ev = await event();
    const res = await add(ev, { guest_phone: '+34 600 111 222', guest_email: 'ada@example.com', guest_remarks: REMARKS });
    expect(res.status).toBe(201);
    const [row] = await list(ev);
    expect(row).toMatchObject({
      id: res.body.id, member_id: null, is_guest: 1, member_name: 'Ada Guest', status: 'booked', professional_service_id: service,
      guest_phone: '+34 600 111 222', guest_email: 'ada@example.com', guest_remarks: REMARKS,
    });
    const session = await request.get(`/class-sessions/${ev}`).set(headers());
    expect(session.body.booked_count).toBe(1);
    // Another gym never sees it.
    expect((await request.get(`/bookings/${row.id}`).set(headers(otherGymId))).status).toBe(404);
  });

  it('takes a place of the service: the last one is refused to the next guest and to a member', async () => {
    const ev = await event();
    expect((await add(ev)).status).toBe(201);
    expect((await add(ev, { guest_name: 'Second' })).status).toBe(201);
    const third = await add(ev, { guest_name: 'Third' });
    expect(third.status).toBe(409);
    expect(third.body.code).toBe('service_full');
    const m = await memberWithSession('Late Member');
    const batch = await request.post('/bookings/batch').set(headers())
      .send({ class_session_id: ev, professional_service_id: service, member_ids: [m] });
    expect(batch.body.code).toBe('capacity_exceeded');
    // #4388: the guest's service also holds the event against the other one.
    expect((await add(ev, { professional_service_id: otherService })).body.code).toBe('service_unavailable');
    expect(await guestRows(ev)).toBe(2);
  });

  it('does not overbook when two guests ask for the last place at once', async () => {
    const ev = await event();
    await add(ev);
    const results = await Promise.all([add(ev, { guest_name: 'A' }), add(ev, { guest_name: 'B' })]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
  });

  it('records attendance without touching any balance, and cannot be replaced by a member', async () => {
    const ev = await event();
    const { body: guest } = await add(ev);
    const absent = await request.post(`/bookings/${guest.id}/attendance`).set(headers()).send({ status: 'absent' });
    expect(absent.status).toBe(200);
    expect(absent.body).toMatchObject({ attendance_status: 'absent', service_consumed: 0 });
    const m = await memberWithSession('Stand-in');
    const replace = await request.post('/bookings').set(headers())
      .send({ member_id: m, class_session_id: ev, replaces_booking_id: guest.id });
    expect(replace.body.code).toBe('guest_not_replaceable');
  });
});

describe('an event that offers no Professional Service', () => {
  // A guest there takes a place of the event itself: nothing is chosen or stored.
  async function plainEvent(maxCapacity: number | null): Promise<number> {
    const start = DateTime.utc().plus({ hours: 48 });
    const { insertId: type } = await db.query(
      "INSERT INTO activity_types (gym_id, name, max_capacity, waitlist_mode, status, public_event) VALUES (?, ?, ?, 'open', 'active', 0)",
      [gymId, `Open class ${uniq()}`, maxCapacity]);
    const { insertId } = await db.query(
      `INSERT INTO calendar_events (gym_id, center_id, title, activity_type_id, starts_at, ends_at, status)
       VALUES (?, ?, 'Open class', ?, ?, ?, 'scheduled')`,
      [gymId, centerId, type, start.toFormat('yyyy-MM-dd HH:mm:ss'), start.plus({ hours: 1 }).toFormat('yyyy-MM-dd HH:mm:ss')]);
    return insertId;
  }

  it('takes a guest without a service, up to the capacity of the event', async () => {
    const ev = await plainEvent(1);
    const res = await add(ev, { professional_service_id: null, guest_remarks: REMARKS });
    expect(res.status).toBe(201);
    expect(await list(ev)).toMatchObject([{ is_guest: 1, member_name: 'Ada Guest', professional_service_id: null, guest_remarks: REMARKS }]);
    const second = await add(ev, { professional_service_id: undefined, guest_name: 'Second' });
    expect(second.status).toBe(409);
    expect(second.body.code).toBe('session_full');
    // Removing the guest gives the place back.
    expect((await request.delete(`/bookings/${res.body.id}`).set(headers())).status).toBe(204);
    expect((await add(ev, { professional_service_id: null })).status).toBe(201);
  });

  it('still refuses a service the event does not offer', async () => {
    expect((await add(await plainEvent(5))).body.code).toBe('service_not_offered');
  });
});

describe('removing a Trial Guest', () => {
  it('deletes the row and its details, leaves the others alone and promotes the waiting list', async () => {
    const ev = await event();
    const { body: first } = await add(ev, { guest_remarks: 'gone with me' });
    const { body: second } = await add(ev, { guest_name: 'Stays', guest_remarks: 'still here' });
    const m = await memberWithSession('Queued');
    const queued = await request.post('/bookings').set(headers())
      .send({ member_id: m, class_session_id: ev, professional_service_id: service, waitlist: true });
    expect(queued.status).toBe(201);

    expect((await request.delete(`/bookings/${first.id}`).set(headers())).status).toBe(204);
    const { rows } = await db.query('SELECT id FROM calendar_event_bookings WHERE id = ?', [first.id]);
    expect(rows).toHaveLength(0);
    const left = await list(ev);
    expect(left.find((b) => b.id === second.id)).toMatchObject({ guest_remarks: 'still here', status: 'booked' });
    expect(left.find((b) => b.member_id === m)?.status).toBe('booked');
    // The audit row says it happened, without saying who it was.
    const { rows: audit } = await db.query(
      "SELECT * FROM audit_logs WHERE gym_id = ? AND entity_id = ? AND action IN ('add_trial_guest','remove_trial_guest')", [gymId, String(ev)]);
    expect(JSON.stringify(audit)).not.toMatch(/gone with me|Ada Guest/);
  });

  it('goes with the event when it is cancelled', async () => {
    const ev = await event();
    await add(ev);
    const res = await request.post(`/class-sessions/${ev}/cancel`).set(headers()).send({ cancellation_reason: 'Trainer ill' });
    expect(res.status).toBe(204);
    expect(await guestRows(ev)).toBe(0);
    expect((await request.post(`/class-sessions/${ev}/reactivate`).set(headers()).send({})).status).toBe(200);
  });
});

describe('later bookings reuse the service of the first one', () => {
  const book = (memberId: number, eventId: number, extra: Record<string, unknown> = {}) =>
    request.post('/bookings').set(headers()).send({ member_id: memberId, class_session_id: eventId, ...extra });

  it('asks for the service on the first booking only, and again once nobody is left', async () => {
    const ev = await event();
    const first = await memberWithSession('First', [service, otherService]);
    const asked = await book(first, ev);
    expect(asked.status).toBe(400);
    expect(asked.body.code).toBe('professional_service_selection_required');
    const b1 = await book(first, ev, { professional_service_id: otherService });
    expect(b1.body).toMatchObject({ status: 'booked', professional_service_id: otherService });

    const second = await memberWithSession('Second', [service, otherService]);
    const b2 = await book(second, ev);
    expect(b2.body).toMatchObject({ status: 'booked', professional_service_id: otherService });

    // Still fixed while one of them stays.
    await request.delete(`/bookings/${b1.body.id}`).set(headers());
    const third = await memberWithSession('Third', [service, otherService]);
    const b3 = await book(third, ev);
    expect(b3.body).toMatchObject({ status: 'booked', professional_service_id: otherService });

    for (const id of [b2.body.id, b3.body.id]) await request.delete(`/bookings/${id}`).set(headers());
    expect((await book(third, ev)).body.code).toBe('professional_service_selection_required');
    expect((await book(third, ev, { professional_service_id: service })).body)
      .toMatchObject({ status: 'booked', professional_service_id: service });
  });

  it('a trial guest fixes it for the members after them, and releases it when removed', async () => {
    const ev = await event();
    const { body: guest } = await add(ev);
    const m = await memberWithSession('After guest', [service, otherService]);
    const b = await book(m, ev);
    expect(b.body).toMatchObject({ status: 'booked', professional_service_id: service });
    await request.delete(`/bookings/${b.body.id}`).set(headers());
    await request.delete(`/bookings/${guest.id}`).set(headers());
    expect((await add(ev, { professional_service_id: otherService })).status).toBe(201);
  });

  it('names only that service when a member without sessions needs staff to confirm', async () => {
    const ev = await event();
    await add(ev);
    const m = await memberWithSession('No sessions', []);
    const refused = await book(m, ev);
    expect(refused.body.code).toBe('professional_service_required');
    expect(refused.body.professional_services.map((x: any) => Number(x.id))).toEqual([service]);
    expect((await book(m, ev, { override_eligibility: true })).body)
      .toMatchObject({ status: 'booked', professional_service_id: service });
  });

  it('leaves a waiting-list entry free to name another service', async () => {
    const ev = await event();
    await add(ev);
    const m = await memberWithSession('Waits', [service, otherService]);
    expect((await book(m, ev, { waitlist: true })).body.code).toBe('professional_service_selection_required');
    expect((await book(m, ev, { waitlist: true, professional_service_id: otherService })).body)
      .toMatchObject({ status: 'waitlisted', professional_service_id: otherService });
  });
});

describe('a schedule rule with a guest-only occurrence', () => {
  it('asks before removing it, then removes the guest with it', async () => {
    const { insertId: ruleId } = await db.query(
      `INSERT INTO activity_type_schedule_rules (gym_id, activity_type_id, type, start_date, weekdays, start_time, end_time)
       VALUES (?, ?, 'weekly', CURDATE(), '[1]', '10:00:00', '11:00:00')`, [gymId, activityTypeId]);
    const ev = await event({ ruleId });
    await add(ev);
    const url = `/activity-types/${activityTypeId}/schedule-rules/${ruleId}`;
    const asked = await request.delete(url).set(headers());
    expect(asked.status).toBe(409);
    expect(asked.body.member_count).toBe(1);
    expect(await guestRows(ev)).toBe(1);
    expect((await request.delete(`${url}?confirm_cancel_booked=true`).set(headers())).status).toBe(204);
    expect(await guestRows(ev)).toBe(0);
  });
});

describe('GET /dashboard/home', () => {
  it('shows the guest and their remarks on today\'s class only while they are booked', async () => {
    const ev = await event();
    await request.post('/bookings/batch').set(headers())
      .send({ class_session_id: ev, professional_service_id: service, member_ids: [await memberWithSession('Regular')] });
    const { body: guest } = await add(ev, { guest_remarks: REMARKS });
    // Booked ahead, and now it is the day: Home lists the gym's current day.
    await db.query('UPDATE calendar_events SET starts_at = UTC_TIMESTAMP(), ends_at = DATE_ADD(UTC_TIMESTAMP(), INTERVAL 1 HOUR) WHERE id = ?', [ev]);
    const home = async () => (await request.get('/dashboard/home').set(headers())).body.classes.find((c: any) => c.id === ev);

    const shown = await home();
    expect(shown.booked_count).toBe(2);
    expect(shown.attendees.find((a: any) => a.is_guest)).toMatchObject({ booking_id: guest.id, member_id: null, name: 'Ada Guest', remarks: REMARKS });
    expect(shown.attendees.find((a: any) => a.name === 'Regular')).toMatchObject({ is_guest: false, remarks: null });

    await request.delete(`/bookings/${guest.id}`).set(headers());
    expect((await home()).attendees.map((a: any) => a.name)).toEqual(['Regular']);
  });
});
