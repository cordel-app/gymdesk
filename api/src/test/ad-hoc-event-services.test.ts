// #4496 — an ad-hoc Calendar Event (no Activity Type) that lists Professional
// Services of its own is shown and booked in the Members App like an Activity
// occurrence: its own title and description, a capacity from its services or
// Space instead of 0/0, its services offered for selection, and a booking that is
// judged by the same balance, capacity and exclusivity rules.

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { db } from '../infra/db';
import { cleanupTestGyms, createTestGym, request, TEST_AUTH_HEADER } from './helpers';

// Impersonating a member needs a superadmin caller.
vi.mock('@clerk/backend', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@clerk/backend')>();
  return {
    ...actual,
    verifyToken: vi.fn().mockResolvedValue({ sub: 'test-user-id' }),
    createClerkClient: vi.fn(() => ({
      users: {
        getUser: vi.fn().mockResolvedValue({ publicMetadata: { platform_role: 'superadmin' }, fullName: 'Super Admin', firstName: 'Super', lastName: 'Admin' }),
        getUserList: vi.fn().mockResolvedValue({ data: [], totalCount: 0 }),
      },
    })),
  };
});

const uniq = () => `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
let gymId: string;
let otherGymId: string;
let centerId: number;
let pair: number;    // max 2
let group: number;   // max 4
let open: number;    // no maximum
let event: number;   // pair + group, no Space
let spaced: number;  // pair + group, Space of 3
let roomOnly: number; // open service only, Space of 5
let publicEvent: number;
let activityEvent: number;

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

const as = (memberId: number, gym = gymId) => ({ Authorization: TEST_AUTH_HEADER, 'x-impersonate-as': `member:${memberId}`, 'x-gym-id': gym });

async function service(name: string, max: number | null): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO professional_services (gym_id, name, is_system, max_capacity) VALUES (?, ?, 0, ?)`,
    [gymId, `${name} ${uniq()}`, max],
  );
  await db.query(`INSERT INTO gym_professional_services (gym_id, professional_service_id, status) VALUES (?, ?, 'active')`, [gymId, insertId]);
  return insertId;
}

async function member(name: string): Promise<number> {
  const { insertId } = await db.query(`INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)`, [gymId, name, `ah-${uniq()}@test.com`]);
  await db.query(
    `INSERT INTO member_centers (gym_id, member_id, center_id, is_default, assigned_at) VALUES (?, ?, ?, 1, UTC_TIMESTAMP())`,
    [gymId, insertId, centerId],
  );
  return insertId;
}

async function grant(memberId: number, serviceId: number, sessions: number) {
  await db.query(
    `INSERT INTO professional_service_adjustments (gym_id, member_id, professional_service_id, delta, balance_before, balance_after, reason)
     VALUES (?, ?, ?, ?, 0, ?, 'test')`, [gymId, memberId, serviceId, sessions, sessions]);
}

async function space(capacity: number): Promise<number> {
  const { insertId } = await db.query('INSERT INTO spaces (gym_id, center_id, name, capacity) VALUES (?, ?, ?, ?)', [gymId, centerId, `Room ${uniq()}`, capacity]);
  return insertId;
}

/** An ad-hoc Professional Services Based event, as `POST /calendar-events` stores one. */
async function adHoc(title: string, services: number[], spaceId: number | null = null): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO calendar_events (gym_id, center_id, title, description, activity_type_id, space_id, starts_at, ends_at,
                                  status, event_type, capacity, eligible_services_override, professional_service_id)
     VALUES (?, ?, ?, 'Own description', NULL, ?, DATE_ADD(UTC_TIMESTAMP(), INTERVAL 72 HOUR), DATE_ADD(UTC_TIMESTAMP(), INTERVAL 73 HOUR),
             'scheduled', 'professional_services', NULL, 1, ?)`,
    [gymId, centerId, title, spaceId, services[0]],
  );
  for (const s of services) {
    await db.query(
      'INSERT INTO calendar_event_eligible_professional_services (gym_id, calendar_event_id, professional_service_id) VALUES (?, ?, ?)',
      [gymId, insertId, s],
    );
  }
  return insertId;
}

beforeAll(async () => {
  gymId = await createTestGym('AdHoc Services Gym');
  otherGymId = await createTestGym('AdHoc Other Gym');
  const { insertId: c } = await db.query('INSERT INTO centers (gym_id, name) VALUES (?, ?)', [gymId, `AH-${uniq()}`]);
  centerId = c;
  pair = await service('Pair', 2);
  group = await service('Group', 4);
  open = await service('Open', null);
  event = await adHoc('Ad-hoc PT', [pair, group]);
  spaced = await adHoc('Ad-hoc in a room', [pair, group], await space(3));
  roomOnly = await adHoc('Ad-hoc open service', [open], await space(5));
  const { insertId: pub } = await db.query(
    `INSERT INTO calendar_events (gym_id, center_id, title, activity_type_id, starts_at, ends_at, status, event_type, capacity)
     VALUES (?, ?, 'Open day', NULL, DATE_ADD(UTC_TIMESTAMP(), INTERVAL 72 HOUR), DATE_ADD(UTC_TIMESTAMP(), INTERVAL 73 HOUR), 'scheduled', 'public', 20)`,
    [gymId, centerId],
  );
  publicEvent = pub;
  const { insertId: at } = await db.query(
    `INSERT INTO activity_types (gym_id, name, max_capacity, status, public_event) VALUES (?, 'AH Activity', 10, 'active', 1)`,
    [gymId],
  );
  const { insertId: ae } = await db.query(
    `INSERT INTO calendar_events (gym_id, center_id, title, activity_type_id, starts_at, ends_at, status)
     VALUES (?, ?, 'Stored title', ?, DATE_ADD(UTC_TIMESTAMP(), INTERVAL 72 HOUR), DATE_ADD(UTC_TIMESTAMP(), INTERVAL 73 HOUR), 'scheduled')`,
    [gymId, centerId, at],
  );
  activityEvent = ae;
});

describe('an ad-hoc Professional Services event in the Members App (#4496)', () => {
  it('GET /me/schedule shows its own title and description, its services and a real capacity', async () => {
    const viewer = await member('Viewer');
    const res = await request.get('/me/schedule').set(as(viewer));
    expect(res.status).toBe(200);
    const row = res.body.find((s: any) => s.id === event);
    expect(row).toMatchObject({ class_type_name: 'Ad-hoc PT', class_type_description: 'Own description', event_description: 'Own description' });
    // The largest of its services' maxima, never 0 because it has no Activity.
    expect(Number(row.effective_capacity)).toBe(4);
    expect(row.professional_services.map((s: any) => [s.id, s.capacity]).sort()).toEqual([[pair, 2], [group, 4]].sort());
    // An Activity occurrence keeps its Activity's name.
    expect(res.body.find((s: any) => s.id === activityEvent).class_type_name).toBe('AH Activity');
  });

  it('caps the capacity by a smaller Space, and takes the Space when no service has a maximum', async () => {
    const viewer = await member('Viewer 2');
    const res = await request.get('/me/schedule').set(as(viewer));
    const inRoom = res.body.find((s: any) => s.id === spaced);
    expect(Number(inRoom.effective_capacity)).toBe(3);
    expect(inRoom.professional_services.find((s: any) => s.id === group).capacity).toBe(3);
    const openRow = res.body.find((s: any) => s.id === roomOnly);
    expect(Number(openRow.effective_capacity)).toBe(5);
    expect(openRow.professional_services.map((s: any) => [s.id, s.capacity])).toEqual([[open, 5]]);
  });

  it('refuses a member with no balance on its services (it is not open to everyone)', async () => {
    const broke = await member('No balance');
    const res = await request.post('/me/bookings').set(as(broke)).send({ class_session_id: event });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('professional_service_required');
    const { rows } = await db.query('SELECT id FROM calendar_event_bookings WHERE calendar_event_id = ? AND member_id = ?', [event, broke]);
    expect(rows).toHaveLength(0);
  });

  it('books an eligible member on the service they pick and reserves one unit of it', async () => {
    const booker = await member('Booker');
    await grant(booker, pair, 3);
    await grant(booker, group, 3);
    const choose = await request.post('/me/bookings').set(as(booker)).send({ class_session_id: event });
    expect(choose.status).toBe(400);
    expect(choose.body.code).toBe('professional_service_selection_required');

    const res = await request.post('/me/bookings').set(as(booker)).send({ class_session_id: event, professional_service_id: pair });
    expect(res.status).toBe(201);
    expect(res.body.status).toBe('booked');
    const { rows } = await db.query(
      "SELECT professional_service_id FROM professional_service_reservations WHERE calendar_event_booking_id = ? AND status = 'reserved'",
      [res.body.id],
    );
    expect(rows.map((r: any) => Number(r.professional_service_id))).toEqual([pair]);

    const mine = await request.get('/me/bookings').set(as(booker));
    const listed = mine.body.find((b: any) => b.class_session_id === event);
    expect(listed).toMatchObject({ class_name: 'Ad-hoc PT', description: 'Own description', my_professional_service_id: pair });
  });

  it("holds the service to its own capacity and keeps the other service out while it is in use", async () => {
    const second = await member('Second');
    await grant(second, pair, 1);
    expect((await request.post('/me/bookings').set(as(second)).send({ class_session_id: event })).status).toBe(201);

    const third = await member('Third');
    await grant(third, pair, 1);
    const full = await request.post('/me/bookings').set(as(third)).send({ class_session_id: event });
    expect(full.status).toBe(409);
    expect(full.body.code).toBe('service_full');

    const other = await member('Other service');
    await grant(other, group, 1);
    const blocked = await request.post('/me/bookings').set(as(other)).send({ class_session_id: event });
    expect(blocked.status).toBe(409);
    expect(blocked.body.code).toBe('service_full');
  });

  it('keeps a Public ad-hoc event unbookable, as before', async () => {
    const who = await member('Public');
    const res = await request.post('/me/bookings').set(as(who)).send({ class_session_id: publicEvent });
    expect(res.status).toBe(404);
  });

  it("is 404 for another gym's member and 401 without credentials", async () => {
    const { insertId: outsider } = await db.query(`INSERT INTO members (gym_id, name, email) VALUES (?, 'Outsider', ?)`, [otherGymId, `ah-${uniq()}@test.com`]);
    const res = await request.post('/me/bookings').set(as(outsider, otherGymId)).send({ class_session_id: event });
    expect(res.status).toBe(404);
    expect((await request.post('/me/bookings').set('x-gym-id', gymId).send({ class_session_id: event })).status).toBe(401);
  });
});
