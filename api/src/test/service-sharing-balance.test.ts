// #4493 stage 2 — the balance follows the Professional Service's Sharing Type.
// A `family_only` service whose Sharing Type is `family` reserves and spends one
// unit per family per occurrence, also when each family member holds their own
// recurring-slot booking (the Recurring Bookings path); `individual` reserves and
// spends one per participant; an `open_group` service counts every participant.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { DateTime } from 'luxon';
import { verifyToken } from '@clerk/backend';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestFamily, createTestGym, createTestMembership, request } from './helpers';

let gymId: string;
let otherGymId: string;
let seq = 0;
const uniq = () => `${Date.now()}-${(seq += 1)}-${Math.random().toString(36).slice(2, 6)}`;
const SQL = 'yyyy-MM-dd HH:mm:ss';
const headers = (gym = gymId) => ({ Authorization: TEST_AUTH_HEADER, 'x-gym-id': gym });

beforeAll(async () => {
  gymId = await createTestGym(`Sharing Balance ${uniq()}`);
  await createTestMembership(gymId, 'admin');
  await db.query('UPDATE gyms SET timezone = ? WHERE id = ?', ['UTC', gymId]);
  otherGymId = await createTestGym(`Sharing Balance Other ${uniq()}`);
  await createTestMembership(otherGymId, 'admin');
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

async function member(clerkId: string | null = null): Promise<number> {
  if (clerkId) await createTestMembership(gymId, 'member', clerkId);
  const { insertId } = await db.query('INSERT INTO members (gym_id, name, email, clerk_user_id) VALUES (?, ?, ?, ?)',
    [gymId, `M ${uniq()}`, `sb-${uniq()}@test.com`, clerkId]);
  return insertId;
}

async function grant(memberId: number, serviceId: number, sessions: number) {
  await db.query(
    `INSERT INTO professional_service_adjustments (gym_id, member_id, professional_service_id, delta, balance_before, balance_after, reason)
     VALUES (?, ?, ?, ?, 0, ?, 'test')`, [gymId, memberId, serviceId, sessions, sessions]);
}

/** A service, its activity and one occurrence two days ahead (inside the booking horizon). */
async function service(bookingType: 'family_only' | 'open_group', sharingType: 'family' | 'individual') {
  const { insertId: serviceId } = await db.query(
    `INSERT INTO professional_services (gym_id, name, is_system, system_key, max_capacity, min_participants, booking_type, sharing_type)
     VALUES (?, ?, 0, NULL, 5, 1, ?, ?)`, [gymId, `Svc ${uniq()}`, bookingType, sharingType]);
  await db.query("INSERT INTO gym_professional_services (gym_id, professional_service_id, status) VALUES (?, ?, 'active')", [gymId, serviceId]);
  const { insertId: activityId } = await db.query(
    "INSERT INTO activity_types (gym_id, name, max_capacity, public_event, status) VALUES (?, ?, 5, 0, 'active')", [gymId, `Act ${uniq()}`]);
  await db.query('INSERT INTO activity_type_eligible_professional_services (gym_id, activity_type_id, professional_service_id) VALUES (?, ?, ?)',
    [gymId, activityId, serviceId]);
  const start = DateTime.utc().plus({ days: 2 }).set({ hour: 10, minute: 0, second: 0, millisecond: 0 });
  const { insertId: eventId } = await db.query(
    `INSERT INTO calendar_events (gym_id, title, activity_type_id, professional_service_id, capacity, starts_at, ends_at, status)
     VALUES (?, ?, ?, ?, NULL, ?, ?, 'scheduled')`,
    [gymId, `Occ ${uniq()}`, activityId, serviceId, start.toFormat(SQL), start.plus({ hours: 1 }).toFormat(SQL)]);
  return { serviceId, eventId, weekday: start.weekday };
}

async function slotOf(memberId: number, weekday: number, serviceId: number) {
  const res = await request.get(`/members/${memberId}/personal-training-slots`).set(headers());
  expect(res.status).toBe(200);
  const s = res.body.days.find((d: any) => d.weekday === weekday).slots.find((x: any) => x.professional_service_id === serviceId);
  return {
    weekday: s.weekday, start_time: s.start_time, end_time: s.end_time,
    activity_type_id: s.activity_type_id, professional_service_id: s.professional_service_id, center_id: s.center_id ?? null,
  };
}

/** The Recurring Bookings path: each family member gets their own slot booking. */
async function bookFamilySlot(owner: number, memberIds: number[], svc: { serviceId: number; weekday: number }) {
  const res = await request.post(`/members/${owner}/personal-training-slots/book-family`).set(headers())
    .send({ member_ids: memberIds, slots: [await slotOf(owner, svc.weekday, svc.serviceId)] });
  expect(res.status).toBe(200);
  return res;
}

async function wallet(memberId: number, serviceId: number) {
  const res = await request.get(`/members/${memberId}/professional-services/wallet`).set(headers());
  expect(res.status).toBe(200);
  const row = res.body.find((r: any) => r.professional_service_id === serviceId);
  return { total: row.total_items, booked: row.booked_items, available: row.available_items };
}

async function bookingIds(eventId: number): Promise<number[]> {
  const { rows } = await db.query(
    "SELECT id FROM calendar_event_bookings WHERE gym_id = ? AND calendar_event_id = ? AND status = 'booked' ORDER BY id", [gymId, eventId]);
  return (rows as any[]).map((r) => Number(r.id));
}

async function spentOn(eventId: number): Promise<number> {
  const { rows } = await db.query(
    'SELECT COUNT(*) AS n FROM professional_service_consumptions WHERE gym_id = ? AND calendar_event_id = ? AND returned_at IS NULL',
    [gymId, eventId]);
  return Number((rows as any[])[0].n);
}

async function attendAll(eventId: number) {
  for (const id of await bookingIds(eventId)) {
    const res = await request.post(`/bookings/${id}/attendance`).set(headers()).send({ status: 'present' });
    expect(res.status).toBe(200);
  }
}

describe('Recurring Bookings: Sharing Type family', () => {
  it('reserves one unit for the family members booked on one occurrence, and spends one when they attend', async () => {
    const a = await member(); const b = await member(); const c = await member();
    await createTestFamily(gymId, a, [b, c]);
    const svc = await service('family_only', 'family');
    await grant(a, svc.serviceId, 5);

    const res = await bookFamilySlot(a, [a, b, c], svc);
    expect(res.body.created).toBe(3);
    expect(await bookingIds(svc.eventId)).toHaveLength(3);
    // Every family member reads the same family balance: one unit held, not three.
    for (const m of [a, b, c]) expect(await wallet(m, svc.serviceId)).toEqual({ total: 5, booked: 1, available: 4 });

    await attendAll(svc.eventId);
    expect(await spentOn(svc.eventId)).toBe(1);
    expect(await wallet(a, svc.serviceId)).toEqual({ total: 4, booked: 0, available: 4 });
  });

  it('books the whole family on one available unit', async () => {
    const a = await member(); const b = await member();
    await createTestFamily(gymId, a, [b]);
    const svc = await service('family_only', 'family');
    await grant(a, svc.serviceId, 1);

    const res = await bookFamilySlot(a, [a, b], svc);
    expect(res.body.created).toBe(2);
    expect(res.body.failed).toBe(0);
    expect(await wallet(b, svc.serviceId)).toEqual({ total: 1, booked: 1, available: 0 });
  });

  it('keeps the unit held for the others when one family member cancels', async () => {
    const a = await member(); const b = await member();
    await createTestFamily(gymId, a, [b]);
    const svc = await service('family_only', 'family');
    await grant(a, svc.serviceId, 3);
    await bookFamilySlot(a, [a, b], svc);

    const [first] = await bookingIds(svc.eventId);
    const del = await request.delete(`/bookings/${first}`).set(headers());
    expect(del.status).toBeLessThan(300);
    expect(await bookingIds(svc.eventId)).toHaveLength(1);
    expect(await wallet(a, svc.serviceId)).toEqual({ total: 3, booked: 1, available: 2 });

    await attendAll(svc.eventId);
    expect(await spentOn(svc.eventId)).toBe(1);
    expect(await wallet(a, svc.serviceId)).toEqual({ total: 2, booked: 0, available: 2 });
  });
});

describe('Recurring Bookings: Sharing Type individual', () => {
  it('reserves and spends one unit per participant', async () => {
    const a = await member(); const b = await member();
    await createTestFamily(gymId, a, [b]);
    const svc = await service('family_only', 'individual');
    await grant(a, svc.serviceId, 5);

    const res = await bookFamilySlot(a, [a, b], svc);
    expect(res.body.created).toBe(2);
    expect(await wallet(a, svc.serviceId)).toEqual({ total: 5, booked: 2, available: 3 });

    await attendAll(svc.eventId);
    expect(await spentOn(svc.eventId)).toBe(2);
    expect(await wallet(b, svc.serviceId)).toEqual({ total: 3, booked: 0, available: 3 });
  });
});

describe('an open_group service', () => {
  it('counts every participant whatever its Sharing Type', async () => {
    const a = await member(); const b = await member();
    await createTestFamily(gymId, a, [b]);
    const svc = await service('open_group', 'family');
    await grant(a, svc.serviceId, 5);

    await bookFamilySlot(a, [a, b], svc);
    expect(await wallet(a, svc.serviceId)).toEqual({ total: 5, booked: 2, available: 3 });
    await attendAll(svc.eventId);
    expect(await spentOn(svc.eventId)).toBe(2);
  });
});

describe('Members App family booking (POST /me/bookings)', () => {
  const bookAs = (clerkId: string, body: Record<string, unknown>) => {
    vi.mocked(verifyToken).mockResolvedValueOnce({ sub: clerkId } as any);
    return request.post('/me/bookings').set(headers()).send(body);
  };

  it('Sharing Type individual reserves one unit per attending family member', async () => {
    const clerk = `sb-${uniq()}`;
    const me = await member(clerk); const kid = await member();
    await createTestFamily(gymId, me, [kid]);
    const svc = await service('family_only', 'individual');
    await grant(me, svc.serviceId, 5);

    const res = await bookAs(clerk, { class_session_id: svc.eventId, professional_service_id: svc.serviceId, participant_member_ids: [kid] });
    expect(res.status).toBe(201);
    expect(await wallet(me, svc.serviceId)).toEqual({ total: 5, booked: 2, available: 3 });
  });

  it('Sharing Type individual refuses the family booking, booking nothing, when the family holds fewer units than participants', async () => {
    const clerk = `sb-${uniq()}`;
    const me = await member(clerk); const kid = await member();
    await createTestFamily(gymId, me, [kid]);
    const svc = await service('family_only', 'individual');
    await grant(me, svc.serviceId, 1);

    const res = await bookAs(clerk, { class_session_id: svc.eventId, professional_service_id: svc.serviceId, participant_member_ids: [kid] });
    expect(res.status).toBe(409);
    expect(await bookingIds(svc.eventId)).toHaveLength(0);
    expect(await wallet(me, svc.serviceId)).toEqual({ total: 1, booked: 0, available: 1 });
  });

  it('Sharing Type family keeps the one unit per family booking (#2902)', async () => {
    const clerk = `sb-${uniq()}`;
    const me = await member(clerk); const kid = await member();
    await createTestFamily(gymId, me, [kid]);
    const svc = await service('family_only', 'family');
    await grant(me, svc.serviceId, 1);

    const res = await bookAs(clerk, { class_session_id: svc.eventId, professional_service_id: svc.serviceId, participant_member_ids: [kid] });
    expect(res.status).toBe(201);
    expect(await wallet(me, svc.serviceId)).toEqual({ total: 1, booked: 1, available: 0 });
  });
});

describe('tenant isolation', () => {
  it('another gym cannot read the family wallet', async () => {
    const a = await member();
    const res = await request.get(`/members/${a}/professional-services/wallet`).set(headers(otherGymId));
    expect(res.status).toBe(404);
  });
});
