// #4608 — what the Admin Calendar's Day view reads to draw an event's
// thumbnail and its details popover, straight from the two list reads
// (`GET /class-sessions`, `GET /calendar-events`): the effective image (the
// event's own over its Activity's), the Center's name, the minimum (the
// delivering Professional Service's Minimum Participants, #2293) and the access
// mode (Public / Private / Requires Professional Services).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import { cleanupTestGyms, createTestGym, createTestMembership, request, TEST_AUTH_HEADER } from './helpers';

let gymId: string;
let otherGymId: string;
let centerId: number;
let serviceId: number;
let publicActivity: number;
let restrictedActivity: number;
let privateActivity: number;

const ACTIVITY_IMAGE = 'https://cdn.test/g/activities/yoga.webp';
const EVENT_IMAGE = 'https://cdn.test/g/calendar_events/1-own.webp';
const uniq = () => `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
const headers = (gid = gymId) => ({ Authorization: TEST_AUTH_HEADER, 'x-gym-id': gid });
const range = () => ({
  from: new Date(Date.now() + 24 * 3600e3).toISOString(),
  to: new Date(Date.now() + 96 * 3600e3).toISOString(),
});

async function activity(publicEvent: 0 | 1, image: string | null = null): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO activity_types (gym_id, name, duration_minutes, max_capacity, status, public_event, image_url)
     VALUES (?, ?, 60, 10, 'active', ?, ?)`,
    [gymId, `DD Activity ${uniq()}`, publicEvent, image],
  );
  return insertId;
}

async function session(activityTypeId: number, opts: { image?: string; serviceId?: number } = {}): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO calendar_events
       (gym_id, center_id, title, activity_type_id, starts_at, ends_at, capacity, status, image_url, professional_service_id, intensity_level)
     VALUES (?, ?, 'DD Class', ?, DATE_ADD(UTC_TIMESTAMP(), INTERVAL 48 HOUR),
             DATE_ADD(UTC_TIMESTAMP(), INTERVAL 49 HOUR), 8, 'scheduled', ?, ?, 3)`,
    [gymId, centerId, activityTypeId, opts.image ?? null, opts.serviceId ?? null],
  );
  return insertId;
}

async function listSessions(gid = gymId) {
  const res = await request.get('/class-sessions').query(range()).set(headers(gid));
  expect(res.status).toBe(200);
  return res.body as any[];
}

beforeAll(async () => {
  gymId = await createTestGym('DD Gym');
  await createTestMembership(gymId, 'admin');
  otherGymId = await createTestGym('DD Other Gym');
  await createTestMembership(otherGymId, 'admin');
  ({ insertId: centerId } = await db.query('INSERT INTO centers (gym_id, name) VALUES (?, ?)', [gymId, 'DD North']));
  ({ insertId: serviceId } = await db.query(
    `INSERT INTO professional_services (gym_id, name, is_system, system_key, min_participants) VALUES (?, ?, 0, NULL, 2)`,
    [gymId, `DD Service ${uniq()}`],
  ));
  await db.query(
    `INSERT INTO gym_professional_services (gym_id, professional_service_id, status) VALUES (?, ?, 'active')`,
    [gymId, serviceId],
  );
  publicActivity = await activity(1, ACTIVITY_IMAGE);
  restrictedActivity = await activity(0);
  await db.query(
    `INSERT INTO activity_type_eligible_professional_services (gym_id, activity_type_id, professional_service_id) VALUES (?, ?, ?)`,
    [gymId, restrictedActivity, serviceId],
  );
  privateActivity = await activity(0);
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

describe('GET /class-sessions — the Day view details', () => {
  it('carries the Activity image as the effective one, with its thumbnail, when the event has none', async () => {
    const id = await session(publicActivity);
    const row = (await listSessions()).find((r) => r.id === id);
    expect(row.effective_image_url).toBe(ACTIVITY_IMAGE);
    expect(row.effective_image_thumbnail_url).toBe('https://cdn.test/g/activities/yoga-thumbnail.webp');
  });

  it('prefers the event\'s own image over the Activity\'s', async () => {
    const id = await session(publicActivity, { image: EVENT_IMAGE });
    const row = (await listSessions()).find((r) => r.id === id);
    expect(row.effective_image_url).toBe(EVENT_IMAGE);
    expect(row.effective_image_thumbnail_url).toBe('https://cdn.test/g/calendar_events/1-own-thumbnail.webp');
  });

  it('reports no image at all when neither has one', async () => {
    const id = await session(privateActivity);
    const row = (await listSessions()).find((r) => r.id === id);
    expect(row.effective_image_url).toBeNull();
    expect(row.effective_image_thumbnail_url).toBeNull();
  });

  it('names the Center, the intensity and the maximum, and the minimum from the delivering service', async () => {
    const id = await session(restrictedActivity, { serviceId });
    const row = (await listSessions()).find((r) => r.id === id);
    expect(row.center_name).toBe('DD North');
    expect(Number(row.intensity_level)).toBe(3);
    expect(Number(row.effective_capacity)).toBe(8);
    expect(Number(row.min_participants)).toBe(2);
  });

  it('has no minimum when no service delivers the event', async () => {
    const id = await session(publicActivity);
    expect((await listSessions()).find((r) => r.id === id).min_participants).toBeNull();
  });

  it('reports the access mode by the Activity\'s Booking Access, and the services when they are required', async () => {
    const pub = await session(publicActivity);
    const restricted = await session(restrictedActivity);
    const priv = await session(privateActivity);
    const rows = await listSessions();
    expect(rows.find((r) => r.id === pub).access_mode).toBe('public');
    const r = rows.find((x) => x.id === restricted);
    expect(r.access_mode).toBe('professional_services');
    expect(r.eligible_professional_services.map((s: any) => s.id)).toEqual([serviceId]);
    expect(rows.find((x) => x.id === priv).access_mode).toBe('private');
  });

  it('never lists another gym\'s occurrence', async () => {
    const id = await session(publicActivity);
    expect((await listSessions(otherGymId)).some((r) => r.id === id)).toBe(false);
  });
});

describe('GET /calendar-events — the Day view details of a standalone event', () => {
  it('carries the event\'s type as its access mode, its Center, image and services', async () => {
    const create = await request.post('/calendar-events').set(headers()).send({
      title: 'DD Standalone',
      starts_at: new Date(Date.now() + 50 * 3600e3).toISOString(),
      ends_at: new Date(Date.now() + 51 * 3600e3).toISOString(),
      center_id: centerId,
      event_type: 'professional_services',
      eligible_professional_service_ids: [serviceId],
    });
    expect(create.status).toBe(201);
    const priv = await request.post('/calendar-events').set(headers()).send({
      title: 'DD Private',
      starts_at: new Date(Date.now() + 52 * 3600e3).toISOString(),
      ends_at: new Date(Date.now() + 53 * 3600e3).toISOString(),
      event_type: 'private',
      capacity: 4,
    });
    expect(priv.status).toBe(201);

    const res = await request.get('/calendar-events').query(range()).set(headers());
    expect(res.status).toBe(200);
    const ps = res.body.find((r: any) => r.id === create.body.id);
    expect(ps.access_mode).toBe('professional_services');
    expect(ps.center_name).toBe('DD North');
    expect(ps.eligible_professional_services.map((s: any) => s.id)).toEqual([serviceId]);
    expect(Number(ps.min_participants)).toBe(2);
    expect(ps.effective_image_url).toBeNull();
    const p = res.body.find((r: any) => r.id === priv.body.id);
    expect(p.access_mode).toBe('private');
    expect(p.min_participants).toBeNull();
  });
});
