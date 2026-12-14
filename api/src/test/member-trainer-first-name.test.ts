// #4372 — the Members App shows a trainer's first name only. Integration tests
// over the member-facing reads (calendar, details, My Bookings, My Next
// Bookings, the trainer filter and the booking reminder) plus the admin read,
// which keeps the full name.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { verifyToken } from '@clerk/backend';
import { db } from '../infra/db';
import { reminderCandidatesParams, reminderCandidatesSql } from '../domain/bookingReminders';
import {
  TEST_AUTH_HEADER, TEST_USER_ID, cleanupTestGyms, createTestGym, createTestMembership, request,
} from './helpers';

let gymId: string;
let memberId: number;
let staffTrainerId: number;
let loginOnlyTrainerId: number;
let staffEventId: number;
let loginOnlyEventId: number;

async function createTrainerMembership(name: string): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO gym_memberships (user_id, gym_id, role, status, name)
     VALUES (?, ?, 'trainer_performance', 'active', ?)`,
    [`trainer-4372-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, gymId, name],
  );
  return insertId;
}

async function createEvent(activityTypeId: number, trainerId: number, inMinutes: number): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO calendar_events
       (gym_id, title, activity_type_id, trainer_membership_id, starts_at, ends_at, status)
     VALUES (?, 'Trainer Session', ?, ?, DATE_ADD(UTC_TIMESTAMP(), INTERVAL ? MINUTE),
             DATE_ADD(UTC_TIMESTAMP(), INTERVAL ? MINUTE), 'scheduled')`,
    [gymId, activityTypeId, trainerId, inMinutes, inMinutes + 60],
  );
  return insertId;
}

beforeAll(async () => {
  gymId = await createTestGym('Trainer First Name Gym');
  await createTestMembership(gymId, 'member');
  await db.query(
    `INSERT INTO members (gym_id, name, email, clerk_user_id)
     VALUES (?, 'First Name Member', ?, ?)
     ON DUPLICATE KEY UPDATE gym_id = VALUES(gym_id), email = VALUES(email), deleted_at = NULL`,
    [gymId, `trainer-first-name-${Date.now()}@test.com`, TEST_USER_ID],
  );
  const { rows } = await db.query<{ id: number }>('SELECT id FROM members WHERE clerk_user_id = ?', [TEST_USER_ID]);
  memberId = rows[0].id;

  const { insertId: atId } = await db.query(
    `INSERT INTO activity_types (gym_id, name, max_capacity, status) VALUES (?, ?, 10, 'active')`,
    [gymId, `AT-4372-${Date.now()}`],
  );

  // A given name of two words, and two surnames: the Staff record's own
  // first name is what the member sees, whole.
  staffTrainerId = await createTrainerMembership('María José García López');
  await db.query(
    `INSERT INTO staff
       (gym_id, gym_membership_id, first_name, last_name, email, profile,
        employment_status, current_status, hire_date)
     VALUES (?, ?, 'María José', 'García López', ?, 'Personal Trainer', 'active', 'available', '2026-01-01')`,
    [gymId, staffTrainerId, `maria.jose.${Date.now()}@example.com`],
  );
  // A login with no Staff record behind it: the first word of its name.
  loginOnlyTrainerId = await createTrainerMembership('Jorge Grimson');

  staffEventId = await createEvent(atId, staffTrainerId, 60);
  loginOnlyEventId = await createEvent(atId, loginOnlyTrainerId, 24 * 60);
  await db.query(
    `INSERT INTO calendar_event_bookings (gym_id, calendar_event_id, member_id, status, booked_at)
     VALUES (?, ?, ?, 'booked', UTC_TIMESTAMP()), (?, ?, ?, 'booked', UTC_TIMESTAMP())`,
    [gymId, staffEventId, memberId, gymId, loginOnlyEventId, memberId],
  );
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

const asMember = (path: string) =>
  request.get(path).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);

describe('#4372: a trainer is shown to members by their first name', () => {
  it('GET /me/schedule (Calendar, event details, My Bookings, My Next Bookings)', async () => {
    const res = await asMember('/me/schedule');
    expect(res.status).toBe(200);
    const byId = new Map((res.body as any[]).map((s) => [s.id, s]));
    expect(byId.get(staffEventId)?.trainer_name).toBe('María José');
    expect(byId.get(loginOnlyEventId)?.trainer_name).toBe('Jorge');
  });

  it('GET /me/upcoming', async () => {
    const res = await asMember('/me/upcoming');
    expect(res.status).toBe(200);
    const names = (res.body as any[])
      .filter((b) => b.entity_id === staffEventId || b.entity_id === loginOnlyEventId)
      .map((b) => b.trainer_name)
      .sort();
    expect(names).toEqual(['Jorge', 'María José']);
  });

  it('GET /me/trainers (the Calendar trainer filter)', async () => {
    const res = await asMember('/me/trainers');
    expect(res.status).toBe(200);
    const row = (res.body as any[]).find((t) => t.id === staffTrainerId);
    expect(row?.name).toBe('María José');
  });

  it('the booking reminder payload carries the first name', async () => {
    const { rows } = await db.query<{ calendar_event_id: number; trainer_name: string | null }>(
      reminderCandidatesSql(100, { gymScoped: true }),
      reminderCandidatesParams(120, gymId),
    );
    const candidate = rows.find((r) => r.calendar_event_id === staffEventId);
    expect(candidate?.trainer_name).toBe('María José');
  });

  it('a blank trainer name reads as no trainer, never an empty string', async () => {
    await db.query('UPDATE gym_memberships SET name = ? WHERE id = ?', ['   ', loginOnlyTrainerId]);
    const res = await asMember('/me/schedule');
    const row = (res.body as any[]).find((s) => s.id === loginOnlyEventId);
    expect(row?.trainer_name).toBeNull();
    await db.query('UPDATE gym_memberships SET name = ? WHERE id = ?', ['Jorge Grimson', loginOnlyTrainerId]);
  });

  it('the Admin keeps the full name', async () => {
    vi.mocked(verifyToken).mockResolvedValueOnce({ sub: 'admin-4372' } as any);
    await createTestMembership(gymId, 'admin', 'admin-4372');
    const res = await request
      .get(`/class-sessions/${staffEventId}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(200);
    expect(res.body.trainer_name).toBe('María José García López');
  });
});
