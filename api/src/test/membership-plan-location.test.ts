// #3744 stage 1: a Membership Plan's location (a physical Center or Online),
// chosen at creation, locked to its kind, and the Plans table's Center filter
// and header sorting.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';

let gymId: string;
let otherGymId: string;
let centerA: number;
let centerB: number;
let otherGymCenter: number;

const api = {
  post: (path: string, gym = gymId) => request.post(path).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym),
  put: (path: string, gym = gymId) => request.put(path).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym),
  get: (path: string, gym = gymId) => request.get(path).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym),
};

async function createPlan(body: Record<string, unknown>) {
  return api.post('/membership-plans').send({ name: `Loc-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, ...body });
}

beforeAll(async () => {
  gymId = await createTestGym('Plan Location Gym');
  await createTestMembership(gymId, 'admin');
  otherGymId = await createTestGym('Plan Location Other Gym');
  await createTestMembership(otherGymId, 'admin');
  ({ insertId: centerA } = await db.query(`INSERT INTO centers (gym_id, name, status) VALUES (?, 'Alpha', 'active')`, [gymId]));
  ({ insertId: centerB } = await db.query(`INSERT INTO centers (gym_id, name, status) VALUES (?, 'Beta', 'active')`, [gymId]));
  ({ insertId: otherGymCenter } = await db.query(`INSERT INTO centers (gym_id, name, status) VALUES (?, 'Elsewhere', 'active')`, [otherGymId]));
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

describe('POST /membership-plans with a location', () => {
  it('creates a plan at a physical Center as specific_centers with that one Center', async () => {
    const res = await createPlan({ location: centerA });
    expect(res.status).toBe(201);
    expect(res.body.center_access_mode).toBe('specific_centers');
    expect(res.body.centers.map((c: { id: number }) => c.id)).toEqual([centerA]);
  });

  it('creates an Online plan', async () => {
    const res = await createPlan({ location: 'online' });
    expect(res.status).toBe(201);
    expect(res.body.center_access_mode).toBe('online');
    expect(res.body.centers).toEqual([]);
  });

  it('keeps the default when no location is sent', async () => {
    const res = await createPlan({});
    expect(res.status).toBe(201);
    expect(res.body.center_access_mode).toBe('specific_centers');
    expect(res.body.centers).toEqual([]);
  });

  it("refuses another gym's Center and an invalid value, creating nothing", async () => {
    const name = `Refused-${Date.now()}`;
    const foreign = await api.post('/membership-plans').send({ name, location: otherGymCenter });
    expect(foreign.status).toBe(400);
    const bad = await api.post('/membership-plans').send({ name, location: 'moon' });
    expect(bad.status).toBe(400);
    const { rows } = await db.query('SELECT id FROM membership_plans WHERE gym_id = ? AND name = ?', [gymId, name]);
    expect(rows).toHaveLength(0);
  });
});

// #3884: a location type, then a physical plan's center applicability.
describe('POST /membership-plans with a location type', () => {
  it('creates a physical plan at All centers or the Member default center without naming a center', async () => {
    const all = await createPlan({ location: 'physical', center_access_mode: 'all_centers' });
    expect(all.status).toBe(201);
    expect(all.body.center_access_mode).toBe('all_centers');
    expect(all.body.centers).toEqual([]);
    const def = await createPlan({ location: 'physical', center_access_mode: 'member_default_center' });
    expect(def.status).toBe(201);
    expect(def.body.center_access_mode).toBe('member_default_center');
  });

  it('creates a physical plan at several specific centers', async () => {
    const res = await createPlan({ location: 'physical', center_access_mode: 'specific_centers', center_ids: [centerA, centerB] });
    expect(res.status).toBe(201);
    expect(res.body.center_access_mode).toBe('specific_centers');
    expect(res.body.centers.map((c: { id: number }) => c.id).sort()).toEqual([centerA, centerB].sort());
  });

  it('refuses Specific centers with none selected, or with a foreign or Online mode, creating nothing', async () => {
    const name = `Empty-${Date.now()}`;
    const empty = await api.post('/membership-plans').send({ name, location: 'physical', center_access_mode: 'specific_centers', center_ids: [] });
    expect(empty.status).toBe(400);
    expect(empty.body.code).toBe('specific_centers_required');
    const foreign = await api.post('/membership-plans').send({ name, location: 'physical', center_access_mode: 'specific_centers', center_ids: [centerA, otherGymCenter] });
    expect(foreign.status).toBe(400);
    const onlineMode = await api.post('/membership-plans').send({ name, location: 'physical', center_access_mode: 'online' });
    expect(onlineMode.status).toBe(400);
    const { rows } = await db.query('SELECT id FROM membership_plans WHERE gym_id = ? AND name = ?', [gymId, name]);
    expect(rows).toHaveLength(0);
  });
});

describe('PUT /membership-plans/:id/centers refuses an empty Specific centers selection', () => {
  it('refuses saving Specific centers with none checked and keeps the stored configuration', async () => {
    const { body: plan } = await createPlan({ location: 'physical', center_access_mode: 'all_centers' });
    const res = await api.put(`/membership-plans/${plan.id}/centers`).send({ center_access_mode: 'specific_centers', center_ids: [] });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('specific_centers_required');
    const { rows } = await db.query('SELECT center_access_mode FROM membership_plans WHERE id = ?', [plan.id]);
    expect(rows[0].center_access_mode).toBe('all_centers');
  });

  it('keeps a plan already saved at specific centers with none named', async () => {
    const { body: plan } = await createPlan({});
    const res = await api.put(`/membership-plans/${plan.id}/centers`).send({ center_access_mode: 'specific_centers', center_ids: [] });
    expect(res.status).toBe(200);
    expect(res.body).toEqual([]);
  });
});

describe('PUT /membership-plans/:id/centers keeps the location kind', () => {
  it('lets a physical plan move to another physical Center or configuration', async () => {
    const { body: plan } = await createPlan({ location: centerA });
    const moved = await api.put(`/membership-plans/${plan.id}/centers`).send({ center_access_mode: 'specific_centers', center_ids: [centerB] });
    expect(moved.status).toBe(200);
    expect(moved.body.map((c: { id: number }) => c.id)).toEqual([centerB]);
    const all = await api.put(`/membership-plans/${plan.id}/centers`).send({ center_access_mode: 'all_centers' });
    expect(all.status).toBe(200);
  });

  it('refuses moving a physical plan to Online', async () => {
    const { body: plan } = await createPlan({ location: centerA });
    const res = await api.put(`/membership-plans/${plan.id}/centers`).send({ center_access_mode: 'online' });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('plan_location_physical_only');
    const { rows } = await db.query('SELECT center_access_mode FROM membership_plans WHERE id = ?', [plan.id]);
    expect(rows[0].center_access_mode).toBe('specific_centers');
  });

  it('refuses changing the location of an Online plan', async () => {
    const { body: plan } = await createPlan({ location: 'online' });
    const res = await api.put(`/membership-plans/${plan.id}/centers`).send({ center_access_mode: 'specific_centers', center_ids: [centerA] });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('plan_location_online_locked');
    const { rows } = await db.query('SELECT center_access_mode FROM membership_plans WHERE id = ?', [plan.id]);
    expect(rows[0].center_access_mode).toBe('online');
  });
});

describe('GET /membership-plans filter and sort', () => {
  let atA: number;
  let atB: number;
  let online: number;
  let everywhere: number;
  let memberDefault: number;

  beforeAll(async () => {
    const g = await createTestGym('Plan Location List Gym');
    await createTestMembership(g, 'admin');
    gymId = g;
    ({ insertId: centerA } = await db.query(`INSERT INTO centers (gym_id, name, status) VALUES (?, 'Alpha', 'active')`, [g]));
    ({ insertId: centerB } = await db.query(`INSERT INTO centers (gym_id, name, status) VALUES (?, 'Beta', 'active')`, [g]));
    atA = (await createPlan({ name: 'C plan', location: centerA })).body.id;
    atB = (await createPlan({ name: 'A plan', location: centerB })).body.id;
    online = (await createPlan({ name: 'B plan', location: 'online' })).body.id;
    everywhere = (await createPlan({ name: 'D plan', location: centerA })).body.id;
    await api.put(`/membership-plans/${everywhere}/centers`).send({ center_access_mode: 'all_centers' });
    memberDefault = (await createPlan({ name: 'E plan', location: centerA })).body.id;
    await api.put(`/membership-plans/${memberDefault}/centers`).send({ center_access_mode: 'member_default_center' });
  });

  it('finds the plans at a Center (named, or spanning every Center)', async () => {
    const res = await api.get(`/membership-plans?location=${centerA}`);
    expect(res.status).toBe(200);
    expect(res.body.map((p: { id: number }) => p.id).sort()).toEqual([atA, everywhere].sort());
  });

  it('finds the Online plans', async () => {
    const res = await api.get('/membership-plans?location=online');
    expect(res.body.map((p: { id: number }) => p.id)).toEqual([online]);
  });

  it('refuses an invalid location filter', async () => {
    const res = await api.get('/membership-plans?location=nowhere');
    expect(res.status).toBe(400);
  });

  // #3989: the default order is the custom one staff drag; Name is a header.
  it('sorts by any header on request', async () => {
    const byName = await api.get('/membership-plans?sort=name&order=asc');
    expect(byName.body.map((p: { name: string }) => p.name)).toEqual(['A plan', 'B plan', 'C plan', 'D plan', 'E plan']);
    const desc = await api.get('/membership-plans?sort=name&order=desc');
    expect(desc.body[0].name).toBe('E plan');
    const byCenter = await api.get('/membership-plans?sort=center&order=asc');
    expect(byCenter.body.map((p: { id: number }) => p.id)).toEqual([everywhere, memberDefault, atA, atB, online]);
  });

  it('does not leak another gym\'s plans through the filter', async () => {
    const res = await api.get(`/membership-plans?location=${otherGymCenter}`);
    expect(res.body).toEqual([]);
  });
});
