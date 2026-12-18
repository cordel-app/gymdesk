// #4542 stage 1 — staff save a Professional Services selection on a Calendar
// Event in one request (`POST /bookings/batch`): the service first, a Family Only
// service books members of one family, the capacity question is asked before
// anything is written, a balance never goes negative, and the Members App hears
// of it only after the save commits.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, eventually, request } from './helpers';

let gymId: string;
let otherGymId: string;
let centerId: number;
let spaceId: number;
let activityTypeId: number;
let familyService: number;
let openService: number;
let otherService: number;
let seq = 0;
const uniq = () => `${Date.now()}-${(seq += 1)}`;
const headers = (gym = gymId) => ({ Authorization: TEST_AUTH_HEADER, 'x-gym-id': gym });

beforeAll(async () => {
  gymId = await createTestGym('Participant Save Gym');
  await createTestMembership(gymId, 'admin');
  otherGymId = await createTestGym('Participant Save Other Gym');
  await createTestMembership(otherGymId, 'admin');
  ({ insertId: centerId } = await db.query('INSERT INTO centers (gym_id, name) VALUES (?, ?)', [gymId, `C-${uniq()}`]));
  ({ insertId: spaceId } = await db.query(
    "INSERT INTO spaces (gym_id, name, capacity, status, center_id) VALUES (?, 'Small Room', 3, 'active', ?)", [gymId, centerId]));
  ({ insertId: activityTypeId } = await db.query(
    "INSERT INTO activity_types (gym_id, name, max_capacity, status, public_event) VALUES (?, 'PT Session', 10, 'active', 0)", [gymId]));
  ({ insertId: familyService } = await db.query(
    "INSERT INTO professional_services (gym_id, name, is_system, system_key, max_capacity, min_participants, booking_type) VALUES (?, ?, 0, NULL, 2, 1, 'family_only')",
    [gymId, `Fam-${uniq()}`]));
  ({ insertId: openService } = await db.query(
    "INSERT INTO professional_services (gym_id, name, is_system, system_key, max_capacity, min_participants, booking_type) VALUES (?, ?, 0, NULL, 2, 1, 'open_group')",
    [gymId, `Open-${uniq()}`]));
  ({ insertId: otherService } = await db.query(
    "INSERT INTO professional_services (gym_id, name, is_system, system_key, max_capacity, min_participants, booking_type) VALUES (?, ?, 0, NULL, 5, 1, 'open_group')",
    [gymId, `NotOffered-${uniq()}`]));
  for (const s of [familyService, openService, otherService]) {
    await db.query("INSERT INTO gym_professional_services (gym_id, professional_service_id, status) VALUES (?, ?, 'active')", [gymId, s]);
  }
  for (const s of [familyService, openService]) {
    await db.query('INSERT INTO activity_type_eligible_professional_services (gym_id, activity_type_id, professional_service_id) VALUES (?, ?, ?)',
      [gymId, activityTypeId, s]);
  }
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

async function member(name: string): Promise<number> {
  const { insertId } = await db.query(
    'INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)', [gymId, name, `ps-${uniq()}@test.com`]);
  await db.query('INSERT INTO member_centers (gym_id, member_id, center_id, is_default, assigned_at) VALUES (?, ?, ?, 1, UTC_TIMESTAMP())',
    [gymId, insertId, centerId]);
  return insertId;
}
async function family(owner: number, others: number[]) {
  const { insertId } = await db.query('INSERT INTO families (gym_id, name) VALUES (?, ?)', [gymId, `F-${uniq()}`]);
  await db.query('INSERT INTO family_members (gym_id, family_id, member_id, is_owner) VALUES (?, ?, ?, 1)', [gymId, insertId, owner]);
  for (const m of others) {
    await db.query('INSERT INTO family_members (gym_id, family_id, member_id, is_owner) VALUES (?, ?, ?, 0)', [gymId, insertId, m]);
  }
}
async function grant(memberId: number, serviceId: number, sessions: number) {
  await db.query(
    `INSERT INTO professional_service_adjustments (gym_id, member_id, professional_service_id, delta, balance_before, balance_after, reason)
     VALUES (?, ?, ?, ?, 0, ?, 'test')`, [gymId, memberId, serviceId, sessions, sessions]);
}
async function event(opts: { space?: boolean; capacity?: number } = {}): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO calendar_events (gym_id, center_id, title, activity_type_id, space_id, starts_at, ends_at, capacity, status)
     VALUES (?, ?, 'PT Session', ?, ?, DATE_ADD(UTC_TIMESTAMP(), INTERVAL 48 HOUR), DATE_ADD(UTC_TIMESTAMP(), INTERVAL 49 HOUR), ?, 'scheduled')`,
    [gymId, centerId, activityTypeId, opts.space ? spaceId : null, opts.capacity ?? 10]);
  return insertId;
}
const save = (body: Record<string, unknown>, gym = gymId) => request.post('/bookings/batch').set(headers(gym)).send(body);
async function booked(eventId: number) {
  const { rows } = await db.query(
    "SELECT member_id, booked_by_member_id, professional_service_id FROM calendar_event_bookings WHERE calendar_event_id = ? AND status = 'booked' ORDER BY member_id",
    [eventId]);
  return rows as any[];
}
async function liveReservations(eventId: number) {
  const { rows } = await db.query(
    "SELECT COUNT(*) AS n FROM professional_service_reservations WHERE calendar_event_id = ? AND status = 'reserved'", [eventId]);
  return Number((rows as any[])[0].n);
}
async function confirmations(eventId: number) {
  const { rows } = await db.query(
    "SELECT member_id FROM member_notifications WHERE gym_id = ? AND type = 'staff_booking_added' AND entity_id = ? ORDER BY member_id",
    [gymId, eventId]);
  return (rows as any[]).map((r) => Number(r.member_id));
}

describe('POST /bookings/batch — access', () => {
  it('answers 401 without a token', async () => {
    const res = await request.post('/bookings/batch').set({ 'x-gym-id': gymId }).send({});
    expect(res.status).toBe(401);
  });

  it('does not reach another gym\'s event (tenant isolation)', async () => {
    const m = await member('Iso');
    await grant(m, openService, 2);
    const ev = await event();
    const res = await save({ class_session_id: ev, professional_service_id: openService, member_ids: [m] }, otherGymId);
    expect([403, 404]).toContain(res.status);
    expect(await booked(ev)).toHaveLength(0);
  });

  it('requires the Professional Service first and one the event offers', async () => {
    const m = await member('Order');
    const ev = await event();
    const noService = await save({ class_session_id: ev, member_ids: [m] });
    expect(noService.status).toBe(400);
    const notOffered = await save({ class_session_id: ev, professional_service_id: otherService, member_ids: [m] });
    expect(notOffered.status).toBe(400);
    expect(notOffered.body.code).toBe('service_not_offered');
  });
});

describe('POST /bookings/batch — Family Only', () => {
  it('books the selected family members in one save, sharing one unit, and notifies them after it', async () => {
    const parent = await member('Parent');
    const kid = await member('Kid');
    await family(parent, [kid]);
    await grant(parent, familyService, 1);
    const ev = await event();

    const res = await save({ class_session_id: ev, professional_service_id: familyService, member_ids: [parent, kid] });
    expect(res.status).toBe(201);
    expect(res.body.booking_ids).toHaveLength(2);
    const rows = await booked(ev);
    expect(rows.map((r) => r.member_id)).toEqual([parent, kid].sort((a, b) => a - b));
    expect(rows.every((r) => r.booked_by_member_id === parent && r.professional_service_id === familyService)).toBe(true);
    // One unit held for the family (Sharing Type `family`, the default).
    const { rows: units } = await db.query(
      "SELECT COUNT(DISTINCT source_kind, source_reference_id) AS n FROM professional_service_reservations WHERE calendar_event_id = ? AND status = 'reserved'", [ev]);
    expect(Number((units as any[])[0].n)).toBe(1);
    const notified = await eventually(() => confirmations(ev), (ids) => ids.length === 2);
    expect(notified).toEqual([parent, kid].sort((a, b) => a - b));
  });

  it('refuses a member outside the family and writes nothing', async () => {
    const parent = await member('Parent2');
    const stranger = await member('Stranger');
    await family(parent, []);
    await grant(parent, familyService, 2);
    await grant(stranger, familyService, 2);
    const ev = await event();
    const res = await save({ class_session_id: ev, professional_service_id: familyService, member_ids: [parent, stranger] });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('participant_not_in_family');
    expect(res.body.member_ids).toEqual([stranger]);
    expect(await booked(ev)).toHaveLength(0);
  });

  it('asks before saving past the service\'s capacity, and saves once confirmed', async () => {
    const parent = await member('Big Parent');
    const a = await member('Kid A');
    const b = await member('Kid B');
    await family(parent, [a, b]);
    await grant(parent, familyService, 1);
    const ev = await event();
    const body = { class_session_id: ev, professional_service_id: familyService, member_ids: [parent, a, b] };

    const asked = await save(body);
    expect(asked.status).toBe(409);
    expect(asked.body.code).toBe('capacity_exceeded');
    expect(asked.body.limits).toEqual([
      expect.objectContaining({ kind: 'service', id: familyService, current: 3, capacity: 2, reason: 'above_maximum' }),
    ]);
    // Continue editing: nothing was booked, reserved or announced.
    expect(await booked(ev)).toHaveLength(0);
    expect(await liveReservations(ev)).toBe(0);
    expect(await confirmations(ev)).toEqual([]);

    const confirmed = await save({ ...body, confirm_over_capacity: true });
    expect(confirmed.status).toBe(201);
    expect(confirmed.body.over_capacity).toBe(true);
    expect(await booked(ev)).toHaveLength(3);
  });
});

describe('POST /bookings/batch — Open', () => {
  // #4622: the Activity's (here the occurrence's) capacity of 1 is no limit of a
  // 2-place service; the staff Save asks nothing and books both.
  it("fills the service's places whatever the Activity's capacity", async () => {
    const ids: number[] = [];
    for (const n of ['C1', 'C2']) {
      const m = await member(n);
      await grant(m, openService, 1);
      ids.push(m);
    }
    const ev = await event({ capacity: 1 });
    const res = await save({ class_session_id: ev, professional_service_id: openService, member_ids: ids });
    expect(res.status).toBe(201);
    expect(res.body.over_capacity).toBe(false);
    expect(await booked(ev)).toHaveLength(2);
  });

  it('names both limits when the service and the Space are exceeded', async () => {
    const ids: number[] = [];
    for (const n of ['O1', 'O2', 'O3', 'O4']) {
      const m = await member(n);
      await grant(m, openService, 1);
      ids.push(m);
    }
    const ev = await event({ space: true });
    const res = await save({ class_session_id: ev, professional_service_id: openService, member_ids: ids });
    expect(res.status).toBe(409);
    expect(res.body.limits.map((l: any) => [l.kind, l.current, l.capacity])).toEqual([
      ['service', 4, 2],
      ['space', 4, 3],
    ]);
    expect(res.body.limits[1]).toMatchObject({ id: spaceId, name: 'Small Room' });
    expect(await booked(ev)).toHaveLength(0);
  });

  it('refuses a member without the service and rolls the whole save back', async () => {
    const holder = await member('Holder');
    const without = await member('Without');
    await grant(holder, openService, 1);
    const ev = await event();
    const res = await save({ class_session_id: ev, professional_service_id: openService, member_ids: [holder, without] });
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.body.member_ids).toEqual([without]);
    expect(await booked(ev)).toHaveLength(0);
    expect(await liveReservations(ev)).toBe(0);
    expect(await confirmations(ev)).toEqual([]);
  });

  it('never books past the balance, not even with the capacity confirmed', async () => {
    const m = await member('One Unit');
    await grant(m, openService, 1);
    const first = await event();
    const second = await event();
    expect((await save({ class_session_id: first, professional_service_id: openService, member_ids: [m] })).status).toBe(201);
    const res = await save({ class_session_id: second, professional_service_id: openService, member_ids: [m], confirm_over_capacity: true });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('no_available_balance');
    expect(await booked(second)).toHaveLength(0);
  });

  it('lets only one of two concurrent saves take the last unit', async () => {
    const m = await member('Racer');
    await grant(m, openService, 1);
    const a = await event();
    const b = await event();
    const [ra, rb] = await Promise.all([
      save({ class_session_id: a, professional_service_id: openService, member_ids: [m] }),
      save({ class_session_id: b, professional_service_id: openService, member_ids: [m] }),
    ]);
    expect([ra.status, rb.status].sort()).toEqual([201, 409]);
    const { rows } = await db.query(
      "SELECT COUNT(*) AS n FROM professional_service_reservations WHERE member_id = ? AND status = 'reserved'", [m]);
    expect(Number((rows as any[])[0].n)).toBe(1);
  });

  it('refuses a member already on the event', async () => {
    const m = await member('Twice');
    await grant(m, openService, 2);
    const ev = await event();
    expect((await save({ class_session_id: ev, professional_service_id: openService, member_ids: [m] })).status).toBe(201);
    const again = await save({ class_session_id: ev, professional_service_id: openService, member_ids: [m] });
    expect(again.status).toBe(409);
    expect(again.body.code).toBe('already_booked');
  });
});
