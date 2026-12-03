// #3895 stage 3 — POST /members/:memberId/personal-training-slots/entries/search:
// the slots a group of family members could take together, searched only on
// demand, gated by the service's participant requirement, writing nothing.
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

async function service(gymId: string, extra = '', values: unknown[] = []): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO professional_services (gym_id, name, is_system, system_key${extra ? `, ${extra}` : ''})
     VALUES (?, ?, 0, NULL${values.map(() => ', ?').join('')})`,
    [gymId, `Svc-${uniq()}`, ...values],
  );
  await db.query(`INSERT INTO gym_professional_services (gym_id, professional_service_id, status) VALUES (?, ?, 'active')`, [gymId, insertId]);
  return insertId;
}

async function activity(gymId: string, sid: number, maxCapacity: number): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO activity_types (gym_id, name, max_capacity, public_event, status) VALUES (?, ?, ?, 0, 'active')`,
    [gymId, `Act-${uniq()}`, maxCapacity],
  );
  await db.query('INSERT INTO activity_type_eligible_professional_services (gym_id, activity_type_id, professional_service_id) VALUES (?, ?, ?)', [gymId, insertId, sid]);
  return insertId;
}

async function grantSessions(gymId: string, memberId: number, serviceId: number) {
  const name = `Pkg-${uniq()}`;
  const { insertId: cp } = await db.query(
    `INSERT INTO class_packages (gym_id, name, number_of_sessions, price, validity_days, status) VALUES (?, ?, 10, 100.00, 365, 'active')`,
    [gymId, name],
  );
  const { insertId: pid } = await db.query(
    `INSERT INTO products (gym_id, name, type, units, amount, currency, billing_frequency, status, availability, is_system, class_package_id)
     VALUES (?, ?, 'sessions', 10, 100.00, 'EUR', NULL, 'active', 'available', 0, ?)`,
    [gymId, name, cp],
  );
  await db.query('INSERT INTO product_professional_services (gym_id, product_id, professional_service_id) VALUES (?, ?, ?)', [gymId, pid, serviceId]);
  await db.query(
    `INSERT INTO user_class_packages (gym_id, member_id, class_package_id, expires_at, sessions_remaining, status) VALUES (?, ?, ?, ?, 10, 'active')`,
    [gymId, memberId, cp, DateTime.utc().plus({ days: 90 }).toFormat('yyyy-MM-dd')],
  );
}

/** Activity-generated occurrences: no singular service id, the service inherited from the Activity. */
async function weeklyEvents(gymId: string, at: number, weekday: number, hour: number) {
  let cursor = DateTime.utc().minus({ days: 10 }).startOf('day');
  cursor = cursor.plus({ days: (weekday - cursor.weekday + 7) % 7 });
  const end = DateTime.utc().plus({ months: 2, days: 10 });
  for (; cursor < end; cursor = cursor.plus({ weeks: 1 })) {
    const start = cursor.set({ hour, minute: 0 });
    await db.query(
      `INSERT INTO calendar_events (gym_id, title, activity_type_id, professional_service_id, capacity, starts_at, ends_at, status)
       VALUES (?, ?, ?, NULL, NULL, ?, ?, 'scheduled')`,
      [gymId, `Occ ${uniq()}`, at, start.toFormat(SQL), start.plus({ hours: 1 }).toFormat(SQL)],
    );
  }
}

const search = (gymId: string, memberId: number, body: unknown) =>
  request.post(`/members/${memberId}/personal-training-slots/entries/search`)
    .set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId).send(body as object);

describe('Schedule rule search', () => {
  let gymId: string;
  let a: number; let b: number; let outsider: number;
  let sid: number; let duoSid: number;
  const weekday = DateTime.utc().plus({ days: 3 }).weekday;

  beforeAll(async () => {
    gymId = await createTestGym(`Rule Search ${uniq()}`);
    await createTestMembership(gymId, 'admin');
    await db.query('UPDATE gyms SET timezone = ? WHERE id = ?', ['UTC', gymId]);
    a = await member(gymId); b = await member(gymId); outsider = await member(gymId);
    await createTestFamily(gymId, a, [b]);

    sid = await service(gymId);
    await grantSessions(gymId, a, sid);
    // 10:00 holds one place a session (too few for two members); 12:00 holds five.
    await weeklyEvents(gymId, await activity(gymId, sid, 1), weekday, 10);
    await weeklyEvents(gymId, await activity(gymId, sid, 5), weekday, 12);

    duoSid = await service(gymId, 'booking_type, min_participants', ['family_only', 2]);
    await grantSessions(gymId, a, duoSid);
    await weeklyEvents(gymId, await activity(gymId, duoSid, 5), weekday, 16);
  });

  it('reports each service participant requirement on the grid read', async () => {
    const res = await request.get(`/members/${a}/personal-training-slots`).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);
    expect(res.status).toBe(200);
    const duo = res.body.professional_services.find((s: any) => s.professional_service_id === duoSid);
    expect(duo).toMatchObject({ booking_type: 'family_only', min_participants: 2 });
  });

  it('answers seven weekdays with the slots one member can take, inherited services included', async () => {
    const res = await search(gymId, a, { professional_service_id: sid, member_ids: [a] });
    expect(res.status).toBe(200);
    expect(res.body.days.map((d: any) => d.weekday)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    const day = res.body.days.find((d: any) => d.weekday === weekday);
    expect(day.slots.map((s: any) => s.start_time)).toEqual(['10:00', '12:00']);
    expect(res.body.days.filter((d: any) => d.weekday !== weekday).every((d: any) => d.slots.length === 0)).toBe(true);
    expect(res.body.offered).toBe(true);
  });

  it('keeps only slots with a free place for every selected member', async () => {
    const res = await search(gymId, a, { professional_service_id: sid, member_ids: [a, b] });
    expect(res.status).toBe(200);
    const day = res.body.days.find((d: any) => d.weekday === weekday);
    expect(day.slots.map((s: any) => s.start_time)).toEqual(['12:00']);
  });

  it('refuses a family_only service below its minimum, and searches it once met', async () => {
    const refused = await search(gymId, a, { professional_service_id: duoSid, member_ids: [a] });
    expect(refused.status).toBe(400);
    expect(refused.body).toMatchObject({ code: 'participants_below_minimum', min_participants: 2 });
    const ok = await search(gymId, a, { professional_service_id: duoSid, member_ids: [a, b] });
    expect(ok.status).toBe(200);
    expect(ok.body.days.find((d: any) => d.weekday === weekday).slots.map((s: any) => s.start_time)).toEqual(['16:00']);
  });

  it('refuses a member outside the family and a bad body, and writes nothing', async () => {
    const outside = await search(gymId, a, { professional_service_id: sid, member_ids: [a, outsider] });
    expect(outside.status).toBe(400);
    expect(outside.body.code).toBe('member_not_in_family');
    expect((await search(gymId, a, { member_ids: [a] })).status).toBe(400);
    expect((await search(gymId, a, { professional_service_id: 999999999, member_ids: [a] })).status).toBe(404);
    const { rows } = await db.query<any>('SELECT COUNT(*) AS n FROM member_recurring_slots WHERE gym_id = ?', [gymId]);
    expect(Number(rows[0].n)).toBe(0);
    const { rows: bookings } = await db.query<any>('SELECT COUNT(*) AS n FROM calendar_event_bookings WHERE gym_id = ?', [gymId]);
    expect(Number(bookings[0].n)).toBe(0);
  });

  it('is tenant isolated and needs auth', async () => {
    const other = await createTestGym(`Rule Search Other ${uniq()}`);
    await createTestMembership(other, 'admin');
    expect((await search(other, a, { professional_service_id: sid, member_ids: [a] })).status).toBe(404);
    const anon = await request.post(`/members/${a}/personal-training-slots/entries/search`).set('x-gym-id', gymId)
      .send({ professional_service_id: sid, member_ids: [a] });
    expect(anon.status).toBe(401);
  });
});
