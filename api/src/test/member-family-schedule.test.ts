// #4093 — the Professional Services Schedule on Members → Professional Services is
// the family's: GET /members/:memberId/personal-training-slots reports
// `schedule_days`, the weekly grid narrowed to the slots a family member holds.
// A service's availability on its own (`days`) is never shown as a reservation.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DateTime } from 'luxon';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestFamily, createTestGym, createTestMembership, request } from './helpers';

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

let seq = 0;
const uniq = () => `${Date.now()}-${(seq += 1)}-${Math.random().toString(36).slice(2, 6)}`;
const SQL = 'yyyy-MM-dd HH:mm:ss';

async function member(gymId: string): Promise<number> {
  const { insertId } = await db.query('INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)', [gymId, 'Fam', `fam-${uniq()}@test.com`]);
  return insertId;
}

async function grantSessions(gymId: string, memberId: number, serviceId: number) {
  const name = `Pkg-${uniq()}`;
  const { insertId: cp } = await db.query(
    `INSERT INTO class_packages (gym_id, name, number_of_sessions, price, validity_days, status) VALUES (?, ?, 20, 100.00, 365, 'active')`,
    [gymId, name],
  );
  const { insertId: pid } = await db.query(
    `INSERT INTO products (gym_id, name, type, units, amount, currency, billing_frequency, status, availability, is_system, class_package_id)
     VALUES (?, ?, 'sessions', 20, 100.00, 'EUR', NULL, 'active', 'available', 0, ?)`,
    [gymId, name, cp],
  );
  await db.query('INSERT INTO product_professional_services (gym_id, product_id, professional_service_id) VALUES (?, ?, ?)', [gymId, pid, serviceId]);
  await db.query(
    `INSERT INTO user_class_packages (gym_id, member_id, class_package_id, expires_at, sessions_remaining, status) VALUES (?, ?, ?, ?, 20, 'active')`,
    [gymId, memberId, cp, DateTime.utc().plus({ days: 90 }).toFormat('yyyy-MM-dd')],
  );
}

async function weeklyEvents(gymId: string, at: number, sid: number, weekday: number, hour: number) {
  let cursor = DateTime.utc().minus({ days: 10 }).startOf('day');
  cursor = cursor.plus({ days: (weekday - cursor.weekday + 7) % 7 });
  const end = DateTime.utc().plus({ months: 2, days: 10 });
  for (; cursor < end; cursor = cursor.plus({ weeks: 1 })) {
    const start = cursor.set({ hour, minute: 0 });
    await db.query(
      `INSERT INTO calendar_events (gym_id, title, activity_type_id, professional_service_id, capacity, starts_at, ends_at, status)
       VALUES (?, ?, ?, ?, NULL, ?, ?, 'scheduled')`,
      [gymId, `Occ ${uniq()}`, at, sid, start.toFormat(SQL), start.plus({ hours: 1 }).toFormat(SQL)],
    );
  }
}

async function holdSlot(gymId: string, memberId: number, slot: any) {
  await db.query(
    `INSERT INTO member_recurring_slots
       (gym_id, member_id, iso_weekday, start_time, end_time, activity_type_id, professional_service_id, center_id, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'Test')`,
    [gymId, memberId, slot.weekday, `${slot.start_time}:00`, `${slot.end_time}:00`, slot.activity_type_id, slot.professional_service_id, slot.center_id ?? null],
  );
}

const read = (gymId: string, memberId: number) =>
  request.get(`/members/${memberId}/personal-training-slots`).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);

const scheduledStarts = (body: any): string[] =>
  body.schedule_days.flatMap((d: any) => d.slots.map((s: any) => `${s.weekday}@${s.start_time}`)).sort();

describe('Professional Services Schedule (family scope)', () => {
  let gymId: string;
  let a: number; let b: number; let outsider: number;
  let weekday: number;

  beforeAll(async () => {
    gymId = await createTestGym(`PTS Family ${uniq()}`);
    await createTestMembership(gymId, 'admin');
    await db.query('UPDATE gyms SET timezone = ? WHERE id = ?', ['UTC', gymId]);
    a = await member(gymId); b = await member(gymId); outsider = await member(gymId);
    await createTestFamily(gymId, a, [b]);
    const { insertId: sid } = await db.query('INSERT INTO professional_services (gym_id, name, is_system, system_key) VALUES (?, ?, 0, NULL)', [gymId, `Svc-${uniq()}`]);
    await db.query(`INSERT INTO gym_professional_services (gym_id, professional_service_id, status) VALUES (?, ?, 'active')`, [gymId, sid]);
    const { insertId: at } = await db.query(`INSERT INTO activity_types (gym_id, name, max_capacity, public_event, status) VALUES (?, ?, 5, 0, 'active')`, [gymId, `Act-${uniq()}`]);
    await db.query('INSERT INTO activity_type_eligible_professional_services (gym_id, activity_type_id, professional_service_id) VALUES (?, ?, ?)', [gymId, at, sid]);
    for (const m of [a, b, outsider]) await grantSessions(gymId, m, sid);
    weekday = DateTime.utc().plus({ days: 3 }).weekday;
    await weeklyEvents(gymId, at, sid, weekday, 10);
    await weeklyEvents(gymId, at, sid, weekday, 12);
  });

  it('shows no schedule when no family member holds a slot, while the availability is still reported', async () => {
    const res = await read(gymId, a);
    expect(res.status).toBe(200);
    expect(res.body.days.flatMap((d: any) => d.slots).length).toBeGreaterThan(0);
    expect(scheduledStarts(res.body)).toEqual([]);
    expect(res.body.schedule_days).toHaveLength(res.body.days.length);
  });

  it('ignores a slot held only by a member of another family', async () => {
    const res = await read(gymId, a);
    const slot12 = res.body.days.find((d: any) => d.weekday === weekday).slots.find((s: any) => s.start_time === '12:00');
    await holdSlot(gymId, outsider, slot12);
    expect(scheduledStarts((await read(gymId, a)).body)).toEqual([]);
  });

  it('shows only the slots a family member holds, from any member of the family', async () => {
    const res = await read(gymId, a);
    const slot10 = res.body.days.find((d: any) => d.weekday === weekday).slots.find((s: any) => s.start_time === '10:00');
    await holdSlot(gymId, b, slot10);
    expect(scheduledStarts((await read(gymId, a)).body)).toEqual([`${weekday}@10:00`]);
    expect(scheduledStarts((await read(gymId, b)).body)).toEqual([`${weekday}@10:00`]);
    // The outsider's own schedule is theirs alone.
    expect(scheduledStarts((await read(gymId, outsider)).body)).toEqual([`${weekday}@12:00`]);
  });

  // #4209: each date of the family schedule names who in the family holds it.
  it('names, per date, the family members who hold a place on that occurrence', async () => {
    const before = await read(gymId, a);
    const slot = before.body.schedule_days.find((d: any) => d.weekday === weekday).slots.find((s: any) => s.start_time === '10:00');
    const dated = slot.dates.filter((d: any) => d.calendar_event_id != null);
    const [first, second] = dated;
    await db.query(
      `INSERT INTO calendar_event_bookings (gym_id, member_id, calendar_event_id, status, booked_at, created_by)
       VALUES (?, ?, ?, 'booked', UTC_TIMESTAMP(), 'Test'), (?, ?, ?, 'booked', UTC_TIMESTAMP(), 'Test'),
              (?, ?, ?, 'booked', UTC_TIMESTAMP(), 'Test'), (?, ?, ?, 'cancelled', NULL, 'Test')`,
      [gymId, b, first.calendar_event_id, gymId, outsider, first.calendar_event_id,
       gymId, a, second.calendar_event_id, gymId, b, second.calendar_event_id],
    );
    await db.query('UPDATE members SET name = ? WHERE id = ?', ['Bea', b]);
    await db.query('UPDATE members SET name = ? WHERE id = ?', ['Ana', a]);

    const res = await read(gymId, a);
    const dates = res.body.schedule_days.find((d: any) => d.weekday === weekday)
      .slots.find((s: any) => s.start_time === '10:00').dates;
    const byEvent = (id: number) => dates.find((d: any) => d.calendar_event_id === id).booked_members;
    // The outsider is not family; a cancelled booking holds no place.
    expect(byEvent(first.calendar_event_id)).toEqual([{ member_id: b, name: 'Bea' }]);
    expect(byEvent(second.calendar_event_id)).toEqual([{ member_id: a, name: 'Ana' }]);
    // The availability `days` carry no names.
    const avail = res.body.days.flatMap((d: any) => d.slots).flatMap((s: any) => s.dates);
    expect(avail.every((d: any) => d.booked_members === undefined)).toBe(true);
  });
});
