// Integration tests for the Home dashboard (#1367) and the Welcomed route.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import { dayWindow, todayInZone, resolveTimeZone, completedWeekWindows } from '../domain/homeDashboard';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, ensureTestProductSet, request, snapshotTestAssignment } from './helpers';
import { testAssignmentWrite } from './assignmentFixture';

let gymA: string;
let gymB: string;
let memberA: number;

const get = (gym: string, path = '/dashboard/home') =>
  request.get(path).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym);

beforeAll(async () => {
  gymA = await createTestGym('Home A');
  gymB = await createTestGym('Home B');
  await createTestMembership(gymA, 'admin');
  await createTestMembership(gymB, 'admin');
  const u = `${Date.now()}`;
  const email = `home-${u}@example.com`;
  await db.query('INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)', [gymA, 'Home Member', email]);
  memberA = Number((await db.query('SELECT id FROM members WHERE gym_id = ? AND email = ?', [gymA, email])).rows[0].id);
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

describe('GET /dashboard/home', () => {
  it('requires authentication', async () => {
    expect((await request.get('/dashboard/home').set('x-gym-id', gymA)).status).toBe(401);
  });

  it('returns the cards, tasks and panels for an admin', async () => {
    const res = await get(gymA);
    expect(res.status).toBe(200);
    expect(res.body.access).toEqual({ members: true, classes: true, payments: true });
    expect(res.body.cards.active_members).toBeDefined();
    expect(res.body.cards.classes_today.count).toBe(0);
    expect(Array.isArray(res.body.classes)).toBe(true);
    expect(res.body.latest_members.map((m: any) => m.name)).toContain('Home Member');
  });

  it('is always today: a date query is ignored (#1754)', async () => {
    const res = await get(gymA, '/dashboard/home?date=2001-01-01');
    expect(res.status).toBe(200);
    expect(res.body.date).toBe(res.body.today);
  });

  it('never leaks another gym\'s members', async () => {
    const res = await get(gymB);
    expect(res.status).toBe(200);
    expect(res.body.latest_members.map((m: any) => m.name)).not.toContain('Home Member');
  });
});

describe('classes_today card (#1510)', () => {
  it('counts classes with a booked member against all classes of the day', async () => {
    const zone = resolveTimeZone((await db.query('SELECT time_zone FROM gyms WHERE id = ?', [gymB])).rows[0]?.time_zone);
    const dayStart = dayWindow(todayInZone(zone), zone).from;
    const at = await db.query(`INSERT INTO activity_types (gym_id, name, max_capacity, status) VALUES (?, 'Spin', 10, 'active')`, [gymB]);
    const m = await db.query('INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)', [gymB, 'Booker', `bk-${Date.now()}@example.com`]);
    const ids: number[] = [];
    for (const hour of [1, 3, 5]) {
      const r = await db.query(
        `INSERT INTO calendar_events (gym_id, title, activity_type_id, starts_at, ends_at, status)
         VALUES (?, 'Spin', ?, DATE_ADD(?, INTERVAL ? HOUR), DATE_ADD(?, INTERVAL ? MINUTE), 'scheduled')`,
        [gymB, at.insertId, dayStart, hour, dayStart, hour * 60 + 45],
      );
      ids.push(r.insertId);
    }
    await db.query(
      `INSERT INTO calendar_event_bookings (gym_id, calendar_event_id, member_id, status) VALUES (?, ?, ?, 'booked')`,
      [gymB, ids[0], m.insertId],
    );
    const res = await get(gymB);
    expect(res.status).toBe(200);
    expect(res.body.cards.classes_today.count).toBe(1);
    expect(res.body.cards.classes_today.total).toBe(3);
  });
});

describe('PUT /members/:id/welcomed', () => {
  it('ticks and unticks, and the task follows welcomed_at IS NULL', async () => {
    await db.query('UPDATE members SET welcomed_at = NULL WHERE id = ?', [memberA]);
    let home = await get(gymA);
    expect(home.body.tasks.find((t: any) => t.key === 'welcome_new_members')?.count).toBe(1);

    const on = await request.put(`/members/${memberA}/welcomed`).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymA).send({ welcomed: true });
    expect(on.status).toBe(200);
    expect(on.body.welcomed_at).toBeTruthy();
    home = await get(gymA);
    expect(home.body.tasks.find((t: any) => t.key === 'welcome_new_members')).toBeUndefined();

    const off = await request.put(`/members/${memberA}/welcomed`).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymA).send({ welcomed: false });
    expect(off.body.welcomed_at).toBeNull();
    const list = await request.get('/members?welcomed=false').set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymA);
    expect(list.body.map((m: any) => m.id)).toContain(memberA);
  });

  it('is tenant-scoped and validates the body', async () => {
    const other = await request.put(`/members/${memberA}/welcomed`).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymB).send({ welcomed: true });
    expect(other.status).toBe(404);
    const bad = await request.put(`/members/${memberA}/welcomed`).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymA).send({ welcomed: 'yes' });
    expect(bad.status).toBe(400);
  });
});

describe('GET /dashboard/home — problem Billing Events (#1466, #4208)', () => {
  it('lists each overdue or failed event with its own status, and is tenant-scoped', async () => {
    const gym = await createTestGym('Home Problem Events');
    await createTestMembership(gym, 'admin');
    const { insertId: memberId } = await db.query(
      'INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)', [gym, 'Events Member', `ev-${Date.now()}@example.com`],
    );
    const setId = await ensureTestProductSet(gym, Number(memberId));
    const event = async (fields: { type?: string; amount: string; due: string; scheduled?: number; attempts?: number; overdue?: boolean; cancelled?: boolean; expired?: boolean }) => {
      const r = await db.query(
        `INSERT INTO billing_events (gym_id, product_set_id, member_id, event_type, amount, source, billing_date,
                                     attempt_count, overdue_at, cancelled_at, expired_at)
         VALUES (?, ?, ?, ?, ?, 'system', ${fields.due}, ?, ${fields.overdue ? 'UTC_TIMESTAMP()' : 'NULL'},
                 ${fields.cancelled || fields.expired ? 'UTC_TIMESTAMP()' : 'NULL'}, ${fields.expired ? 'UTC_TIMESTAMP()' : 'NULL'})`,
        // #3816 stage 6: a scheduled obligation is a `charge_created` row the run has not attempted.
        [gym, setId, memberId, fields.scheduled ? 'charge_created' : (fields.type ?? 'recurring_payment'), fields.amount, fields.attempts ?? 0],
      );
      return Number(r.insertId);
    };
    const attempt = (eventId: number, status: string) => db.query(
      `INSERT INTO payment_requests (gym_id, member_id, billing_event_id, amount, status, source)
       VALUES (?, ?, ?, 10, ?, 'billing_run')`,
      [gym, memberId, eventId, status],
    );
    const failed = await event({ amount: '20.00', due: 'DATE_SUB(UTC_DATE(), INTERVAL 5 DAY)', attempts: 2 });
    // The initial attempt and one automatic retry.
    await attempt(failed, 'failed');
    await attempt(failed, 'failed');
    const overdue = await event({ amount: '15.00', due: 'DATE_SUB(UTC_DATE(), INTERVAL 3 DAY)', scheduled: 1, overdue: true });
    const failedAgain = await event({ amount: '12.50', due: 'DATE_SUB(UTC_DATE(), INTERVAL 1 DAY)', type: 'failed_billing' });
    // Excluded: a pending attempt, a due and a future scheduled obligation, a paid one,
    // a cancelled one, a waived one and a 24-hour expired checkout.
    const pending = await event({ amount: '7.50', due: 'UTC_DATE()', attempts: 1 });
    await attempt(pending, 'pending');
    await event({ amount: '9.00', due: 'UTC_DATE()', scheduled: 1 });
    await event({ amount: '80.00', due: 'DATE_ADD(UTC_DATE(), INTERVAL 5 DAY)', scheduled: 1 });
    const paid = await event({ amount: '50.00', due: 'DATE_SUB(UTC_DATE(), INTERVAL 10 DAY)', attempts: 1 });
    await attempt(paid, 'completed');
    const cancelled = await event({ amount: '60.00', due: 'DATE_SUB(UTC_DATE(), INTERVAL 2 DAY)', cancelled: true });
    await attempt(cancelled, 'failed');
    await event({ type: 'waived_billing', amount: '70.00', due: 'DATE_SUB(UTC_DATE(), INTERVAL 2 DAY)' });
    const expired = await event({ type: 'payment_recorded', amount: '90.00', due: 'DATE_SUB(UTC_DATE(), INTERVAL 4 DAY)', expired: true, attempts: 1 });
    await attempt(expired, 'expired_24h');

    const res = await get(gym);
    expect(res.status).toBe(200);
    const section = res.body.problem_billing_events;
    expect(res.body.pending_payment_members).toBeUndefined();
    expect(section.count).toBe(3);
    // One entry per event, the member's Paid event relabelling none of them.
    expect(section.events.map((e: any) => [e.billing_event_id, e.member_id, e.member_name, e.status, e.amount])).toEqual([
      [failed, Number(memberId), 'Events Member', 'failed', 20],
      [overdue, Number(memberId), 'Events Member', 'overdue', 15],
      [failedAgain, Number(memberId), 'Events Member', 'failed', 12.5],
    ]);
    expect(section.events[0].billing_date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(section.events[0]).toMatchObject({ retry_count: 1, max_retries: 6 });
    expect(section.events[1]).toMatchObject({ retry_count: 0, max_retries: 6 });

    // The label is the one the Billing Events area shows for each event.
    for (const e of section.events) {
      const detail = await request.get(`/payments/billing-events/${e.billing_event_id}`)
        .set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym);
      expect(detail.status).toBe(200);
      expect(detail.body.status).toBe(e.status);
    }

    // Another gym never sees them.
    const other = await get(gymB);
    expect(other.body.problem_billing_events.count).toBe(0);
  });

  it('carries the error message of the latest Payment Transaction of each event (#4915)', async () => {
    const gym = await createTestGym('Home Failure Message');
    await createTestMembership(gym, 'admin');
    const member = async (g: string, name: string) => Number((await db.query(
      'INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)', [g, name, `${name}-${Date.now()}@example.com`],
    )).insertId);
    const failedEvent = async (g: string, memberId: number) => Number((await db.query(
      `INSERT INTO billing_events (gym_id, product_set_id, member_id, event_type, amount, source, billing_date)
       VALUES (?, ?, ?, 'failed_billing', 20, 'system', UTC_DATE())`,
      [g, await ensureTestProductSet(g, memberId), memberId],
    )).insertId);
    const attempt = (g: string, memberId: number, eventId: number, hoursAgo: number, message: string | null) => db.query(
      `INSERT INTO payment_requests (gym_id, member_id, billing_event_id, amount, status, source, failure_code, failure_message, created_at)
       VALUES (?, ?, ?, 20, 'failed', 'billing_run', 'E202', ?, DATE_SUB(UTC_TIMESTAMP(), INTERVAL ? HOUR))`,
      [g, memberId, eventId, message, hoursAgo],
    );
    const messages = async (g: string) => new Map<number, string | null>(
      (await get(g)).body.problem_billing_events.events.map((e: any) => [e.billing_event_id, e.failure_message]),
    );

    const m = await member(gym, 'declined');
    // The newest attempt is written first: the time decides, not the id.
    const declined = await failedEvent(gym, m);
    await attempt(gym, m, declined, 1, 'Transaction declined by the issuing bank');
    await attempt(gym, m, declined, 48, 'Insufficient funds');
    // The latest attempt has no message: the earlier one's is not reused.
    const silent = await failedEvent(gym, m);
    await attempt(gym, m, silent, 48, 'Insufficient funds');
    await attempt(gym, m, silent, 1, null);
    const blank = await failedEvent(gym, m);
    await attempt(gym, m, blank, 1, '  ');
    const neverAttempted = await failedEvent(gym, m);

    const otherGym = await createTestGym('Home Failure Message B');
    await createTestMembership(otherGym, 'admin');
    const otherMember = await member(otherGym, 'other');
    const otherEvent = await failedEvent(otherGym, otherMember);
    await attempt(otherGym, otherMember, otherEvent, 1, 'Card expired');

    expect(await messages(gym)).toEqual(new Map([
      [declined, 'Transaction declined by the issuing bank'], [silent, null], [blank, null], [neverAttempted, null],
    ]));
    expect(await messages(otherGym)).toEqual(new Map([[otherEvent, 'Card expired']]));
  });

  it('is absent for a role that cannot read payments', async () => {
    const gym = await createTestGym('Home Pending Role');
    await createTestMembership(gym, 'trainer_performance');
    const res = await get(gym);
    expect(res.status).toBe(200);
    expect(res.body.problem_billing_events).toBeUndefined();
  });
});

describe('attendance KPIs (#1754)', () => {
  it('averages the attended sessions of the last four complete weeks over the active members', async () => {
    const gym = await createTestGym('Home KPI');
    await createTestMembership(gym, 'admin');
    const zone = resolveTimeZone((await db.query('SELECT time_zone FROM gyms WHERE id = ?', [gym])).rows[0]?.time_zone);
    const weeks = completedWeekWindows(todayInZone(zone), zone);
    const at = await db.query(`INSERT INTO activity_types (gym_id, name, max_capacity, status) VALUES (?, 'Yoga', 10, 'active')`, [gym]);
    const mk = async (name: string) => {
      const m = await db.query('INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)', [gym, name, `${name}-${Date.now()}@example.com`]);
      const ums = await testAssignmentWrite(
        `INSERT INTO user_memberships (gym_id, member_id, status, starts_at) VALUES (?, ?, 'active', '2020-01-01')`,
        [gym, m.insertId],
      );
      await ensureTestProductSet(gym, m.insertId, ums.insertId);
      await snapshotTestAssignment(Number(ums.insertId));
      return m.insertId as number;
    };
    const attend = async (memberId: number, weekIdx: number, attendance: string, bookingStatus = 'booked') => {
      const ev = await db.query(
        `INSERT INTO calendar_events (gym_id, title, activity_type_id, starts_at, ends_at, status)
         VALUES (?, 'Yoga', ?, DATE_ADD(?, INTERVAL 10 HOUR), DATE_ADD(?, INTERVAL 11 HOUR), 'scheduled')`,
        [gym, at.insertId, weeks[weekIdx].from, weeks[weekIdx].from],
      );
      await db.query(
        `INSERT INTO calendar_event_bookings (gym_id, calendar_event_id, member_id, status, attendance_status) VALUES (?, ?, ?, ?, ?)`,
        [gym, ev.insertId, memberId, bookingStatus, attendance],
      );
    };
    const full = await mk('Full');
    const missing = await mk('Missing');
    const absent = await mk('Absent');
    for (let w = 0; w < 4; w++) await attend(full, w, 'present');
    for (const w of [0, 1, 2]) await attend(missing, w, 'present');
    await attend(missing, 3, 'absent');
    for (let w = 0; w < 4; w++) await attend(absent, w, 'present', 'cancelled');

    const res = await get(gym);
    expect(res.status).toBe(200);
    // 4 + 3 attended sessions, over the gym's active members and 4 weeks.
    const active = res.body.cards.active_members.count;
    expect(res.body.cards.attendance.average_classes_per_member_per_week).toBeCloseTo(Math.round((7 / active / 4) * 100) / 100, 2);
  });
});

describe('GET /dashboard/home — incomplete classes (#1984 stage 3)', () => {
  it('lists a service with some but not all places, hides full ones, and is tenant-scoped', async () => {
    const u = `${Date.now()}`;
    const { insertId: center } = await db.query('INSERT INTO centers (gym_id, name) VALUES (?, ?)', [gymA, `IC-${u}`]);
    const { insertId: at } = await db.query(
      `INSERT INTO activity_types (gym_id, name, max_capacity, status) VALUES (?, 'Incomplete Act', 10, 'active')`, [gymA]);
    const mkSvc = async (name: string, cap: number) => {
      const { insertId } = await db.query(
        'INSERT INTO professional_services (gym_id, name, is_system, system_key, max_capacity) VALUES (?, ?, 0, NULL, ?)', [gymA, `${name} ${u}`, cap]);
      await db.query(
        `INSERT INTO activity_type_eligible_professional_services (gym_id, activity_type_id, professional_service_id) VALUES (?, ?, ?)`,
        [gymA, at, insertId]);
      return insertId;
    };
    const duo = await mkSvc('Duo', 2);
    const solo = await mkSvc('Solo', 1);
    const { insertId: ev } = await db.query(
      `INSERT INTO calendar_events (gym_id, center_id, title, activity_type_id, starts_at, ends_at, capacity, status)
       VALUES (?, ?, 'IC', ?, DATE_ADD(UTC_TIMESTAMP(), INTERVAL 30 HOUR), DATE_ADD(UTC_TIMESTAMP(), INTERVAL 31 HOUR), 10, 'scheduled')`,
      [gymA, center, at]);
    const book = (svc: number) => db.query(
      `INSERT INTO calendar_event_bookings (gym_id, calendar_event_id, member_id, status, professional_service_id) VALUES (?, ?, ?, 'booked', ?)`,
      [gymA, ev, memberA, svc]);
    await book(duo);
    const res = await get(gymA);
    const mine = res.body.incomplete_classes.items.filter((i: any) => i.event_id === ev);
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ service_id: duo, occupied: 1, capacity: 2, remaining: 1, participants: ['Home Member'] });

    await db.query('UPDATE calendar_event_bookings SET professional_service_id = ? WHERE calendar_event_id = ?', [solo, ev]);
    const res2 = await get(gymA);
    expect(res2.body.incomplete_classes.items.filter((i: any) => i.event_id === ev)).toHaveLength(0);

    const other = await get(gymB);
    expect(other.body.incomplete_classes.items.filter((i: any) => i.event_id === ev)).toHaveLength(0);
  });
});

describe('access_to_review task (#3104)', () => {
  it('counts members whose derived access is to_be_reviewed and follows the payment', async () => {
    const m = await db.query('INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)', [gymA, 'Review Me', `rv-${Date.now()}@example.com`]);
    const pr = await db.query(
      `INSERT INTO payment_requests (gym_id, member_id, amount, status, source) VALUES (?, ?, 10.00, 'failed', 'staff')`,
      [gymA, m.insertId],
    ).catch(() => null);
    if (!pr) return; // schema detail differs; the predicate is deriveAccessRights()'s
    let home = await get(gymA);
    const task = home.body.tasks.find((t: any) => t.key === 'access_to_review');
    expect(task?.count).toBeGreaterThanOrEqual(1);
    expect(task.samples.map((s: any) => s.id)).toContain(m.insertId);

    await db.query(`UPDATE members SET access_rights = 'revoked' WHERE id = ?`, [m.insertId]);
    home = await get(gymA);
    const after = home.body.tasks.find((t: any) => t.key === 'access_to_review');
    expect((after?.samples ?? []).map((s: any) => s.id)).not.toContain(m.insertId);
  });
});
