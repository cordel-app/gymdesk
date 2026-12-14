/**
 * #3895 stage 1 — the recurring-slot grid discovers occurrences through their
 * effective eligible-service list, never `calendar_events.professional_service_id`
 * alone:
 *
 *   1. an Activity-generated occurrence with `professional_service_id = NULL` that
 *      inherits its Activity's service is offered (and booked under it);
 *   2. an occurrence with `eligible_services_override = 1` is matched only against
 *      its own rows;
 *   3. a multi-service Activity yields one slot per matching service, each with
 *      that service's own places;
 *   9. a service the member does not hold is never offered.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DateTime } from 'luxon';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

let seq = 0;
const uniq = () => `${Date.now()}-${(seq += 1)}-${Math.random().toString(36).slice(2, 6)}`;
const SQL = 'yyyy-MM-dd HH:mm:ss';

/** ISO weekday `offsetDays` from today. */
const weekdayIn = (offsetDays: number) => DateTime.utc().plus({ days: offsetDays }).weekday;

async function utcGym(name: string): Promise<string> {
  const gymId = await createTestGym(name);
  await db.query('UPDATE gyms SET timezone = ? WHERE id = ?', ['UTC', gymId]);
  await createTestMembership(gymId, 'admin');
  return gymId;
}

async function member(gymId: string): Promise<number> {
  const { insertId } = await db.query('INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)',
    [gymId, 'ES Member', `es-${uniq()}@test.com`]);
  return insertId;
}

async function service(gymId: string, maxCapacity: number | null = null): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO professional_services (gym_id, name, is_system, system_key, max_capacity) VALUES (?, ?, 0, NULL, ?)`,
    [gymId, `ES Service ${uniq()}`, maxCapacity],
  );
  await db.query(`INSERT INTO gym_professional_services (gym_id, professional_service_id, status) VALUES (?, ?, 'active')`,
    [gymId, insertId]);
  return insertId;
}

/** A Sessions package of `serviceId` held by the member (the stage-1 package path). */
async function grant(gymId: string, memberId: number, serviceId: number, sessions = 20) {
  const name = `ES Package ${uniq()}`;
  const { insertId: pkg } = await db.query(
    `INSERT INTO class_packages (gym_id, name, number_of_sessions, price, validity_days, status)
     VALUES (?, ?, ?, 100.00, 365, 'active')`, [gymId, name, sessions]);
  const { insertId: product } = await db.query(
    `INSERT INTO products (gym_id, name, type, units, amount, currency, billing_frequency, status, availability, is_system, class_package_id)
     VALUES (?, ?, 'sessions', ?, 100.00, 'EUR', NULL, 'active', 'available', 0, ?)`, [gymId, name, sessions, pkg]);
  await db.query('INSERT INTO product_professional_services (gym_id, product_id, professional_service_id) VALUES (?, ?, ?)',
    [gymId, product, serviceId]);
  await db.query(
    `INSERT INTO user_class_packages (gym_id, member_id, class_package_id, expires_at, sessions_remaining, status)
     VALUES (?, ?, ?, ?, ?, 'active')`,
    [gymId, memberId, pkg, DateTime.utc().plus({ days: 120 }).toFormat('yyyy-MM-dd'), sessions]);
}

async function activity(gymId: string, serviceIds: number[], maxCapacity = 5): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO activity_types (gym_id, name, max_capacity, public_event, status) VALUES (?, ?, ?, 0, 'active')`,
    [gymId, `ES Activity ${uniq()}`, maxCapacity]);
  for (const s of serviceIds) {
    await db.query(
      'INSERT INTO activity_type_eligible_professional_services (gym_id, activity_type_id, professional_service_id) VALUES (?, ?, ?)',
      [gymId, insertId, s]);
  }
  return insertId;
}

/** Weekly occurrences on `weekday` at `hour`:00 UTC across the window, `professional_service_id` NULL. */
async function weekly(
  gymId: string, activityTypeId: number, weekday: number, hour: number,
  opts: { override?: number[] } = {},
): Promise<number[]> {
  const now = DateTime.utc();
  let cursor = now.minus({ days: 10 }).startOf('day');
  cursor = cursor.plus({ days: (weekday - cursor.weekday + 7) % 7 });
  const ids: number[] = [];
  while (cursor < now.plus({ months: 2, days: 10 })) {
    const start = cursor.set({ hour });
    const { insertId } = await db.query(
      `INSERT INTO calendar_events (gym_id, title, activity_type_id, professional_service_id, starts_at, ends_at, status, eligible_services_override)
       VALUES (?, ?, ?, NULL, ?, ?, 'scheduled', ?)`,
      [gymId, `ES ${uniq()}`, activityTypeId, start.toFormat(SQL), start.plus({ hours: 1 }).toFormat(SQL), opts.override ? 1 : 0]);
    for (const s of opts.override ?? []) {
      await db.query(
        'INSERT INTO calendar_event_eligible_professional_services (gym_id, calendar_event_id, professional_service_id) VALUES (?, ?, ?)',
        [gymId, insertId, s]);
    }
    if (start > now) ids.push(insertId);
    cursor = cursor.plus({ weeks: 1 });
  }
  return ids;
}

const getSlots = (gymId: string, memberId: number) =>
  request.get(`/members/${memberId}/personal-training-slots`).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);

const slotsOf = (body: any) => body.days.flatMap((d: any) => d.slots);

const identityOf = (slot: any) => ({
  weekday: slot.weekday, start_time: slot.start_time, end_time: slot.end_time,
  activity_type_id: slot.activity_type_id, professional_service_id: slot.professional_service_id,
  center_id: slot.center_id ?? null,
});

describe('inherited Activity service on an occurrence with no singular service', () => {
  let gymId: string;
  let memberId: number;
  let svc: number;
  let activityId: number;
  let eventIds: number[];
  const weekday = weekdayIn(3);

  beforeAll(async () => {
    gymId = await utcGym('ES Inherited Gym');
    memberId = await member(gymId);
    svc = await service(gymId);
    await grant(gymId, memberId, svc);
    activityId = await activity(gymId, [svc]);
    eventIds = await weekly(gymId, activityId, weekday, 9);
  });

  it('offers the slot under the inherited service', async () => {
    const res = await getSlots(gymId, memberId);
    expect(res.status).toBe(200);
    const slots = slotsOf(res.body);
    expect(slots).toHaveLength(1);
    expect(slots[0]).toMatchObject({ weekday, start_time: '09:00', activity_type_id: activityId, professional_service_id: svc });
    expect(slots[0].available_count).toBeGreaterThan(0);
  });

  it('books it under that service', async () => {
    const slot = slotsOf((await getSlots(gymId, memberId)).body)[0];
    const res = await request.post(`/members/${memberId}/personal-training-slots/book`)
      .set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId).send({ slots: [identityOf(slot)] });
    expect(res.status).toBe(200);
    expect(res.body.created).toBeGreaterThan(0);
    const { rows } = await db.query<{ professional_service_id: number | null }>(
      `SELECT professional_service_id FROM calendar_event_bookings
        WHERE gym_id = ? AND member_id = ? AND status IN ('booked','pre_booked')`, [gymId, memberId]);
    expect(rows.length).toBe(res.body.created);
    expect(rows.every((r) => Number(r.professional_service_id) === svc)).toBe(true);
    expect(rows.length).toBeLessThanOrEqual(eventIds.length);
  });
});

describe('occurrence-level override replaces the Activity list', () => {
  let gymId: string;
  let activityService: number;
  let ownService: number;
  let activityId: number;
  const weekday = weekdayIn(4);

  beforeAll(async () => {
    gymId = await utcGym('ES Override Gym');
    activityService = await service(gymId);
    ownService = await service(gymId);
    activityId = await activity(gymId, [activityService]);
    await weekly(gymId, activityId, weekday, 10, { override: [ownService] });
  });

  it("is not offered to a member holding only the Activity's service", async () => {
    const m = await member(gymId);
    await grant(gymId, m, activityService);
    const res = await getSlots(gymId, m);
    expect(res.status).toBe(200);
    expect(slotsOf(res.body)).toEqual([]);
  });

  it("is offered under the occurrence's own service to a member holding it", async () => {
    const m = await member(gymId);
    await grant(gymId, m, ownService);
    const slots = slotsOf((await getSlots(gymId, m)).body);
    expect(slots).toHaveLength(1);
    expect(slots[0]).toMatchObject({ activity_type_id: activityId, professional_service_id: ownService });
  });
});

describe('multi-service Activity', () => {
  let gymId: string;
  let memberId: number;
  let small: number;
  let large: number;
  let eventIds: number[];
  const weekday = weekdayIn(5);

  beforeAll(async () => {
    gymId = await utcGym('ES Multi Gym');
    memberId = await member(gymId);
    small = await service(gymId, 1);
    large = await service(gymId, null);
    await grant(gymId, memberId, small);
    await grant(gymId, memberId, large);
    const activityId = await activity(gymId, [small, large], 5);
    eventIds = await weekly(gymId, activityId, weekday, 11);
    // Another member holds the one place of the small service on the first date.
    const other = await member(gymId);
    await db.query(
      `INSERT INTO calendar_event_bookings (gym_id, calendar_event_id, member_id, status, booked_at, professional_service_id)
       VALUES (?, ?, ?, 'booked', UTC_TIMESTAMP(), ?)`, [gymId, eventIds[0], other, small]);
  });

  it('offers one slot per matching service, each with its own places', async () => {
    const slots = slotsOf((await getSlots(gymId, memberId)).body);
    expect(slots.map((s: any) => s.professional_service_id).sort()).toEqual([small, large].sort());
    const smallSlot = slots.find((s: any) => s.professional_service_id === small);
    const largeSlot = slots.find((s: any) => s.professional_service_id === large);
    const firstSmall = smallSlot.dates.find((d: any) => d.calendar_event_id === eventIds[0]);
    const firstLarge = largeSlot.dates.find((d: any) => d.calendar_event_id === eventIds[0]);
    expect(firstSmall.status).toBe('full');
    // #4388: the small service's booking occupies the event, so the large one is unavailable there.
    expect(firstLarge.status).toBe('full');
    expect(largeSlot.dates.find((d: any) => d.calendar_event_id === eventIds[1]).status).toBe('available');
  });
});

describe('a service the member does not hold', () => {
  it('offers nothing', async () => {
    const gymId = await utcGym('ES None Gym');
    const m = await member(gymId);
    const held = await service(gymId);
    const offered = await service(gymId);
    await grant(gymId, m, held);
    const activityId = await activity(gymId, [offered]);
    await weekly(gymId, activityId, weekdayIn(6), 12);
    const res = await getSlots(gymId, m);
    expect(res.status).toBe(200);
    expect(slotsOf(res.body)).toEqual([]);
  });
});
