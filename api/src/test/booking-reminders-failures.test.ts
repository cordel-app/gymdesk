// #4527 — a reminder whose notification could not be written is a `failed` outcome of the
// Booking Reminders run: it does not vanish from the totals, it costs only its own gym's
// reminders, and the next pass retries it.
//
// An insert failure cannot be produced against a healthy MySQL, so this file — and only this
// file — replaces the notification writer for one designated gym and lets every other gym
// through to the real writer. Everything else (the candidate query, the run log, the HTTP
// route) is the real stack.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { db } from '../infra/db';
import { cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';

const failing = vi.hoisted(() => ({ gymId: null as string | null }));

vi.mock('../infra/notifications', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../infra/notifications')>();
  return {
    ...actual,
    recordNotifications: vi.fn(async (gymId: string, rows: Parameters<typeof actual.recordNotifications>[1]) => {
      if (gymId === failing.gymId) throw new Error('simulated insert failure');
      return actual.recordNotifications(gymId, rows);
    }),
  };
});

const SECRET = 'test-booking-reminders-failures-secret';
const REMINDER = 'booking_reminder_2h';
const run = () => request.post('/booking-reminders/run').set('X-Internal-Secret', SECRET);

let okGym: string;
let badGym: string;
let okMember: number;
let badMember: number;

async function bookedSoon(gymId: string): Promise<number> {
  const { insertId: centerId } = await db.query(
    `INSERT INTO centers (gym_id, name, status) VALUES (?, 'Failures Center', 'active')`, [gymId]);
  const { insertId: eventId } = await db.query(
    `INSERT INTO calendar_events (gym_id, center_id, title, starts_at, ends_at, status)
     VALUES (?, ?, 'Failures Class', DATE_ADD(UTC_TIMESTAMP(), INTERVAL 45 MINUTE), DATE_ADD(UTC_TIMESTAMP(), INTERVAL 105 MINUTE), 'scheduled')`,
    [gymId, centerId]);
  const { insertId: memberId } = await db.query(
    'INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)',
    [gymId, 'Failures Member', `br-fail-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@test.com`]);
  await db.query(
    `INSERT INTO calendar_event_bookings (gym_id, center_id, member_id, calendar_event_id, status, attendance_status, booked_at)
     VALUES (?, ?, ?, ?, 'booked', 'pending', UTC_TIMESTAMP())`, [gymId, centerId, memberId, eventId]);
  return Number(memberId);
}

async function reminderCount(memberId: number): Promise<number> {
  const { rows } = await db.query<{ n: number }>(
    'SELECT COUNT(*) AS n FROM member_notifications WHERE member_id = ? AND type = ?', [memberId, REMINDER]);
  return Number(rows[0].n);
}

beforeAll(async () => {
  process.env.INTERNAL_JOBS_SECRET = SECRET;
  okGym = await createTestGym('BR Failures OK Gym');
  badGym = await createTestGym('BR Failures Bad Gym');
  await createTestMembership(okGym, 'admin');
  await createTestMembership(badGym, 'admin');
  okMember = await bookedSoon(okGym);
  badMember = await bookedSoon(badGym);
  failing.gymId = badGym;
});

afterAll(async () => {
  delete process.env.INTERNAL_JOBS_SECRET;
  await cleanupTestGyms();
  await db.end();
});

describe('Booking Reminders: a failed notification write (#4527)', () => {
  it('counts the failed candidate as failed, keeps the equation, and writes the other gym', async () => {
    const res = await run();
    expect(res.status).toBe(200);
    expect(res.body.failed).toBeGreaterThanOrEqual(1);
    expect(res.body.failures).toEqual(expect.arrayContaining([
      { gym_id: badGym, error: 'simulated insert failure' },
    ]));
    const m = res.body.metrics;
    expect(m.updated + m.skipped + m.deleted).toBe(0);
    expect(m.processed).toBe(m.created + m.failed);
    expect(res.body.processed).toBe(m.processed);

    expect(await reminderCount(okMember)).toBe(1);
    expect(await reminderCount(badMember)).toBe(0);

    // The completed run is a Warning in Cordel → Jobs, and its stored metrics are the body's.
    const { rows } = await db.query<{ status: string; details: any }>(
      `SELECT status, details FROM job_run_log WHERE job = 'booking_reminders' AND run_mode IS NULL ORDER BY id DESC LIMIT 1`);
    expect(rows[0].status).toBe('completed');
    const details = typeof rows[0].details === 'string' ? JSON.parse(rows[0].details) : rows[0].details;
    expect(details.metrics).toEqual(m);
  });

  it('the next pass retries the candidate that failed', async () => {
    failing.gymId = null;
    const res = await run();
    expect(res.status).toBe(200);
    expect(await reminderCount(badMember)).toBe(1);
    expect(await reminderCount(okMember)).toBe(1);
  });
});
