// #3833 — a Calendar Event carries its own intensity.
//
// An occurrence takes its Activity's intensity when it is created (by hand or
// by a schedule rule), can be edited on that one occurrence without touching
// the Activity, and the Activity's "Apply to future events" overwrites it on
// every future occurrence (an occurrence's own value included) while a plain
// edit of the Activity's intensity, and past events, are left alone.

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { db } from '../infra/db';
import { cleanupTestGyms, createTestGym, createTestMembership, request, TEST_AUTH_HEADER } from './helpers';

let gymId: string;
let otherGymId: string;
let activityId: number;
let centerId: number;

const headers = (gid = gymId) => ({ Authorization: TEST_AUTH_HEADER, 'x-gym-id': gid });

function tomorrowStr(): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + 2);
  return d.toISOString().slice(0, 10);
}

async function intensityOf(eventId: number): Promise<number | null> {
  const { rows } = await db.query('SELECT intensity_level FROM calendar_events WHERE id = ?', [eventId]);
  return rows[0].intensity_level;
}

async function activityIntensity(): Promise<number | null> {
  const { rows } = await db.query('SELECT intensity_level FROM activity_types WHERE id = ?', [activityId]);
  return rows[0].intensity_level;
}

async function insertEvent(start: string, intensity: number | null): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO calendar_events (gym_id, center_id, title, activity_type_id, intensity_level, starts_at, ends_at)
     VALUES (?, ?, 'Intensity Activity', ?, ?, ?, DATE_ADD(?, INTERVAL 1 HOUR))`,
    [gymId, centerId, activityId, intensity, start, start],
  );
  return insertId;
}

const putActivity = (body: Record<string, unknown>) => request
  .put(`/activity-types/${activityId}`).set(headers()).send({ name: 'Intensity Activity', ...body });

beforeAll(async () => {
  gymId = await createTestGym('Event Intensity Gym');
  otherGymId = await createTestGym('Event Intensity Other Gym');
  await createTestMembership(gymId, 'admin');
  await createTestMembership(otherGymId, 'admin');
  ({ insertId: centerId } = await db.query('INSERT INTO centers (gym_id, name) VALUES (?, ?)', [gymId, 'Main Center']));
  const res = await request.post('/activity-types').set(headers())
    .send({ name: 'Intensity Activity', duration_minutes: 60, max_capacity: 10, status: 'active', intensity_level: 3 });
  expect(res.status).toBe(201);
  activityId = res.body.id;
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

describe('creating an occurrence', () => {
  it('copies the Activity intensity onto a session created by hand', async () => {
    const res = await request.post('/class-sessions').set(headers()).send({
      activity_type_id: activityId,
      starts_at: '2099-05-01T10:00:00Z',
      ends_at: '2099-05-01T11:00:00Z',
    });
    expect(res.status).toBe(201);
    expect(res.body.intensity_level).toBe(3);
  });

  it('copies the Activity intensity onto occurrences a schedule rule materializes', async () => {
    const res = await request.post(`/activity-types/${activityId}/schedule-rules`).set(headers())
      .send({ type: 'one_off', start_date: tomorrowStr(), start_time: '09:00', end_time: '10:00' });
    expect(res.status).toBe(201);
    const { rows } = await db.query(
      'SELECT intensity_level FROM calendar_events WHERE schedule_rule_id = ? AND deleted_at IS NULL',
      [res.body.id],
    );
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) expect(row.intensity_level).toBe(3);
  });
});

describe('editing an occurrence', () => {
  it('changes that occurrence only, never the Activity or another event, and audits it', async () => {
    const a = await insertEvent('2099-06-01 10:00:00', 3);
    const b = await insertEvent('2099-06-02 10:00:00', 3);
    const res = await request.put(`/class-sessions/${a}`).set(headers()).send({ intensity_level: 5 });
    expect(res.status).toBe(200);
    expect(res.body.intensity_level).toBe(5);
    expect(await intensityOf(a)).toBe(5);
    expect(await intensityOf(b)).toBe(3);
    expect(await activityIntensity()).toBe(3);

    // recordAudit() is fire-and-forget, so the row may land after the response.
    const rows = await vi.waitFor(async () => {
      const { rows: found } = await db.query<any>(
        `SELECT previous_values, new_values FROM audit_logs
         WHERE gym_id = ? AND entity_type = 'class_session' AND entity_id = ? ORDER BY id DESC LIMIT 1`,
        [gymId, String(a)],
      );
      expect(found).toHaveLength(1);
      return found;
    });
    const asObject = (v: any) => (typeof v === 'string' ? JSON.parse(v) : v);
    expect(asObject(rows[0].previous_values)).toEqual({ intensity_level: 3 });
    expect(asObject(rows[0].new_values)).toEqual({ intensity_level: 5 });
  });

  it('clears it with null, keeps it when the field is absent, and refuses an out-of-range value', async () => {
    const id = await insertEvent('2099-06-03 10:00:00', 4);
    expect((await request.put(`/class-sessions/${id}`).set(headers()).send({ max_capacity_override: 7 })).status).toBe(200);
    expect(await intensityOf(id)).toBe(4);

    for (const bad of [0, 6, 2.5, 'high']) {
      const res = await request.put(`/class-sessions/${id}`).set(headers()).send({ intensity_level: bad });
      expect(res.status).toBe(400);
    }
    expect(await intensityOf(id)).toBe(4);

    expect((await request.put(`/class-sessions/${id}`).set(headers()).send({ intensity_level: null })).status).toBe(200);
    expect(await intensityOf(id)).toBeNull();
  });

  it('cannot edit another gym\'s occurrence', async () => {
    const id = await insertEvent('2099-06-04 10:00:00', 2);
    const res = await request.put(`/class-sessions/${id}`).set(headers(otherGymId)).send({ intensity_level: 5 });
    expect(res.status).toBe(404);
    expect(await intensityOf(id)).toBe(2);
  });
});

describe('editing the Activity', () => {
  it('without Apply to future events leaves every event as it is', async () => {
    const future = await insertEvent('2099-07-01 10:00:00', 3);
    const overridden = await insertEvent('2099-07-02 10:00:00', 1);
    const res = await putActivity({ intensity_level: 4 });
    expect(res.status).toBe(200);
    expect(await activityIntensity()).toBe(4);
    expect(await intensityOf(future)).toBe(3);
    expect(await intensityOf(overridden)).toBe(1);
  });

  it('with Apply to future events overwrites every future event, overrides included, and never a past one', async () => {
    const past = await insertEvent('2020-01-01 10:00:00', 2);
    const future = await insertEvent('2099-08-01 10:00:00', 4);
    const overridden = await insertEvent('2099-08-02 10:00:00', 1);
    const res = await putActivity({ intensity_level: 5, apply_to_future_events: true });
    expect(res.status).toBe(200);
    expect(await intensityOf(future)).toBe(5);
    expect(await intensityOf(overridden)).toBe(5);
    expect(await intensityOf(past)).toBe(2);
  });

  it('Apply to future events without naming the intensity re-applies the Activity\'s current one', async () => {
    const overridden = await insertEvent('2099-09-01 10:00:00', 1);
    const res = await putActivity({ apply_to_future_events: true });
    expect(res.status).toBe(200);
    expect(await intensityOf(overridden)).toBe(await activityIntensity());
  });
});
