// #3735 — an occurrence's effective maximum is the lowest of the Activity's
// maximum (or the occurrence's override), the Space's capacity and the
// delivering Professional Service's maximum, and the booking path, the staff
// read and the member's read all use that one value.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import { cleanupTestGyms, createTestGym, createTestMembership, request, TEST_AUTH_HEADER } from './helpers';

let gymId: string;
let centerId: number;
let activityId: number; // max_capacity 5

const uniq = () => `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
const headers = () => ({ Authorization: TEST_AUTH_HEADER, 'x-gym-id': gymId });

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

beforeAll(async () => {
  gymId = await createTestGym('EventCap Gym');
  await createTestMembership(gymId, 'admin');
  const { insertId: cid } = await db.query('INSERT INTO centers (gym_id, name) VALUES (?, ?)', [gymId, `C-${uniq()}`]);
  centerId = cid;
  const { insertId: at } = await db.query(
    `INSERT INTO activity_types (gym_id, name, max_capacity, status, waitlist_mode, public_event)
     VALUES (?, 'EventCap Activity', 5, 'active', 'disabled', 1)`,
    [gymId],
  );
  activityId = at;
});

async function createSpace(capacity: number | null): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO spaces (gym_id, name, capacity, status, center_id) VALUES (?, ?, ?, 'active', ?)`,
    [gymId, `Space ${uniq()}`, capacity, centerId],
  );
  return insertId;
}

async function createService(max: number | null): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO professional_services (gym_id, name, is_system, system_key, max_capacity) VALUES (?, ?, 0, NULL, ?)`,
    [gymId, `Svc ${uniq()}`, max],
  );
  await db.query(
    `INSERT INTO gym_professional_services (gym_id, professional_service_id, status) VALUES (?, ?, 'active')`,
    [gymId, insertId],
  );
  return insertId;
}

async function createSession(o: { capacity?: number | null; spaceId?: number | null; serviceId?: number | null } = {}): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO calendar_events
       (gym_id, center_id, title, activity_type_id, space_id, professional_service_id, starts_at, ends_at, capacity, status)
     VALUES (?, ?, 'EventCap Class', ?, ?, ?, DATE_ADD(UTC_TIMESTAMP(), INTERVAL 48 HOUR),
             DATE_ADD(UTC_TIMESTAMP(), INTERVAL 49 HOUR), ?, 'scheduled')`,
    [gymId, centerId, activityId, o.spaceId ?? null, o.serviceId ?? null, o.capacity ?? null],
  );
  return insertId;
}

async function createMember(): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO members (gym_id, name, email) VALUES (?, 'EventCap Member', ?)`,
    [gymId, `eventcap-${uniq()}@test.com`],
  );
  return insertId;
}

const capacityOf = async (sessionId: number) =>
  (await request.get(`/class-sessions/${sessionId}`).set(headers())).body.effective_capacity;

const book = async (sessionId: number) =>
  request.post('/bookings').set(headers()).send({
    member_id: await createMember(), class_session_id: sessionId, override_eligibility: true,
  });

describe('effective event capacity (#3735)', () => {
  it("is the Activity's maximum when it is the lowest limit", async () => {
    const id = await createSession({ spaceId: await createSpace(20), serviceId: await createService(8) });
    expect(Number(await capacityOf(id))).toBe(5);
  });

  it("is the Space's capacity when it is the lowest limit", async () => {
    const id = await createSession({ spaceId: await createSpace(2), serviceId: await createService(8) });
    expect(Number(await capacityOf(id))).toBe(2);
  });

  it("is the Professional Service's maximum when it is the lowest limit", async () => {
    const id = await createSession({ spaceId: await createSpace(20), serviceId: await createService(3) });
    expect(Number(await capacityOf(id))).toBe(3);
  });

  it('caps an occurrence override by the Space', async () => {
    const id = await createSession({ capacity: 12, spaceId: await createSpace(4) });
    expect(Number(await capacityOf(id))).toBe(4);
  });

  it('treats no space and a service with no maximum as unlimited, never as zero', async () => {
    const id = await createSession({ serviceId: await createService(null) });
    expect(Number(await capacityOf(id))).toBe(5);
  });

  it('refuses a booking past the lowest limit', async () => {
    const id = await createSession({ spaceId: await createSpace(2) });
    expect((await book(id)).status).toBe(201);
    expect((await book(id)).status).toBe(201);
    const third = await book(id);
    expect(third.status).toBe(409);
    expect(third.body.code).toBe('session_full_waitlist_not_open');
  });

  // #3737: an Unlimited space imposes no ceiling; the other finite limits still apply.
  it('ignores an Unlimited space and keeps the finite limits', async () => {
    const unlimited = await createSpace(null);
    expect(Number(await capacityOf(await createSession({ spaceId: unlimited, serviceId: await createService(3) })))).toBe(3);
    expect(Number(await capacityOf(await createSession({ spaceId: unlimited })))).toBe(5);
    expect(Number(await capacityOf(await createSession({ capacity: 40, spaceId: unlimited })))).toBe(40);
  });
});
