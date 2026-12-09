// #4152: an Activity's Buffer Time — persisted on the Activity, used for slot
// generation and the occupied interval, never part of the class members see.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import { cleanupTestGyms, createTestGym, createTestMembership, request, TEST_AUTH_HEADER } from './helpers';

let gymId: string;
let spaceId: number;

const as = <T extends { set: (k: string, v: string) => T }>(r: T) =>
  r.set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);

/** The next Monday strictly after today (UTC), so every occurrence is in the future. */
function nextMonday(): string {
  const d = new Date();
  d.setUTCHours(0, 0, 0, 0);
  d.setUTCDate(d.getUTCDate() + (((1 - d.getUTCDay() + 7) % 7) || 7));
  return d.toISOString().slice(0, 10);
}

beforeAll(async () => {
  gymId = await createTestGym('Buffer Time Gym');
  await createTestMembership(gymId, 'admin');
  const { insertId } = await db.query(
    `INSERT INTO spaces (gym_id, name, capacity, status) VALUES (?, 'Buffer Studio', 20, 'active')`, [gymId],
  );
  spaceId = insertId;
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

describe('Activity Buffer Time', () => {
  it('defaults to 0, so Total Reserved Time is the Duration', async () => {
    const res = await as(request.post('/activity-types')).send({ name: 'No Buffer', duration_minutes: 45, max_capacity: 10 });
    expect(res.status).toBe(201);
    expect(res.body.buffer_minutes).toBe(0);
    expect(Number(res.body.total_reserved_minutes)).toBe(45);
  });

  it('persists a Buffer Time and reports Total Reserved Time = Duration + Buffer', async () => {
    const res = await as(request.post('/activity-types'))
      .send({ name: 'Hourly Class', duration_minutes: 50, buffer_minutes: 10, max_capacity: 10 });
    expect(res.status).toBe(201);
    expect(res.body.buffer_minutes).toBe(10);
    expect(Number(res.body.total_reserved_minutes)).toBe(60);

    const read = await as(request.get(`/activity-types/${res.body.id}`));
    expect(read.body.buffer_minutes).toBe(10);
    expect(Number(read.body.total_reserved_minutes)).toBe(60);
  });

  it.each([-1, 2.5, 'abc', null])('refuses a Buffer Time of %p', async (value) => {
    const res = await as(request.post('/activity-types'))
      .send({ name: `Bad ${String(value)}`, duration_minutes: 50, buffer_minutes: value, max_capacity: 10 });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/buffer_minutes/);
  });

  it('is edited by PUT, kept when the field is absent, and copied by Duplicate', async () => {
    const created = await as(request.post('/activity-types')).send({ name: 'Editable', duration_minutes: 30, max_capacity: 5 });
    const id = created.body.id;

    const set = await as(request.put(`/activity-types/${id}`)).send({ buffer_minutes: 15 });
    expect(set.status).toBe(200);
    const kept = await as(request.put(`/activity-types/${id}`)).send({ duration_minutes: 40 });
    expect(kept.status).toBe(200);
    const { rows } = await db.query('SELECT duration_minutes, buffer_minutes FROM activity_types WHERE id = ?', [id]);
    expect(rows[0]).toMatchObject({ duration_minutes: 40, buffer_minutes: 15 });

    const bad = await as(request.put(`/activity-types/${id}`)).send({ buffer_minutes: -5 });
    expect(bad.status).toBe(400);

    const dup = await as(request.post(`/activity-types/${id}/duplicate`));
    expect(dup.status).toBe(201);
    const { rows: copy } = await db.query('SELECT buffer_minutes FROM activity_types WHERE id = ?', [dup.body.id]);
    expect(copy[0].buffer_minutes).toBe(15);
  });
});

describe('slot generation with a Buffer Time', () => {
  it('starts 50-minute classes on the hour while each still ends at start + Duration', async () => {
    const at = await as(request.post('/activity-types'))
      .send({ name: 'Hourly Slots', duration_minutes: 50, buffer_minutes: 10, max_capacity: 10 });
    const monday = nextMonday();
    const rule = await as(request.post(`/activity-types/${at.body.id}/schedule-rules`)).send({
      type: 'weekly', weekdays: [1], start_date: monday, end_date: monday, start_time: '10:00', end_time: '13:00',
    });
    expect(rule.status).toBe(201);
    expect(rule.body.slot_warning ?? null).toBeNull();

    const { rows } = await db.query(
      `SELECT starts_at, ends_at FROM calendar_events
        WHERE schedule_rule_id = ? AND deleted_at IS NULL ORDER BY starts_at`,
      [rule.body.id],
    );
    expect(rows).toHaveLength(3);
    const minutes = (a: Date, b: Date) => (new Date(b).getTime() - new Date(a).getTime()) / 60_000;
    // Members see 50-minute classes...
    for (const r of rows) expect(minutes(r.starts_at, r.ends_at)).toBe(50);
    // ...starting every 60 minutes (10:00, 11:00, 12:00).
    expect(minutes(rows[0].starts_at, rows[1].starts_at)).toBe(60);
    expect(minutes(rows[1].starts_at, rows[2].starts_at)).toBe(60);
  });

  it('keeps the pre-#4152 slots for an Activity with no buffer', async () => {
    const at = await as(request.post('/activity-types')).send({ name: 'Back To Back', duration_minutes: 50, max_capacity: 10 });
    const monday = nextMonday();
    const rule = await as(request.post(`/activity-types/${at.body.id}/schedule-rules`)).send({
      type: 'weekly', weekdays: [1], start_date: monday, end_date: monday, start_time: '10:00', end_time: '13:00',
    });
    expect(rule.status).toBe(201);
    const { rows } = await db.query(
      'SELECT starts_at FROM calendar_events WHERE schedule_rule_id = ? AND deleted_at IS NULL ORDER BY starts_at',
      [rule.body.id],
    );
    expect(rows).toHaveLength(3);
    expect((new Date(rows[1].starts_at).getTime() - new Date(rows[0].starts_at).getTime()) / 60_000).toBe(50);
  });
});

describe('the buffer is reserved after the session', () => {
  it('refuses a calendar entry in the same space inside the buffer, and accepts one after it', async () => {
    const at = await as(request.post('/activity-types'))
      .send({ name: 'Buffered Occupant', duration_minutes: 50, buffer_minutes: 10, max_capacity: 10 });
    await db.query(
      `INSERT INTO calendar_events (gym_id, title, activity_type_id, space_id, starts_at, ends_at, status, capacity)
       VALUES (?, 'Buffered Occupant', ?, ?, '2030-03-04 10:00:00', '2030-03-04 10:50:00', 'scheduled', 10)`,
      [gymId, at.body.id, spaceId],
    );

    const inBuffer = await as(request.post('/calendar-events')).send({
      title: 'Inside the buffer', space_id: spaceId,
      starts_at: '2030-03-04T10:55:00Z', ends_at: '2030-03-04T11:30:00Z',
    });
    expect(inBuffer.status).toBe(409);

    const after = await as(request.post('/calendar-events')).send({
      title: 'After the buffer', space_id: spaceId,
      starts_at: '2030-03-04T11:00:00Z', ends_at: '2030-03-04T11:30:00Z',
    });
    expect(after.status).toBe(201);
  });

  it('reserves the buffer of an entry naming a buffered Activity before the next one', async () => {
    const at = await as(request.post('/activity-types'))
      .send({ name: 'Buffered Entry', duration_minutes: 50, buffer_minutes: 10, max_capacity: 10 });
    await db.query(
      `INSERT INTO calendar_events (gym_id, title, space_id, starts_at, ends_at, status, capacity)
       VALUES (?, 'Next thing', ?, '2030-03-05 10:55:00', '2030-03-05 11:30:00', 'scheduled', 10)`,
      [gymId, spaceId],
    );
    const res = await as(request.post('/calendar-events')).send({
      title: 'Buffered Entry', activity_type_id: at.body.id, space_id: spaceId,
      starts_at: '2030-03-05T10:00:00Z', ends_at: '2030-03-05T10:50:00Z',
    });
    expect(res.status).toBe(409);
  });
});
