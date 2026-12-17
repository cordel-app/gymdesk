// #4598 — the Member card's Upcoming Bookings name each booking's beneficiaries:
// every Member holding a live booking in the same booking unit (a family's bookings
// of one occurrence and Professional Service, or a Duo group), the card's Member first.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import { cleanupTestGyms, createTestGym, createTestMembership, request, TEST_AUTH_HEADER } from './helpers';

let gymId: string;
let otherGymId: string;
let activityId: number;
let serviceId: number;
const m: Record<string, number> = {};
const b: Record<string, number> = {};

const staff = (req: any, gid = gymId) => req.set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gid);
const uniq = () => `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

async function member(name: string): Promise<number> {
  const { insertId } = await db.query(
    'INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)',
    [gymId, name, `ben-${uniq()}@test.com`],
  );
  return insertId;
}
async function event(startsAt: string): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO calendar_events (gym_id, title, activity_type_id, capacity, starts_at, ends_at, status)
     VALUES (?, 'Personal Training', ?, 10, ?, DATE_ADD(?, INTERVAL 1 HOUR), 'scheduled')`,
    [gymId, activityId, startsAt, startsAt],
  );
  return insertId;
}
async function book(
  ev: number,
  memberId: number,
  opts: { status?: string; serviceId?: number | null; groupId?: string | null } = {},
): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO calendar_event_bookings (gym_id, calendar_event_id, member_id, status, professional_service_id, booking_group_id)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [gymId, ev, memberId, opts.status ?? 'booked', opts.serviceId ?? null, opts.groupId ?? null],
  );
  return insertId;
}

beforeAll(async () => {
  gymId = await createTestGym('Booking Beneficiaries Gym');
  otherGymId = await createTestGym('Booking Beneficiaries Other Gym');
  await createTestMembership(gymId, 'admin');
  await createTestMembership(otherGymId, 'admin');
  activityId = (await db.query(
    `INSERT INTO activity_types (gym_id, name, duration_minutes, max_capacity, status) VALUES (?, 'PT', 60, 10, 'active')`,
    [gymId],
  )).insertId;
  serviceId = (await db.query(
    'INSERT INTO professional_services (gym_id, name, is_system, system_key) VALUES (?, ?, 0, NULL)',
    [gymId, `Family PT ${uniq()}`],
  )).insertId;
  const otherServiceId = (await db.query(
    'INSERT INTO professional_services (gym_id, name, is_system, system_key) VALUES (?, ?, 0, NULL)',
    [gymId, `Other PT ${uniq()}`],
  )).insertId;

  m.owner = await member('Zoe Owner');
  m.child = await member('Alba Child');
  m.cancelledChild = await member('Bruno Child');
  m.stranger = await member('Carla Stranger');
  m.partner = await member('Dani Partner');
  const family = (await db.query('INSERT INTO families (gym_id, name) VALUES (?, ?)', [gymId, `F-${uniq()}`])).insertId;
  await db.query('INSERT INTO family_members (gym_id, family_id, member_id, is_owner) VALUES (?, ?, ?, 1)', [gymId, family, m.owner]);
  await db.query('INSERT INTO family_members (gym_id, family_id, member_id, is_owner) VALUES (?, ?, ?, 0)', [gymId, family, m.child]);
  await db.query('INSERT INTO family_members (gym_id, family_id, member_id, is_owner) VALUES (?, ?, ?, 0)', [gymId, family, m.cancelledChild]);

  // A family booking of one occurrence: the owner and a child booked on the same
  // service; a cancelled sibling and a Member of no family on the same occurrence are not beneficiaries.
  const familyEvent = await event('2099-05-01 10:00:00');
  b.family = await book(familyEvent, m.owner, { serviceId });
  await book(familyEvent, m.child, { serviceId, status: 'pre_booked' });
  await book(familyEvent, m.cancelledChild, { serviceId, status: 'cancelled' });
  await book(familyEvent, m.stranger, { serviceId });

  // The same family on the same occurrence, but through another service: two units.
  const splitEvent = await event('2099-05-02 10:00:00');
  b.otherService = await book(splitEvent, m.owner, { serviceId });
  await book(splitEvent, m.child, { serviceId: otherServiceId });

  // A Duo booking with a Member of another family: the group is the unit.
  const duoEvent = await event('2099-05-03 10:00:00');
  const group = `grp-${uniq()}`;
  b.duo = await book(duoEvent, m.owner, { serviceId, groupId: group });
  await book(duoEvent, m.partner, { serviceId, groupId: group });

  // A class with no Professional Service: the Member's own booking only, family or not.
  const classEvent = await event('2099-05-04 10:00:00');
  b.plain = await book(classEvent, m.owner);
  await book(classEvent, m.child);
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

const upcoming = async (memberId: number) =>
  (await staff(request.get(`/members/${memberId}/bookings?scope=upcoming`)).expect(200)).body.upcoming as any[];
const names = (rows: any[], id: number) => rows.find((r) => r.id === id)?.beneficiaries.map((x: any) => x.name);

describe('GET /members/:memberId/bookings?scope=upcoming — beneficiaries (#4598)', () => {
  it('names the family members booked on the same occurrence and service, the card\'s Member first', async () => {
    const rows = await upcoming(m.owner);
    expect(names(rows, b.family)).toEqual(['Zoe Owner', 'Alba Child']);
    expect(rows.find((r) => r.id === b.family).beneficiaries[1]).toEqual({ member_id: m.child, name: 'Alba Child' });
  });

  it('keeps another service of the same occurrence out of the unit', async () => {
    expect(names(await upcoming(m.owner), b.otherService)).toEqual(['Zoe Owner']);
  });

  it('names both participants of a Duo booking', async () => {
    expect(names(await upcoming(m.owner), b.duo)).toEqual(['Zoe Owner', 'Dani Partner']);
  });

  it('names only the Member for a booking with no Professional Service', async () => {
    expect(names(await upcoming(m.owner), b.plain)).toEqual(['Zoe Owner']);
  });

  it('reads the same unit from the other family member\'s card', async () => {
    const rows = await upcoming(m.child);
    const familyRow = rows.find((r) => r.beneficiaries.some((x: any) => x.member_id === m.owner)
      && r.professional_service_name != null);
    expect(familyRow.beneficiaries.map((x: any) => x.name)).toEqual(['Alba Child', 'Zoe Owner']);
  });

  it('does not reveal a member of another gym', async () => {
    await staff(request.get(`/members/${m.owner}/bookings?scope=upcoming`), otherGymId).expect(404);
  });
});
