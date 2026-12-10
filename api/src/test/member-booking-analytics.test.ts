// #4217 stage 2 — GET /members/:memberId/bookings/analytics: the Bookings tab overview.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DateTime } from 'luxon';
import { db } from '../infra/db';
import { weekStartOf } from '../domain/memberBookingAnalytics';
import { cleanupTestGyms, createTestGym, createTestMembership, request, TEST_AUTH_HEADER } from './helpers';

let gymId: string;
let otherGymId: string;
let memberId: number;
let emptyMemberId: number;
const activities: Record<string, number> = {};

const staff = (req: any, gid = gymId) => req.set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gid);
const sqlAt = (dt: DateTime) => dt.toUTC().toFormat('yyyy-LL-dd HH:mm:ss');

async function member(gid: string, name: string): Promise<number> {
  const { insertId } = await db.query(
    'INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)',
    [gid, name, `mba-${Date.now()}-${Math.random().toString(36).slice(2, 7)}@test.com`],
  );
  return insertId;
}
async function activity(name: string): Promise<number> {
  return (await db.query(
    `INSERT INTO activity_types (gym_id, name, duration_minutes, max_capacity, status) VALUES (?, ?, 60, 10, 'active')`,
    [gymId, name],
  )).insertId;
}
async function session(activityId: number, at: DateTime, status = 'scheduled'): Promise<number> {
  const startsAt = sqlAt(at);
  return (await db.query(
    `INSERT INTO calendar_events (gym_id, title, activity_type_id, capacity, starts_at, ends_at, status)
     VALUES (?, '', ?, 10, ?, DATE_ADD(?, INTERVAL 1 HOUR), ?)`,
    [gymId, activityId, startsAt, startsAt, status],
  )).insertId;
}
async function book(ev: number, status: string, attendance = 'pending'): Promise<void> {
  await db.query(
    'INSERT INTO calendar_event_bookings (gym_id, calendar_event_id, member_id, status, attendance_status) VALUES (?, ?, ?, ?, ?)',
    [gymId, ev, memberId, status, attendance],
  );
}

const now = DateTime.utc().startOf('hour');
const lastWeek = now.minus({ days: 7 }).startOf('day').plus({ hours: 8 });
const nextWeek = now.plus({ days: 7 }).startOf('day').plus({ hours: 8 });

beforeAll(async () => {
  gymId = await createTestGym('Member Booking Analytics Gym');
  otherGymId = await createTestGym('Member Booking Analytics Other Gym');
  await createTestMembership(gymId, 'admin');
  await createTestMembership(otherGymId, 'admin');
  await db.query(`UPDATE gyms SET time_zone = 'UTC', first_day_of_week = 1 WHERE id = ?`, [gymId]);
  memberId = await member(gymId, 'Analytics Member');
  emptyMemberId = await member(gymId, 'Empty Member');
  activities.yoga = await activity('Yoga');
  activities.boxing = await activity('Boxing');
  activities.pilates = await activity('Pilates');

  // Last week: two attended Yoga, one absent Boxing, one attended Boxing on a cancelled event.
  await book(await session(activities.yoga, lastWeek), 'booked', 'present');
  await book(await session(activities.yoga, lastWeek.plus({ hours: 2 })), 'booked', 'present');
  await book(await session(activities.boxing, lastWeek.plus({ hours: 3 })), 'booked', 'absent');
  await book(await session(activities.boxing, lastWeek.plus({ hours: 4 }), 'cancelled'), 'booked', 'present');
  // Long ago (outside the weekly window, inside the all-time ranking): one attended Boxing.
  await book(await session(activities.boxing, now.minus({ years: 2 })), 'booked', 'present');
  // Next week: a Pre-booked Pilates, a waiting-list Yoga and a cancelled booking.
  await book(await session(activities.pilates, nextWeek), 'pre_booked');
  await book(await session(activities.yoga, nextWeek.plus({ hours: 2 })), 'waitlisted');
  await book(await session(activities.yoga, nextWeek.plus({ hours: 3 })), 'cancelled');
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

describe('GET /members/:memberId/bookings/analytics (#4217 stage 2)', () => {
  it('rejects an unauthenticated request', async () => {
    await request.get(`/members/${memberId}/bookings/analytics`).set('x-gym-id', gymId).expect(401);
  });

  it('does not reveal a member of another gym', async () => {
    await staff(request.get(`/members/${memberId}/bookings/analytics`), otherGymId).expect(404);
  });

  it('totals booked (Pre-booked included) and attended (present only) per gym-local week', async () => {
    const res = await staff(request.get(`/members/${memberId}/bookings/analytics`)).expect(200);
    const today = now.toISODate()!;
    expect(res.body.today).toBe(DateTime.utc().toISODate());
    expect(res.body.time_zone).toBe('UTC');
    const week = (at: DateTime) => res.body.weeks.find((w: any) => w.week_start === weekStartOf(at.toISODate()!, 1));
    expect(week(lastWeek)).toMatchObject({ booked: 3, attended: 2 });
    expect(week(nextWeek)).toMatchObject({ booked: 1, attended: 0 });
    // The current week is on the chart, so the Today marker has a week to sit on.
    expect(res.body.weeks.some((w: any) => w.week_start === weekStartOf(today, 1))).toBe(true);
    const totalBooked = res.body.weeks.reduce((s: number, w: any) => s + w.booked, 0);
    expect(totalBooked).toBe(4);
  });

  it('ranks the Top activities by attendance and shares their own total', async () => {
    const res = await staff(request.get(`/members/${memberId}/bookings/analytics`)).expect(200);
    expect(res.body.top_activities.map((a: any) => [a.name, a.attended])).toEqual([['Yoga', 2], ['Boxing', 1]]);
    expect(res.body.top_activities_total).toBe(3);
    expect(res.body.top_activities.map((a: any) => a.share)).toEqual([66.7, 33.3]);
  });

  it('answers empty weeks and no ranking for a member with no bookings', async () => {
    const res = await staff(request.get(`/members/${emptyMemberId}/bookings/analytics`)).expect(200);
    expect(res.body.weeks.length).toBeGreaterThan(0);
    expect(res.body.weeks.every((w: any) => w.booked === 0 && w.attended === 0)).toBe(true);
    expect(res.body.top_activities).toEqual([]);
    expect(res.body.top_activities_total).toBe(0);
  });
});
