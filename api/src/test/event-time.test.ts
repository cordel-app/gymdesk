// #3951 stage 1: an event time typed by staff is the gym's local time. The Admin forms send
// `YYYY-MM-DDTHH:mm` with no offset; the API stored it as written (i.e. as UTC), so a 13:00
// Madrid event became 13:00Z = 14:00 Madrid. It is now converted with the gym's configured
// IANA zone, a value with an offset is that instant, and existing rows are not touched.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';

let gymId: string;
let canaryGymId: string;
let activityTypeId: number;
let canaryActivityTypeId: number;

const headers = (gid = gymId) => ({ Authorization: TEST_AUTH_HEADER, 'x-gym-id': gid });

async function activityType(gid: string): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO activity_types (gym_id, name, duration_minutes, max_capacity, status) VALUES (?, 'Yoga', 60, 10, 'active')`,
    [gid],
  );
  return insertId as number;
}

/** The stored instants, as the database holds them (UTC). */
async function stored(id: number | string) {
  const { rows } = await db.query<any>(
    `SELECT DATE_FORMAT(starts_at, '%Y-%m-%d %H:%i:%s') AS s, DATE_FORMAT(ends_at, '%Y-%m-%d %H:%i:%s') AS e, all_day
       FROM calendar_events WHERE id = ?`, [id],
  );
  return rows[0];
}

beforeAll(async () => {
  gymId = await createTestGym('Event Time Madrid');
  canaryGymId = await createTestGym('Event Time Canary');
  await createTestMembership(gymId, 'admin');
  await createTestMembership(canaryGymId, 'admin');
  await db.query("UPDATE gyms SET time_zone = 'Europe/Madrid', timezone = 'Europe/Madrid' WHERE id = ?", [gymId]);
  await db.query("UPDATE gyms SET time_zone = 'Atlantic/Canary', timezone = 'Atlantic/Canary' WHERE id = ?", [canaryGymId]);
  // POST /class-sessions resolves its center to the gym's sole center when none is named.
  for (const gid of [gymId, canaryGymId]) await db.query('INSERT INTO centers (gym_id, name) VALUES (?, ?)', [gid, 'Main Center']);
  activityTypeId = await activityType(gymId);
  canaryActivityTypeId = await activityType(canaryGymId);
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

describe('POST /class-sessions', () => {
  it('a winter 13:00 typed in a Madrid gym is stored as 12:00 UTC and answered as that instant', async () => {
    const res = await request.post('/class-sessions').set(headers()).send({
      activity_type_id: activityTypeId, starts_at: '2030-12-10T13:00', ends_at: '2030-12-10T14:00',
    });
    expect(res.status).toBe(201);
    expect(await stored(res.body.id)).toMatchObject({ s: '2030-12-10 12:00:00', e: '2030-12-10 13:00:00' });
    expect(new Date(res.body.starts_at).toISOString()).toBe('2030-12-10T12:00:00.000Z');
  });

  it('a summer 13:00 in the same gym is 11:00 UTC: the zone\'s rule for that date, not a fixed offset', async () => {
    const res = await request.post('/class-sessions').set(headers()).send({
      activity_type_id: activityTypeId, starts_at: '2030-07-10T13:00', ends_at: '2030-07-10T14:00',
    });
    expect(res.status).toBe(201);
    expect(await stored(res.body.id)).toMatchObject({ s: '2030-07-10 11:00:00', e: '2030-07-10 12:00:00' });
  });

  it('the same typed time in a Canary Islands gym is another instant', async () => {
    const res = await request.post('/class-sessions').set(headers(canaryGymId)).send({
      activity_type_id: canaryActivityTypeId, starts_at: '2030-12-10T13:00', ends_at: '2030-12-10T14:00',
    });
    expect(res.status).toBe(201);
    expect(await stored(res.body.id)).toMatchObject({ s: '2030-12-10 13:00:00', e: '2030-12-10 14:00:00' });
  });

  it('a value with an offset is that instant, whatever the gym\'s zone', async () => {
    const res = await request.post('/class-sessions').set(headers()).send({
      activity_type_id: activityTypeId, starts_at: '2030-12-11T09:00:00.000Z', ends_at: '2030-12-11T11:00:00+01:00',
    });
    expect(res.status).toBe(201);
    expect(await stored(res.body.id)).toMatchObject({ s: '2030-12-11 09:00:00', e: '2030-12-11 10:00:00' });
  });

  it('refuses a local time the clocks skip, and one that happens twice, with a code', async () => {
    const gap = await request.post('/class-sessions').set(headers()).send({
      activity_type_id: activityTypeId, starts_at: '2031-03-30T02:30', ends_at: '2031-03-30T04:00',
    });
    expect(gap.status).toBe(400);
    expect(gap.body).toMatchObject({ code: 'nonexistent_local_time', field: 'starts_at' });

    const overlap = await request.post('/class-sessions').set(headers()).send({
      activity_type_id: activityTypeId, starts_at: '2030-10-27T01:00', ends_at: '2030-10-27T02:30',
    });
    expect(overlap.status).toBe(400);
    expect(overlap.body).toMatchObject({ code: 'ambiguous_local_time', field: 'ends_at' });
  });

  it('refuses a value that is not a date and time', async () => {
    const res = await request.post('/class-sessions').set(headers()).send({
      activity_type_id: activityTypeId, starts_at: 'tomorrow at one', ends_at: '2030-12-10T14:00',
    });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('invalid_datetime');
  });

  it('still compares the two instants: an end before the start is refused', async () => {
    const res = await request.post('/class-sessions').set(headers()).send({
      activity_type_id: activityTypeId, starts_at: '2030-12-10T14:00', ends_at: '2030-12-10T13:00',
    });
    expect(res.status).toBe(400);
  });
});

describe('PUT /class-sessions/:id', () => {
  it('moves the occurrence to the typed gym-local time and keeps a field it does not mention', async () => {
    const created = await request.post('/class-sessions').set(headers()).send({
      activity_type_id: activityTypeId, starts_at: '2030-12-12T13:00', ends_at: '2030-12-12T14:00',
    });
    const res = await request.put(`/class-sessions/${created.body.id}`).set(headers()).send({
      starts_at: '2030-12-12T16:00', ends_at: '2030-12-12T17:30',
    });
    expect(res.status).toBe(200);
    expect(await stored(created.body.id)).toMatchObject({ s: '2030-12-12 15:00:00', e: '2030-12-12 16:30:00' });

    // An edit that names no time leaves the stored instants exactly as they are.
    const untouched = await request.put(`/class-sessions/${created.body.id}`).set(headers()).send({ max_capacity_override: 5 });
    expect(untouched.status).toBe(200);
    expect(await stored(created.body.id)).toMatchObject({ s: '2030-12-12 15:00:00', e: '2030-12-12 16:30:00' });
  });
});

describe('calendar events', () => {
  it('POST stores a typed gym-local time as its UTC instant', async () => {
    const res = await request.post('/calendar-events').set(headers()).send({
      title: 'Staff meeting', starts_at: '2030-12-10T13:00', ends_at: '2030-12-10T14:00',
    });
    expect(res.status).toBe(201);
    expect(await stored(res.body.id)).toMatchObject({ s: '2030-12-10 12:00:00', e: '2030-12-10 13:00:00' });
  });

  it('PUT follows the same rule, and a drag-and-drop value with an offset is kept as that instant', async () => {
    const created = await request.post('/calendar-events').set(headers()).send({
      title: 'Workshop', starts_at: '2030-07-01T10:00', ends_at: '2030-07-01T11:00',
    });
    expect(await stored(created.body.id)).toMatchObject({ s: '2030-07-01 08:00:00', e: '2030-07-01 09:00:00' });

    const typed = await request.put(`/calendar-events/${created.body.id}`).set(headers()).send({
      starts_at: '2030-07-01T12:00', ends_at: '2030-07-01T13:00',
    });
    expect(typed.status).toBe(200);
    expect(await stored(created.body.id)).toMatchObject({ s: '2030-07-01 10:00:00', e: '2030-07-01 11:00:00' });

    const dragged = await request.put(`/calendar-events/${created.body.id}`).set(headers()).send({
      starts_at: '2030-07-02T09:00:00+02:00', ends_at: '2030-07-02T10:00:00+02:00', all_day: false,
    });
    expect(dragged.status).toBe(200);
    expect(await stored(created.body.id)).toMatchObject({ s: '2030-07-02 07:00:00', e: '2030-07-02 08:00:00' });
  });

  it('an all-day event keeps its date as written: it is a date, not an instant', async () => {
    const res = await request.post('/calendar-events').set(headers()).send({
      title: 'Closed for works', all_day: true, starts_at: '2030-12-15T00:00:00', ends_at: '2030-12-15T23:59:59',
    });
    expect(res.status).toBe(201);
    expect(await stored(res.body.id)).toMatchObject({ s: '2030-12-15 00:00:00', e: '2030-12-15 23:59:59' });
  });

  it('refuses a local time that does not exist', async () => {
    const res = await request.post('/calendar-events').set(headers()).send({
      title: 'Never', starts_at: '2031-03-30T02:15', ends_at: '2031-03-30T05:00',
    });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('nonexistent_local_time');
  });
});

describe('existing events are not shifted', () => {
  it('a row already stored keeps its instant through an unrelated edit and is read back unchanged', async () => {
    // As rows written before this change are: whatever instant the column holds.
    const { insertId } = await db.query(
      `INSERT INTO calendar_events (gym_id, title, starts_at, ends_at, status)
       VALUES (?, 'Legacy', '2030-11-05 13:00:00', '2030-11-05 14:00:00', 'scheduled')`, [gymId],
    );
    const edited = await request.put(`/calendar-events/${insertId}`).set(headers()).send({ title: 'Legacy, renamed' });
    expect(edited.status).toBe(200);
    expect(await stored(insertId as number)).toMatchObject({ s: '2030-11-05 13:00:00', e: '2030-11-05 14:00:00' });
    expect(new Date(edited.body.starts_at).toISOString()).toBe('2030-11-05T13:00:00.000Z');
  });
});

describe('one time zone per gym', () => {
  it('changing the gym\'s Time zone setting moves the zone schedule rules are materialized in', async () => {
    const res = await request.put('/system/localization').set(headers(canaryGymId)).send({ time_zone: 'America/Bogota' });
    expect(res.status).toBe(200);
    const { rows } = await db.query<any>('SELECT time_zone, timezone FROM gyms WHERE id = ?', [canaryGymId]);
    expect(rows[0]).toMatchObject({ time_zone: 'America/Bogota', timezone: 'America/Bogota' });

    // And a time typed from then on is read in the new zone (UTC-5, no daylight saving).
    const session = await request.post('/class-sessions').set(headers(canaryGymId)).send({
      activity_type_id: canaryActivityTypeId, starts_at: '2030-12-20T13:00', ends_at: '2030-12-20T14:00',
    });
    expect(session.status).toBe(201);
    expect(await stored(session.body.id)).toMatchObject({ s: '2030-12-20 18:00:00', e: '2030-12-20 19:00:00' });
  });

  it('a setting change that names no time zone leaves both columns alone', async () => {
    await request.put('/system/localization').set(headers()).send({ time_format: '12h' });
    const { rows } = await db.query<any>('SELECT time_zone, timezone FROM gyms WHERE id = ?', [gymId]);
    expect(rows[0]).toMatchObject({ time_zone: 'Europe/Madrid', timezone: 'Europe/Madrid' });
  });
});
