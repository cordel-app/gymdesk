// #3742 — an Activity, and every Calendar Event, is held at a physical Center or
// Online; an Online one holds no Space, and an occurrence inherits its
// Activity's location.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import { cleanupTestGyms, createTestGym, createTestMembership, request, TEST_AUTH_HEADER } from './helpers';

let gymId: string;
let otherGymId: string;
let centerId: number;
let spaceId: number;
let secondCenterId: number;

const as = (r: any, gym = gymId) => r.set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym);

async function createActivity(body: Record<string, unknown>) {
  return as(request.post('/activity-types')).send({ duration_minutes: 60, max_capacity: 10, status: 'active', ...body });
}

async function futureEvent(activityId: number, start: string, space: number | null) {
  const { insertId } = await db.query(
    `INSERT INTO calendar_events (gym_id, center_id, title, activity_type_id, space_id, capacity, starts_at, ends_at)
     VALUES (?, ?, 'Loc', ?, ?, 10, ?, DATE_ADD(?, INTERVAL 1 HOUR))`,
    [gymId, centerId, activityId, space, start, start],
  );
  return insertId as number;
}

beforeAll(async () => {
  gymId = await createTestGym('Event Location Gym');
  await createTestMembership(gymId, 'admin');
  otherGymId = await createTestGym('Event Location Other Gym');
  await createTestMembership(otherGymId, 'admin');
  centerId = (await db.query("INSERT INTO centers (gym_id, name, status) VALUES (?, 'Loc Center', 'active')", [gymId])).insertId;
  secondCenterId = (await db.query("INSERT INTO centers (gym_id, name, status) VALUES (?, 'Loc Center 2', 'active')", [gymId])).insertId;
  spaceId = (await db.query(
    "INSERT INTO spaces (gym_id, center_id, name, capacity, status) VALUES (?, ?, 'Loc Studio', 20, 'active')",
    [gymId, centerId],
  )).insertId;
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

describe('Activity location', () => {
  it('defaults to physical and keeps its Space', async () => {
    const res = await createActivity({ name: 'Loc Physical', default_center_id: centerId, default_space_id: spaceId });
    expect(res.status).toBe(201);
    expect(res.body.location_type).toBe('physical');
    expect(res.body.default_space_id).toBe(spaceId);
  });

  it('saves an Online activity, and refuses one with a Space or a Center', async () => {
    const refused = await createActivity({ name: 'Loc Online Bad', location_type: 'online', default_space_id: spaceId });
    expect(refused.status).toBe(400);
    // Stage 2: an Online Activity cannot be assigned a physical Center either.
    const refusedCenter = await createActivity({ name: 'Loc Online Bad C', location_type: 'online', default_center_id: centerId });
    expect(refusedCenter.status).toBe(400);
    const res = await createActivity({ name: 'Loc Online', location_type: 'online', default_center_id: '' });
    expect(res.status).toBe(201);
    expect(res.body.location_type).toBe('online');
    expect(res.body.default_space_id).toBeNull();
    expect(res.body.default_center_id).toBeNull();
  });

  it('refuses an unknown location', async () => {
    const res = await createActivity({ name: 'Loc Unknown', location_type: 'hybrid' });
    expect(res.status).toBe(400);
  });

  it('moving Online clears the Space and Center and moves future events Online, leaving past ones', async () => {
    const created = await createActivity({ name: 'Loc Move', default_center_id: centerId, default_space_id: spaceId });
    const id = created.body.id;
    const future = await futureEvent(id, '2099-05-01 10:00:00', spaceId);
    const past = await futureEvent(id, '2020-05-01 10:00:00', spaceId);

    const unconfirmed = await as(request.put(`/activity-types/${id}`)).send({ location_type: 'online' });
    expect(unconfirmed.status).toBe(409);
    expect(unconfirmed.body.fields).toEqual(expect.arrayContaining(['Location', 'Space', 'Center']));

    const res = await as(request.put(`/activity-types/${id}`)).send({ location_type: 'online', confirm_propagate: true });
    expect(res.status).toBe(200);
    expect(res.body.location_type).toBe('online');
    expect(res.body.default_space_id).toBeNull();
    expect(res.body.default_center_id).toBeNull();

    const { rows } = await db.query('SELECT id, location_type, space_id, center_id FROM calendar_events WHERE id IN (?, ?)', [future, past]);
    const by = Object.fromEntries(rows.map((r: any) => [r.id, r]));
    expect(by[future]).toMatchObject({ location_type: 'online', space_id: null, center_id: null });
    expect(by[past]).toMatchObject({ location_type: 'physical', space_id: spaceId, center_id: centerId });
  });

  it('a duplicate keeps the location', async () => {
    const created = await createActivity({ name: 'Loc Dup', location_type: 'online' });
    const dup = await as(request.post(`/activity-types/${created.body.id}/duplicate`)).send();
    expect(dup.status).toBe(201);
    const { rows } = await db.query('SELECT location_type FROM activity_types WHERE id = ?', [dup.body.id]);
    expect(rows[0].location_type).toBe('online');
  });
});

describe('Calendar Event location', () => {
  let onlineActivityId: number;
  let physicalActivityId: number;

  beforeAll(async () => {
    onlineActivityId = (await createActivity({ name: 'Loc Session Online', location_type: 'online' })).body.id;
    physicalActivityId = (await createActivity({ name: 'Loc Session Physical', default_center_id: centerId })).body.id;
  });

  it('an occurrence inherits its Activity location and an Online one refuses a Space or Center', async () => {
    const base = { starts_at: '2099-06-01T10:00:00Z', ends_at: '2099-06-01T11:00:00Z' };
    const refused = await as(request.post('/class-sessions')).send({ ...base, activity_type_id: onlineActivityId, space_id: spaceId });
    expect(refused.status).toBe(400);
    const refusedCenter = await as(request.post('/class-sessions')).send({ ...base, activity_type_id: onlineActivityId, center_id: centerId });
    expect(refusedCenter.status).toBe(400);

    // Stage 2: an Online occurrence belongs to no Center, so no Center is
    // resolved for it (this gym has two, which would otherwise be a 400).
    const online = await as(request.post('/class-sessions')).send({ ...base, activity_type_id: onlineActivityId });
    expect(online.status).toBe(201);
    expect(online.body.location_type).toBe('online');
    expect(online.body.space_id).toBeNull();
    expect(online.body.center_id).toBeNull();

    // …and it is listed under every Center filter.
    const listed = await as(request.get(`/class-sessions?center_id=${secondCenterId}&from=2099-06-01&to=2099-06-02`));
    expect(listed.status).toBe(200);
    expect(listed.body.map((r: any) => r.id)).toContain(online.body.id);

    const physical = await as(request.post('/class-sessions')).send({
      ...base, center_id: centerId, starts_at: '2099-06-02T10:00:00Z', ends_at: '2099-06-02T11:00:00Z',
      activity_type_id: physicalActivityId, space_id: spaceId,
    });
    expect(physical.status).toBe(201);
    expect(physical.body.location_type).toBe('physical');
    expect(physical.body.space_id).toBe(spaceId);

    // Moving the physical occurrence Online clears its Space in the same write.
    const moved = await as(request.put(`/class-sessions/${physical.body.id}`)).send({ location_type: 'online' });
    expect(moved.status).toBe(200);
    expect(moved.body.location_type).toBe('online');
    expect(moved.body.space_id).toBeNull();
    expect(moved.body.center_id).toBeNull();

    // An Online occurrence cannot be given a Space or a Center.
    const assigned = await as(request.put(`/class-sessions/${physical.body.id}`)).send({ space_id: spaceId });
    expect(assigned.status).toBe(400);
    const assignedCenter = await as(request.put(`/class-sessions/${physical.body.id}`)).send({ center_id: centerId });
    expect(assignedCenter.status).toBe(400);

    // Back to physical: a Center is required (two centers, none named) and then kept.
    const noCenter = await as(request.put(`/class-sessions/${physical.body.id}`)).send({ location_type: 'physical' });
    expect(noCenter.status).toBe(400);
    const back = await as(request.put(`/class-sessions/${physical.body.id}`)).send({ location_type: 'physical', center_id: centerId, space_id: spaceId });
    expect(back.status).toBe(200);
    expect(back.body).toMatchObject({ location_type: 'physical', center_id: centerId, space_id: spaceId });
  });

  it('a custom event is physical by default, may be Online, and an Online one holds no Space', async () => {
    const base = { title: 'Loc Open Day', center_id: centerId, starts_at: '2099-07-01T10:00:00', ends_at: '2099-07-01T11:00:00' };
    const refused = await as(request.post('/calendar-events')).send({ ...base, location_type: 'online', space_id: spaceId });
    expect(refused.status).toBe(400);

    const physical = await as(request.post('/calendar-events')).send({ ...base, space_id: spaceId });
    expect(physical.status).toBe(201);
    expect(physical.body.location_type).toBe('physical');

    const moved = await as(request.put(`/calendar-events/${physical.body.id}`)).send({ location_type: 'online' });
    expect(moved.status).toBe(200);
    expect(moved.body.location_type).toBe('online');
    expect(moved.body.space_id).toBeNull();
    expect(moved.body.center_id).toBeNull();
  });

  it('another gym cannot move an event Online', async () => {
    const ev = await as(request.post('/calendar-events')).send({
      title: 'Loc Isolation', starts_at: '2099-08-01T10:00:00', ends_at: '2099-08-01T11:00:00',
    });
    const res = await as(request.put(`/calendar-events/${ev.body.id}`), otherGymId).send({ location_type: 'online' });
    expect(res.status).toBe(404);
    const { rows } = await db.query('SELECT location_type FROM calendar_events WHERE id = ?', [ev.body.id]);
    expect(rows[0].location_type).toBe('physical');
  });
});
