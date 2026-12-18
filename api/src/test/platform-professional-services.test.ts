// #1817: Cordel → Base Professional Services (/platform/professional-services).

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClerkClient } from '@clerk/backend';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';

const superadminUser = { publicMetadata: { platform_role: 'superadmin' }, fullName: 'Test Admin', firstName: 'Test', lastName: 'Admin' };
const regularUser = { publicMetadata: {}, fullName: 'Test User', firstName: 'Test', lastName: 'User' };

function mockUser(u: unknown) {
  const client = vi.mocked(createClerkClient).mock.results[0]?.value;
  if (client) vi.mocked(client.users.getUser).mockResolvedValue(u as any);
}

const PREFIX = `TestBasePS-${Date.now()}`;
let gymId: string;
const body = (n: string, extra: Record<string, unknown> = {}) => ({
  name: `${PREFIX}-${n}`,
  description: 'English text',
  max_capacity: 6,
  translations: { es: { name: `${PREFIX}-${n}-es`, description: 'Texto' }, ca: { name: `${PREFIX}-${n}-ca` } },
  ...extra,
});
const auth = (r: any) => r.set('Authorization', TEST_AUTH_HEADER);

beforeAll(async () => {
  gymId = await createTestGym('BasePSGym');
  await createTestMembership(gymId, 'admin');
});

afterAll(async () => {
  await db.query('DELETE FROM professional_services WHERE gym_id IS NULL AND name LIKE ?', [`%${PREFIX}%`]);
  await cleanupTestGyms();
  await db.end();
});

beforeEach(() => mockUser(superadminUser));

describe('auth', () => {
  it('refuses a non-superadmin', async () => {
    mockUser(regularUser);
    expect((await auth(request.get('/platform/professional-services'))).status).toBe(403);
    expect((await auth(request.post('/platform/professional-services')).send(body('x'))).status).toBe(403);
  });
  it('refuses an unauthenticated request', async () => {
    expect((await request.get('/platform/professional-services')).status).toBe(401);
  });
});

describe('CRUD', () => {
  let id: number;

  it('creates with max capacity and three languages, visible to existing gyms', async () => {
    const res = await auth(request.post('/platform/professional-services')).send(body('a'));
    expect(res.status).toBe(201);
    id = res.body.id;
    expect(res.body.max_capacity).toBe(6);
    expect(res.body.translations.es.name).toBe(`${PREFIX}-a-es`);
    expect(res.body.translations.ca.description).toBeNull();
    const { rows } = await db.query('SELECT status FROM gym_professional_services WHERE gym_id = ? AND professional_service_id = ?', [gymId, id]);
    expect(rows).toHaveLength(1);
  });

  it('rejects invalid capacity', async () => {
    for (const bad of [0, -1, 1.5, 'x']) {
      const r = await auth(request.post('/platform/professional-services')).send(body('bad', { max_capacity: bad }));
      expect(r.status).toBe(400);
    }
  });

  it('needs only the English name: translations are optional (#2441)', async () => {
    const partial = await auth(request.post('/platform/professional-services')).send(body('opt1', { translations: { es: { name: 'x' } } }));
    expect(partial.status).toBe(201);
    const none = await auth(request.post('/platform/professional-services')).send({ name: `${PREFIX}-opt2` });
    expect(none.status).toBe(201);
    const noName = await auth(request.post('/platform/professional-services')).send({ name: ' ' });
    expect(noName.status).toBe(400);
  });

  it('lists, reads and edits; omitted translations are kept', async () => {
    const list = await auth(request.get(`/platform/professional-services?q=${PREFIX}-a`));
    expect(list.body.map((r: any) => r.id)).toContain(id);
    const upd = await auth(request.put(`/platform/professional-services/${id}`)).send({ max_capacity: 10 });
    expect(upd.status).toBe(200);
    expect(upd.body.max_capacity).toBe(10);
    expect(upd.body.translations.es.name).toBe(`${PREFIX}-a-es`);
    const cleared = await auth(request.put(`/platform/professional-services/${id}`)).send({ max_capacity: null });
    expect(cleared.body.max_capacity).toBeNull();
    expect((await auth(request.put(`/platform/professional-services/${id}`)).send({ max_capacity: 0 })).status).toBe(400);
  });

  it('does not expose gym-owned services', async () => {
    const { insertId } = await db.query(
      "INSERT INTO professional_services (gym_id, name, is_system, created_by) VALUES (?, ?, 0, 'test')", [gymId, `${PREFIX}-gym`]);
    expect((await auth(request.get(`/platform/professional-services/${insertId}`))).status).toBe(404);
    expect((await auth(request.delete(`/platform/professional-services/${insertId}`))).status).toBe(404);
  });

  it('soft-deletes an unused service', async () => {
    const fresh = await auth(request.post('/platform/professional-services')).send(body('del'));
    const del = await auth(request.delete(`/platform/professional-services/${fresh.body.id}`));
    expect(del.status).toBe(204);
    expect((await auth(request.get(`/platform/professional-services/${fresh.body.id}`))).status).toBe(404);
    const { rows } = await db.query('SELECT deleted_at FROM professional_services WHERE id = ?', [fresh.body.id]);
    expect(rows[0].deleted_at).not.toBeNull();
  });
});

// #4607: Duplicate on a Base service — a new Base row named `Copy of <name>`,
// immediately below its source, with both image references, in no gym's scope.
describe('POST /:id/duplicate', () => {
  const IMG = 'https://cdn.example.test/cordel/professional_services/dup/master.webp';
  const THUMB = 'https://cdn.example.test/cordel/professional_services/dup/thumb.webp';
  const ids: Record<string, number> = {};
  const listNames = async () =>
    (await auth(request.get(`/platform/professional-services?q=${PREFIX}-dup`))).body.map((r: any) => r.name);

  beforeAll(async () => {
    mockUser(superadminUser);
    // Created in an order that is not alphabetical, so the list's order is the position's.
    for (const n of ['dupC', 'dupA', 'dupB']) {
      const res = await auth(request.post('/platform/professional-services')).send(body(n, { booking_type: 'family_only' }));
      expect(res.status).toBe(201);
      ids[n] = res.body.id;
    }
    await db.query('UPDATE professional_services SET image_url = ?, image_thumbnail_url = ? WHERE id = ?', [IMG, THUMB, ids.dupA]);
  });

  it('creates an independent copy named "Copy of <name>" immediately below its source', async () => {
    expect(await listNames()).toEqual([`${PREFIX}-dupC`, `${PREFIX}-dupA`, `${PREFIX}-dupB`]);
    const gymRowsBefore = await db.query<{ n: number }>('SELECT COUNT(*) AS n FROM professional_services WHERE gym_id IS NOT NULL');

    const res = await auth(request.post(`/platform/professional-services/${ids.dupA}/duplicate`));
    expect(res.status).toBe(201);
    expect(res.body.id).not.toBe(ids.dupA);
    expect(res.body.name).toBe(`Copy of ${PREFIX}-dupA`);
    expect(res.body.image_url).toBe(IMG);
    expect(res.body.image_thumbnail_url).toBe(THUMB);
    expect(res.body.max_capacity).toBe(6);
    expect(res.body.booking_type).toBe('family_only');
    expect(res.body.translations.es.name).toBe(`Copy of ${PREFIX}-dupA-es`);
    expect(await listNames()).toEqual([`${PREFIX}-dupC`, `${PREFIX}-dupA`, `Copy of ${PREFIX}-dupA`, `${PREFIX}-dupB`]);

    // The copy is a Base service every gym may use; no gym service was created.
    const { rows } = await db.query('SELECT gym_id, is_system FROM professional_services WHERE id = ?', [res.body.id]);
    expect(rows[0]).toMatchObject({ gym_id: null, is_system: 1 });
    const avail = await db.query('SELECT status FROM gym_professional_services WHERE gym_id = ? AND professional_service_id = ?', [gymId, res.body.id]);
    expect(avail.rows).toEqual([{ status: 'active' }]);
    const gymRowsAfter = await db.query<{ n: number }>('SELECT COUNT(*) AS n FROM professional_services WHERE gym_id IS NOT NULL');
    expect(Number(gymRowsAfter.rows[0].n)).toBe(Number(gymRowsBefore.rows[0].n));

    // The source is unchanged, and editing the copy leaves it alone.
    const edit = await auth(request.put(`/platform/professional-services/${res.body.id}`)).send({ max_capacity: 9 });
    expect(edit.status).toBe(200);
    const src = await auth(request.get(`/platform/professional-services/${ids.dupA}`));
    expect(src.body).toMatchObject({ name: `${PREFIX}-dupA`, max_capacity: 6, image_url: IMG, image_thumbnail_url: THUMB });
    expect(src.body.translations.es.name).toBe(`${PREFIX}-dupA-es`);
  });

  it('a duplicate of the last service goes last, and a new service still goes after it', async () => {
    const dup = await auth(request.post(`/platform/professional-services/${ids.dupB}/duplicate`));
    expect(dup.status).toBe(201);
    const created = await auth(request.post('/platform/professional-services')).send(body('dupD'));
    expect(created.status).toBe(201);
    expect(await listNames()).toEqual([
      `${PREFIX}-dupC`, `${PREFIX}-dupA`, `Copy of ${PREFIX}-dupA`, `${PREFIX}-dupB`, `Copy of ${PREFIX}-dupB`, `${PREFIX}-dupD`,
    ]);
  });

  it('answers 404 for a gym-owned service or an unknown id, and refuses a non-superadmin', async () => {
    const { insertId } = await db.query(
      "INSERT INTO professional_services (gym_id, name, slug, is_system) VALUES (?, 'Gym Dup Probe', 'gym-dup-probe', 0)", [gymId],
    );
    expect((await auth(request.post(`/platform/professional-services/${insertId}/duplicate`))).status).toBe(404);
    expect((await auth(request.post('/platform/professional-services/999999999/duplicate'))).status).toBe(404);
    mockUser(regularUser);
    expect((await auth(request.post(`/platform/professional-services/${ids.dupC}/duplicate`))).status).toBe(403);
    expect((await request.post(`/platform/professional-services/${ids.dupC}/duplicate`)).status).toBe(401);
  });
});
