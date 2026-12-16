/**
 * #4544: a standalone Calendar Event (no Activity) is configured directly — its
 * own type, intensity and Waitlist — and its Space and Trainer are judged by the
 * rules an Activity occurrence's are. Scenarios are the issue's acceptance
 * criteria, through `POST` / `PUT /calendar-events`.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import {
  cleanupTestGyms, createTestGym, createTestMembership, createTestStaffForMembership, request, TEST_AUTH_HEADER,
} from './helpers';

const BASE = '/calendar-events';
let gymId: string;
let otherGymId: string;
let centerA: number;
let centerB: number;
let spaceA: number;          // belongs to centerA
let spaceNoCenter: number;   // belongs to no Center
let inactiveSpace: number;
let trainerId: number;
let activityId: number;
let slot = 0;

function headers(gid = gymId) {
  return { Authorization: TEST_AUTH_HEADER, 'x-gym-id': gid };
}

/** A fresh one-hour slot per event, so no conflict check couples two tests. */
function times() {
  slot += 2;
  const start = new Date(Date.UTC(2031, 0, 1, 0, 0, 0) + slot * 3_600_000);
  const end = new Date(start.getTime() + 3_600_000);
  return { starts_at: start.toISOString(), ends_at: end.toISOString() };
}

beforeAll(async () => {
  gymId = await createTestGym('Standalone Event Gym');
  otherGymId = await createTestGym('Standalone Event Other Gym');
  await createTestMembership(gymId, 'admin');
  await createTestMembership(otherGymId, 'admin');

  ({ insertId: centerA } = await db.query(`INSERT INTO centers (gym_id, name, status) VALUES (?, 'Center A', 'active')`, [gymId]));
  ({ insertId: centerB } = await db.query(`INSERT INTO centers (gym_id, name, status) VALUES (?, 'Center B', 'active')`, [gymId]));
  ({ insertId: spaceA } = await db.query(
    `INSERT INTO spaces (gym_id, center_id, name, capacity, status) VALUES (?, ?, 'Studio A', 10, 'active')`, [gymId, centerA]));
  ({ insertId: spaceNoCenter } = await db.query(
    `INSERT INTO spaces (gym_id, name, capacity, status) VALUES (?, 'Roof', 10, 'active')`, [gymId]));
  ({ insertId: inactiveSpace } = await db.query(
    `INSERT INTO spaces (gym_id, name, capacity, status) VALUES (?, 'Closed room', 10, 'inactive')`, [gymId]));

  const { insertId: tm } = await db.query(
    `INSERT INTO gym_memberships (user_id, gym_id, role, status, name) VALUES (?, ?, 'trainer_performance', 'active', 'Coach S')`,
    [`standalone-trainer-${Date.now()}`, gymId],
  );
  trainerId = tm;
  await createTestStaffForMembership(gymId, trainerId, 'Coach', 'S');

  ({ insertId: activityId } = await db.query(
    `INSERT INTO activity_types (gym_id, name, duration_minutes, status, intensity_level) VALUES (?, 'Yoga', 60, 'active', 4)`,
    [gymId],
  ));
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

describe('POST /calendar-events — a standalone event configured directly (#4544)', () => {
  it('stores the type, Center, Space, Trainer, intensity and Waitlist it is given, unlinked to any Activity', async () => {
    const res = await request.post(BASE).set(headers()).send({
      title: 'Open day', ...times(), event_type: 'public', capacity: 12,
      center_id: centerA, space_id: spaceA, trainer_membership_id: trainerId,
      intensity_level: 3, waitlist_mode: 'open',
    });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      activity_type_id: null, event_type: 'public', capacity: 12,
      center_id: centerA, space_id: spaceA, trainer_membership_id: trainerId,
      intensity_level: 3, waitlist_mode: 'open',
    });
  });

  it('starts with no intensity and no Waitlist of its own when none is sent', async () => {
    const res = await request.post(BASE).set(headers()).send({ title: 'Bare', ...times(), event_type: 'private' });
    expect(res.status).toBe(201);
    expect(res.body.intensity_level).toBeNull();
    expect(res.body.waitlist_mode).toBeNull();
  });

  it('refuses an intensity outside 1–5 and an unknown Waitlist mode', async () => {
    const a = await request.post(BASE).set(headers()).send({ title: 'X', ...times(), event_type: 'public', intensity_level: 6 });
    expect(a.status).toBe(400);
    const b = await request.post(BASE).set(headers()).send({ title: 'X', ...times(), event_type: 'public', waitlist_mode: 'sometimes' });
    expect(b.status).toBe(400);
  });

  it('refuses a Space that belongs to another Center, and takes one with no Center anywhere', async () => {
    const wrong = await request.post(BASE).set(headers()).send({
      title: 'Mismatch', ...times(), event_type: 'public', center_id: centerB, space_id: spaceA,
    });
    expect(wrong.status).toBe(400);
    expect(wrong.body.error).toMatch(/center/i);

    const anywhere = await request.post(BASE).set(headers()).send({
      title: 'Roof party', ...times(), event_type: 'public', center_id: centerB, space_id: spaceNoCenter,
    });
    expect(anywhere.status).toBe(201);
  });

  it('refuses an inactive Space, another gym\'s Space and a Trainer who is not assignable', async () => {
    const inactive = await request.post(BASE).set(headers()).send({ title: 'X', ...times(), event_type: 'public', space_id: inactiveSpace });
    expect(inactive.status).toBe(400);

    const foreign = await request.post(BASE).set(headers(otherGymId)).send({ title: 'X', ...times(), event_type: 'public', space_id: spaceA });
    expect(foreign.status).toBe(400);

    const { insertId: stranger } = await db.query(
      `INSERT INTO gym_memberships (user_id, gym_id, role, status, name) VALUES (?, ?, 'front_desk', 'active', 'No staff record')`,
      [`standalone-stranger-${Date.now()}`, gymId],
    );
    const trainer = await request.post(BASE).set(headers()).send({ title: 'X', ...times(), event_type: 'public', trainer_membership_id: stranger });
    expect(trainer.status).toBe(400);
  });

  it('keeps the Activity-based path: an entry naming an Activity still copies its intensity', async () => {
    const res = await request.post(BASE).set(headers()).send({ title: 'Yoga', ...times(), activity_type_id: activityId, event_type: 'public' });
    expect(res.status).toBe(201);
    const { rows } = await db.query<{ intensity_level: number | null }>('SELECT intensity_level FROM calendar_events WHERE id = ?', [res.body.id]);
    expect(rows[0].intensity_level).toBe(4);
  });
});

describe('PUT /calendar-events/:id — editing a standalone event (#4544)', () => {
  async function create(extra: Record<string, unknown> = {}) {
    const res = await request.post(BASE).set(headers()).send({ title: 'Editable', ...times(), event_type: 'public', ...extra });
    expect(res.status).toBe(201);
    return res.body.id as number;
  }

  it('sets, keeps and clears the intensity and Waitlist', async () => {
    const id = await create({ intensity_level: 2, waitlist_mode: 'closed' });

    const kept = await request.put(`${BASE}/${id}`).set(headers()).send({ title: 'Renamed' });
    expect(kept.status).toBe(200);
    expect(kept.body).toMatchObject({ intensity_level: 2, waitlist_mode: 'closed' });

    const set = await request.put(`${BASE}/${id}`).set(headers()).send({ intensity_level: 5, waitlist_mode: 'open' });
    expect(set.body).toMatchObject({ intensity_level: 5, waitlist_mode: 'open' });

    const cleared = await request.put(`${BASE}/${id}`).set(headers()).send({ intensity_level: null });
    expect(cleared.body.intensity_level).toBeNull();
  });

  it('refuses moving the Center away from the Space it holds', async () => {
    const id = await create({ center_id: centerA, space_id: spaceA });
    const res = await request.put(`${BASE}/${id}`).set(headers()).send({ center_id: centerB });
    expect(res.status).toBe(400);
  });

  it('does not refuse an unrelated edit of an event whose Space has since been deactivated', async () => {
    const { insertId: room } = await db.query(
      `INSERT INTO spaces (gym_id, name, capacity, status) VALUES (?, 'Soon closed', 10, 'active')`, [gymId]);
    const id = await create({ space_id: room });
    await db.query(`UPDATE spaces SET status = 'inactive' WHERE id = ?`, [room]);
    const res = await request.put(`${BASE}/${id}`).set(headers()).send({ space_id: room, title: 'Still here' });
    expect(res.status).toBe(200);
    expect(res.body.title).toBe('Still here');
  });

  it('disabling the Waitlist removes the members queued on it', async () => {
    const id = await create({ waitlist_mode: 'open' });
    const { insertId: memberId } = await db.query(
      `INSERT INTO members (gym_id, name, email) VALUES (?, 'Queued', ?)`, [gymId, `queued-${Date.now()}@example.com`]);
    await db.query(
      `INSERT INTO calendar_event_bookings (gym_id, member_id, calendar_event_id, status, waitlist_position, waitlisted_at)
       VALUES (?, ?, ?, 'waitlisted', 1, UTC_TIMESTAMP())`,
      [gymId, memberId, id],
    );
    const res = await request.put(`${BASE}/${id}`).set(headers()).send({ waitlist_mode: 'disabled' });
    expect(res.status).toBe(200);
    const { rows } = await db.query<{ status: string }>(
      'SELECT status FROM calendar_event_bookings WHERE calendar_event_id = ? AND member_id = ?', [id, memberId]);
    expect(rows[0].status).toBe('cancelled');
  });

  it('answers 404 for another gym\'s event', async () => {
    const id = await create();
    const res = await request.put(`${BASE}/${id}`).set(headers(otherGymId)).send({ intensity_level: 1 });
    expect(res.status).toBe(404);
  });
});
