// #4388 — the Professional Services of one Calendar event are mutually
// exclusive: while one service holds a place, another may only wait on the list,
// and it is promoted only once every place of the occupying service is released.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import { cleanupTestGyms, createTestGym, createTestMembership, request, TEST_AUTH_HEADER } from './helpers';

let gymId: string;
let centerId: number;
let activityId: number;
let closedActivityId: number;
let duo: number;
let individual: number;

const uniq = () => `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
const headers = () => ({ Authorization: TEST_AUTH_HEADER, 'x-gym-id': gymId });

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

async function createService(name: string, maxCapacity: number): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO professional_services (gym_id, name, is_system, system_key, max_capacity) VALUES (?, ?, 0, NULL, ?)`,
    [gymId, `${name} ${uniq()}`, maxCapacity],
  );
  await db.query(
    `INSERT INTO gym_professional_services (gym_id, professional_service_id, status) VALUES (?, ?, 'active')`,
    [gymId, insertId],
  );
  return insertId;
}
async function createMember(): Promise<number> {
  const { insertId } = await db.query(`INSERT INTO members (gym_id, name, email) VALUES (?, 'Excl Member', ?)`, [gymId, `ex-${uniq()}@test.com`]);
  await db.query(
    `INSERT INTO member_centers (gym_id, member_id, center_id, is_default, assigned_at) VALUES (?, ?, ?, 1, UTC_TIMESTAMP())`,
    [gymId, insertId, centerId],
  );
  return insertId;
}
async function createActivity(waitlistMode: string): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO activity_types (gym_id, name, max_capacity, status, waitlist_mode, public_event) VALUES (?, ?, 10, 'active', ?, 0)`,
    [gymId, `Excl Activity ${uniq()}`, waitlistMode],
  );
  const res = await request.put(`/activity-types/${insertId}/eligible-professional-services`).set(headers())
    .send({ professional_service_ids: [duo, individual] });
  expect(res.status).toBe(204);
  return insertId;
}
async function createSession(activity = activityId): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO calendar_events (gym_id, center_id, title, activity_type_id, starts_at, ends_at, capacity, status)
     VALUES (?, ?, 'Excl Class', ?, DATE_ADD(UTC_TIMESTAMP(), INTERVAL 48 HOUR), DATE_ADD(UTC_TIMESTAMP(), INTERVAL 49 HOUR), 10, 'scheduled')`,
    [gymId, centerId, activity],
  );
  return insertId;
}
const book = (memberId: number, sessionId: number, serviceId: number, extra: Record<string, unknown> = {}) =>
  request.post('/bookings').set(headers()).send({
    member_id: memberId, class_session_id: sessionId, professional_service_id: serviceId, override_eligibility: true, ...extra,
  });
const row = async (id: number) =>
  (await db.query('SELECT status, professional_service_id FROM calendar_event_bookings WHERE id = ?', [id])).rows[0];
const cancel = async (id: number) => {
  const res = await request.delete(`/bookings/${id}`).set(headers());
  expect(res.status).toBeLessThan(300);
};

beforeAll(async () => {
  gymId = await createTestGym('Excl Gym');
  await createTestMembership(gymId, 'admin');
  centerId = (await db.query('INSERT INTO centers (gym_id, name) VALUES (?, ?)', [gymId, `C-${uniq()}`])).insertId;
  duo = await createService('Duo PT', 2);
  individual = await createService('Individual PT', 1);
  activityId = await createActivity('open');
  closedActivityId = await createActivity('disabled');
});

describe('mutually exclusive Professional Services on one event', () => {
  it('Duo → Individual: waits until every Duo place is released, then promotes as Individual', async () => {
    const s = await createSession();
    const [d1, d2, i1] = [await createMember(), await createMember(), await createMember()];
    const b1 = await book(d1, s, duo);
    const b2 = await book(d2, s, duo);
    expect([b1.body.status, b2.body.status]).toEqual(['booked', 'booked']);

    const wi = await book(i1, s, individual);
    expect(wi.status).toBe(201);
    expect(wi.body.status).toBe('waitlisted');
    expect((await row(wi.body.id)).professional_service_id).toBe(individual);

    await cancel(b1.body.id); // a partially vacated Duo still occupies the event
    expect((await row(wi.body.id)).status).toBe('waitlisted');

    await cancel(b2.body.id);
    expect(await row(wi.body.id)).toMatchObject({ status: 'booked', professional_service_id: individual });
  });

  it('Individual → Duo: an occupied Individual event takes no direct Duo booking', async () => {
    const s = await createSession();
    const [i1, d1] = [await createMember(), await createMember()];
    const bi = await book(i1, s, individual);
    expect(bi.body.status).toBe('booked');
    const wd = await book(d1, s, duo);
    expect(wd.body.status).toBe('waitlisted');
    await cancel(bi.body.id);
    expect(await row(wd.body.id)).toMatchObject({ status: 'booked', professional_service_id: duo });
  });

  it('a same-service request takes the free place even with another service waiting ahead of it', async () => {
    const s = await createSession();
    const [d1, i1, d2] = [await createMember(), await createMember(), await createMember()];
    const b1 = await book(d1, s, duo);
    const wi = await book(i1, s, individual);
    expect(wi.body.status).toBe('waitlisted');
    const b2 = await book(d2, s, duo);
    expect(b2.body.status).toBe('booked');
    expect((await row(wi.body.id)).status).toBe('waitlisted');
    expect(b1.body.status).toBe('booked');
  });

  it('a partial release promotes a waiting request for the occupying service, not the other service', async () => {
    const s = await createSession();
    const [d1, d2, i1, d3] = [await createMember(), await createMember(), await createMember(), await createMember()];
    const b1 = await book(d1, s, duo);
    await book(d2, s, duo);
    const wi = await book(i1, s, individual); // first in the queue
    const wd = await book(d3, s, duo); // Duo is full: waits behind it
    expect([wi.body.status, wd.body.status]).toEqual(['waitlisted', 'waitlisted']);
    await cancel(b1.body.id);
    expect((await row(wi.body.id)).status).toBe('waitlisted');
    expect(await row(wd.body.id)).toMatchObject({ status: 'booked', professional_service_id: duo });
  });

  it('staff force does not book a second service', async () => {
    const s = await createSession();
    const [d1, i1] = [await createMember(), await createMember()];
    await book(d1, s, duo);
    const forced = await book(i1, s, individual, { force: true });
    expect(forced.body.status).toBe('waitlisted');
  });

  it('refuses the cross-service booking with the full response when the waitlist is not open', async () => {
    const s = await createSession(closedActivityId);
    const [d1, i1] = [await createMember(), await createMember()];
    expect((await book(d1, s, duo)).body.status).toBe('booked');
    const res = await book(i1, s, individual);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('service_full');
  });

  it('concurrent requests for two services never both hold a place', async () => {
    const s = await createSession();
    const [d1, i1] = [await createMember(), await createMember()];
    const [r1, r2] = await Promise.all([book(d1, s, duo), book(i1, s, individual)]);
    expect([r1.status, r2.status].every((c) => c === 201)).toBe(true);
    const { rows } = await db.query(
      `SELECT DISTINCT professional_service_id FROM calendar_event_bookings
        WHERE calendar_event_id = ? AND status IN ('booked','pre_booked')`, [s]);
    expect(rows).toHaveLength(1);
  });
});
