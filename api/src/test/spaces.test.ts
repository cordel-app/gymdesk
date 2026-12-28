import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import {
  cleanupTestGyms,
  createTestGym,
  createTestMembership,
  request,
  TEST_AUTH_HEADER,
  TEST_USER_ID,
} from './helpers';

let gymId: string;
let membershipId: number;
let otherGymId: string;
let centerId: number;
let activityTypeId: number;

beforeAll(async () => {
  gymId = await createTestGym('Spaces Test Gym');
  await createTestMembership(gymId, 'admin');
  const { rows: ms } = await db.query<{ id: number }>(
    `SELECT id FROM gym_memberships WHERE gym_id = ? AND user_id = ?`,
    [gymId, TEST_USER_ID],
  );
  membershipId = ms[0].id;

  await db.query(`INSERT INTO centers (gym_id, name) VALUES (?, 'Main Center')`, [gymId]);
  const { rows: cr } = await db.query<{ id: number }>('SELECT LAST_INSERT_ID() AS id');
  centerId = cr[0].id;

  await db.query(
    `INSERT INTO activity_types (gym_id, name, max_capacity, duration_minutes, status) VALUES (?, 'Yoga', 20, 60, 'active')`,
    [gymId],
  );
  const { rows: ar } = await db.query<{ id: number }>('SELECT LAST_INSERT_ID() AS id');
  activityTypeId = ar[0].id;

  otherGymId = await createTestGym('Other Spaces Gym');
  await createTestMembership(otherGymId, 'admin', 'other-user');
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

describe('POST /spaces', () => {
  it('creates a space', async () => {
    const res = await request
      .post('/spaces')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ name: 'Studio A', capacity: 20, center_id: centerId });
    expect(res.status).toBe(201);
    expect(res.body.name).toBe('Studio A');
    expect(res.body.capacity).toBe(20);
    expect(res.body.status).toBe('active');
  });

  it('returns 400 when name missing', async () => {
    const res = await request
      .post('/spaces')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ capacity: 10 });
    expect(res.status).toBe(400);
  });

  it('returns 401 when unauthenticated', async () => {
    const res = await request.post('/spaces').set('x-gym-id', gymId).send({ name: 'X', capacity: 5 });
    expect(res.status).toBe(401);
  });

  it('returns 403 for non-admin', async () => {
    // Create a second gym where TEST_USER_ID is only staff
    const staffGymId = await createTestGym('Staff Only Gym Spaces');
    await createTestMembership(staffGymId, 'front_desk');
    const res = await request
      .post('/spaces')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', staffGymId)
      .send({ name: 'X', capacity: 5 });
    expect(res.status).toBe(403);
  });

  it('returns 409 on duplicate name', async () => {
    await request
      .post('/spaces')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ name: 'Dup Space', capacity: 10 });
    const res = await request
      .post('/spaces')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ name: 'Dup Space', capacity: 10 });
    expect(res.status).toBe(409);
  });
});

describe('GET /spaces', () => {
  it('lists spaces for the gym', async () => {
    const res = await request
      .get('/spaces')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body)).toBe(true);
    expect(res.body.every((s: any) => s.deleted_at === null || s.deleted_at === undefined)).toBe(true);
  });

  it('filters by status', async () => {
    await request
      .post('/spaces')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ name: 'Inactive Space', capacity: 5, status: 'inactive' });
    const res = await request
      .get('/spaces?status=inactive')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(200);
    expect(res.body.every((s: any) => s.status === 'inactive')).toBe(true);
  });

  it('does not return spaces from another gym (tenant isolation)', async () => {
    await db.query(
      `INSERT INTO spaces (gym_id, name, capacity, status, center_id) VALUES (?, 'Other Gym Space', 10, 'active', NULL)`,
      [otherGymId],
    );
    const res = await request
      .get('/spaces')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(200);
    expect(res.body.some((s: any) => s.name === 'Other Gym Space')).toBe(false);
  });
});

describe('GET /spaces/:id', () => {
  it('returns 404 for a space from another gym', async () => {
    const { rows } = await db.query<{ id: number }>(
      `SELECT id FROM spaces WHERE gym_id = ? AND name = 'Other Gym Space' LIMIT 1`,
      [otherGymId],
    );
    const res = await request
      .get(`/spaces/${rows[0].id}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(404);
  });
});

describe('Unlimited capacity (#3737)', () => {
  const post = (body: object) =>
    request.post('/spaces').set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId).send(body);
  const put = (id: number, body: object) =>
    request.put(`/spaces/${id}`).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId).send(body);

  it('creates a space with Unlimited capacity and reports it as null', async () => {
    const res = await post({ name: 'Open Field', capacity: null });
    expect(res.status).toBe(201);
    expect(res.body.capacity).toBeNull();
  });

  it('still requires the capacity field on create', async () => {
    expect((await post({ name: 'No Capacity Field' })).status).toBe(400);
  });

  it('refuses a zero, negative or non-integer capacity', async () => {
    for (const capacity of [0, -3, 2.5, 'ten']) {
      expect((await post({ name: `Bad ${String(capacity)}`, capacity })).status).toBe(400);
    }
  });

  it('switches between a number and Unlimited, and keeps the value when capacity is not sent', async () => {
    const id = (await post({ name: 'Switcher', capacity: 12 })).body.id;
    const toUnlimited = await put(id, { capacity: null });
    expect(toUnlimited.status).toBe(200);
    expect(toUnlimited.body.capacity).toBeNull();
    const renamed = await put(id, { name: 'Switcher Renamed' });
    expect(renamed.body.capacity).toBeNull();
    const back = await put(id, { capacity: 7 });
    expect(back.body.capacity).toBe(7);
  });

  it('copies Unlimited on Duplicate', async () => {
    const id = (await post({ name: 'Dup Unlimited', capacity: null })).body.id;
    const dup = await request.post(`/spaces/${id}/duplicate`).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);
    expect(dup.status).toBe(201);
    expect(dup.body.capacity).toBeNull();
  });

  it('sorts Unlimited spaces after every numeric capacity', async () => {
    const res = await request.get('/spaces?sort=capacity').set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);
    const caps = res.body.map((s: any) => s.capacity);
    const firstNull = caps.indexOf(null);
    expect(firstNull).toBeGreaterThan(-1);
    expect(caps.slice(firstNull).every((c: any) => c === null)).toBe(true);
  });
});

describe('PUT /spaces/:id', () => {
  it('refuses a center of another gym and keeps the stored one', async () => {
    const { insertId: foreignCenterId } = await db.query(
      `INSERT INTO centers (gym_id, name) VALUES (?, 'Foreign Center')`, [otherGymId]);
    const created = await request
      .post('/spaces')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ name: 'Center Isolation Space', capacity: 10, center_id: centerId });
    const res = await request
      .put(`/spaces/${created.body.id}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ center_id: foreignCenterId });
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).not.toContain('Foreign Center');
    const { rows } = await db.query('SELECT center_id FROM spaces WHERE id = ?', [created.body.id]);
    expect(rows[0].center_id).toBe(centerId);

    const same = await request
      .put(`/spaces/${created.body.id}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ center_id: centerId, capacity: 11 });
    expect(same.status).toBe(200);
    expect(same.body.center_name).toBe('Main Center');
  });

  it('updates a space', async () => {
    const create = await request
      .post('/spaces')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ name: 'Update Me', capacity: 10 });
    const id = create.body.id;

    const res = await request
      .put(`/spaces/${id}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ name: 'Updated Name', capacity: 25 });
    expect(res.status).toBe(200);
    expect(res.body.name).toBe('Updated Name');
    expect(res.body.capacity).toBe(25);
  });

  it('accepts under_maintenance status', async () => {
    const create = await request
      .post('/spaces')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ name: 'Maintenance Space', capacity: 10 });
    const id = create.body.id;

    const res = await request
      .put(`/spaces/${id}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ status: 'under_maintenance' });
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('under_maintenance');
  });
});

// #801 — a Space carries no Activity Types. The two routes the removed
// `ACTIVITIES` section drove are gone, `space_activity_types` is dropped
// (migration 197), and the relation that survives is the Activity Type's own
// `default_space_id` (§4, §9), which nothing here may disturb.
describe('#801 — Activities removed from Spaces', () => {
  it('no longer serves GET or PUT /spaces/:id/activity-types', async () => {
    const create = await request
      .post('/spaces')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ name: 'No ATs Space', capacity: 15 });
    const id = create.body.id;

    const read = await request
      .get(`/spaces/${id}/activity-types`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(read.status).toBe(404);

    const write = await request
      .put(`/spaces/${id}/activity-types`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ activity_type_ids: [activityTypeId] });
    expect(write.status).toBe(404);
  });

  it('the space_activity_types table is gone', async () => {
    const { rows } = await db.query<{ cnt: number }>(
      `SELECT COUNT(*) AS cnt FROM information_schema.TABLES
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'space_activity_types'`,
    );
    expect(Number(rows[0].cnt)).toBe(0);
  });

  it('PUT /spaces/:id leaves the Activity Type default space untouched (AC6, AC8)', async () => {
    const create = await request
      .post('/spaces')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ name: 'Default Space Host', capacity: 12 });
    const id = create.body.id;

    await db.query('UPDATE activity_types SET default_space_id = ? WHERE id = ? AND gym_id = ?', [
      id, activityTypeId, gymId,
    ]);

    const res = await request
      .put(`/spaces/${id}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ name: 'Default Space Host (renamed)', capacity: 14, activity_type_ids: [] });
    expect(res.status).toBe(200);

    const { rows } = await db.query<{ default_space_id: number | null }>(
      'SELECT default_space_id FROM activity_types WHERE id = ? AND gym_id = ?',
      [activityTypeId, gymId],
    );
    expect(rows[0].default_space_id).toBe(id);
  });

  it('a duplicated Space copies its own fields and no Activity data (AC5, AC6)', async () => {
    const create = await request
      .post('/spaces')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ name: 'Dup Without ATs', capacity: 9, notes: 'keep me' });

    const res = await request
      .post(`/spaces/${create.body.id}/duplicate`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(201);
    expect(res.body.name).toBe('Dup Without ATs (Copy)');
    expect(res.body.notes).toBe('keep me');
  });
});

describe('POST /spaces/:id/duplicate', () => {
  it('duplicates a space with "(Copy)" suffix', async () => {
    const create = await request
      .post('/spaces')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ name: 'Original Space', capacity: 30, notes: 'some notes' });
    const id = create.body.id;

    const res = await request
      .post(`/spaces/${id}/duplicate`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(201);
    expect(res.body.name).toBe('Original Space (Copy)');
    expect(res.body.capacity).toBe(30);
    expect(res.body.status).toBe('active');
  });
});

describe('DELETE /spaces/:id (soft delete)', () => {
  it('soft-deletes and hides from list', async () => {
    const create = await request
      .post('/spaces')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ name: 'Delete Me Space', capacity: 5 });
    const id = create.body.id;

    const del = await request
      .delete(`/spaces/${id}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(del.status).toBe(204);

    const list = await request
      .get('/spaces')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(list.body.some((s: any) => s.id === id)).toBe(false);

    // Second delete returns 404
    const del2 = await request
      .delete(`/spaces/${id}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(del2.status).toBe(404);
  });
});

// ─── #4395: translatable Name and Description ─────────────────────────────────

describe('Space translations (#4395)', () => {
  const auth = () => ({ Authorization: TEST_AUTH_HEADER, 'x-gym-id': gymId });

  it('creates a space with translations and reports them, localized per field', async () => {
    const created = await request.post('/spaces').set(auth()).send({
      name: 'Main Hall', description: 'The big room', capacity: 30, center_id: centerId,
      translations: { es: { name: 'Sala principal', description: '' }, ca: { name: '', description: 'La sala gran' } },
    });
    expect(created.status).toBe(201);
    expect(created.body.translations).toEqual({
      es: { name: 'Sala principal', description: null },
      ca: { name: null, description: 'La sala gran' },
    });

    const es = await request.get(`/spaces/${created.body.id}`).set(auth()).set('x-locale', 'es');
    expect(es.body.name).toBe('Main Hall');
    expect(es.body.display_name).toBe('Sala principal');
    expect(es.body.display_description).toBe('The big room');

    const ca = await request.get(`/spaces/${created.body.id}`).set(auth()).set('x-locale', 'ca');
    expect(ca.body.display_name).toBe('Main Hall');
    expect(ca.body.display_description).toBe('La sala gran');
  });

  it('a missing description falls back to English, then the first other language alphabetically', async () => {
    const created = await request.post('/spaces').set(auth()).send({
      name: 'Yard', capacity: 8, center_id: centerId,
      translations: { es: { name: 'Patio', description: 'Patio exterior' }, ca: { name: 'Pati', description: 'Pati exterior' } },
    });
    const en = await request.get(`/spaces/${created.body.id}`).set(auth()).set('x-locale', 'en');
    expect(en.body.display_name).toBe('Yard');
    expect(en.body.display_description).toBe('Pati exterior');
  });

  it('a Spanish edit updates Spanish only and keeps English and Catalan', async () => {
    const created = await request.post('/spaces').set(auth()).send({
      name: 'Pool', description: 'Indoor pool', capacity: 10, center_id: centerId,
      translations: { ca: { name: 'Piscina', description: 'Piscina coberta' } },
    });
    const id = created.body.id;
    const res = await request.put(`/spaces/${id}`).set(auth()).send({
      name: 'Pool', description: 'Indoor pool',
      translations: {
        es: { name: 'Piscina climatizada', description: 'Piscina interior' },
        ca: { name: 'Piscina', description: 'Piscina coberta' },
      },
    });
    expect(res.status).toBe(200);
    expect(res.body.name).toBe('Pool');
    expect(res.body.description).toBe('Indoor pool');
    expect(res.body.translations.es).toEqual({ name: 'Piscina climatizada', description: 'Piscina interior' });
    expect(res.body.translations.ca).toEqual({ name: 'Piscina', description: 'Piscina coberta' });
  });

  it('a PUT without translations keeps them; a language sent blank clears it', async () => {
    const created = await request.post('/spaces').set(auth()).send({
      name: 'Gym Floor', capacity: 40, center_id: centerId,
      translations: { es: { name: 'Sala de máquinas' }, ca: { name: 'Sala de màquines' } },
    });
    const id = created.body.id;
    const keep = await request.put(`/spaces/${id}`).set(auth()).send({ capacity: 45 });
    expect(Object.keys(keep.body.translations).sort()).toEqual(['ca', 'es']);
    const clear = await request.put(`/spaces/${id}`).set(auth()).send({
      translations: { es: { name: 'Sala de máquinas' }, ca: { name: '', description: '' } },
    });
    expect(Object.keys(clear.body.translations)).toEqual(['es']);
  });

  it('refuses an unknown locale or a non-string name', async () => {
    const bad = await request.post('/spaces').set(auth()).send({
      name: 'X', capacity: 5, center_id: centerId, translations: { fr: { name: 'Salle' } },
    });
    expect(bad.status).toBe(400);
    const bad2 = await request.post('/spaces').set(auth()).send({
      name: 'Y', capacity: 5, center_id: centerId, translations: { es: { name: 7 } },
    });
    expect(bad2.status).toBe(400);
  });

  it('finds a space by a translated name and a duplicate keeps the translations', async () => {
    const created = await request.post('/spaces').set(auth()).send({
      name: 'Roof Terrace', capacity: 15, center_id: centerId,
      translations: { es: { name: 'Terraza superior' } },
    });
    const found = await request.get('/spaces?search=Terraza').set(auth());
    expect(found.body.map((s: any) => s.id)).toContain(created.body.id);

    const dup = await request.post(`/spaces/${created.body.id}/duplicate`).set(auth());
    expect(dup.status).toBe(201);
    expect(dup.body.translations.es.name).toBe('Terraza superior');
  });
});
