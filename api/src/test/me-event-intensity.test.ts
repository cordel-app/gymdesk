// #4879: the Members App reads the event's own intensity, in the Calendar /
// upcoming bookings (GET /me/schedule) and in past bookings (GET /me/activity-history).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, TEST_USER_ID, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';

let gymId: string;
const ids: Record<string, number> = {};

async function insertEvent(activityId: number, startsInHours: number, intensity: number | null) {
  return (await db.query(
    `INSERT INTO calendar_events (gym_id, title, activity_type_id, starts_at, ends_at, status, capacity, intensity_level)
     VALUES (?, 'Ev', ?, DATE_ADD(UTC_TIMESTAMP(), INTERVAL ? HOUR), DATE_ADD(UTC_TIMESTAMP(), INTERVAL ? HOUR), 'scheduled', 10, ?)`,
    [gymId, activityId, startsInHours, startsInHours + 1, intensity],
  )).insertId as number;
}

beforeAll(async () => {
  gymId = await createTestGym('Event Intensity Gym');
  await createTestMembership(gymId, 'member');
  await db.query(
    `INSERT INTO members (gym_id, name, email, clerk_user_id) VALUES (?, 'Me', ?, ?)
     ON DUPLICATE KEY UPDATE gym_id = VALUES(gym_id), email = VALUES(email)`,
    [gymId, `ei-${Date.now()}@test.com`, TEST_USER_ID],
  );
  const { rows } = await db.query<{ id: number }>('SELECT id FROM members WHERE gym_id = ?', [gymId]);
  await db.query('INSERT INTO centers (gym_id, name) VALUES (?, ?)', [gymId, `Center-${Date.now()}`]);
  // The Activity's own intensity (2) must never stand in for the event's.
  const activity = (await db.query(
    `INSERT INTO activity_types (gym_id, name, intensity_level) VALUES (?, 'Spin', 2)`, [gymId])).insertId;
  ids.set = await insertEvent(activity, 24, 4);
  ids.unset = await insertEvent(activity, 26, null);
  ids.past = await insertEvent(activity, -48, 5);
  await db.query(
    `INSERT INTO calendar_event_bookings (gym_id, calendar_event_id, member_id, status) VALUES (?, ?, ?, 'booked')`,
    [gymId, ids.past, rows[0].id],
  );
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

const get = (path: string) => request.get(path).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);

describe('the event intensity a member reads', () => {
  it("GET /me/schedule reports the event's own, and null when it has none", async () => {
    const res = await get('/me/schedule');
    expect(res.status).toBe(200);
    const by = (id: number) => res.body.find((s: any) => s.id === id);
    expect(by(ids.set).intensity_level).toBe(4);
    expect(by(ids.unset).intensity_level).toBeNull();
  });

  it('GET /me/activity-history reports it on a past booking', async () => {
    const res = await get('/me/activity-history');
    expect(res.status).toBe(200);
    expect(res.body.items.find((i: any) => i.entity_id === ids.past).intensity_level).toBe(5);
  });
});
