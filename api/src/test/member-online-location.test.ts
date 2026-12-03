// #3832 — a Member may be created Online, with no Default Center.
//
// An Online Member holds no `member_centers` row, the sole-active-center fallback
// never gives them one (not on the centers read, not as the default a
// `member_default_center` plan resolves), and the location is chosen at creation:
// the centers route refuses to assign one afterwards. A physical Member is created
// exactly as before.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import { memberDefaultCenterId } from '../api/plan-center-access';
import {
  TEST_AUTH_HEADER,
  cleanupTestGyms,
  createTestGym,
  createTestMembership,
  request,
} from './helpers';

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

function uniqueEmail(tag: string): string {
  return `online-${tag}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}@test.com`;
}

async function createCenter(gymId: string, name: string): Promise<number> {
  const { insertId } = await db.query(
    "INSERT INTO centers (gym_id, name, status) VALUES (?, ?, 'active')",
    [gymId, name],
  );
  return insertId as number;
}

function post(gymId: string, body: Record<string, unknown>) {
  return request.post('/members').set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId).send(body);
}

describe('Online members (#3832)', () => {
  let multiGymId: string;
  let singleGymId: string;
  let mainCenterId: number;
  let secondCenterId: number;
  let soleCenterId: number;

  beforeAll(async () => {
    multiGymId = await createTestGym('Online Members — two centers');
    singleGymId = await createTestGym('Online Members — one center');
    await createTestMembership(multiGymId);
    await createTestMembership(singleGymId);
    mainCenterId = await createCenter(multiGymId, 'Main');
    secondCenterId = await createCenter(multiGymId, 'Second');
    soleCenterId = await createCenter(singleGymId, 'Only');
  });

  it('creates an Online member with no Default Center in a multi-center gym', async () => {
    const res = await post(multiGymId, { name: 'Online One', email: uniqueEmail('a'), location_type: 'online' });
    expect(res.status).toBe(201);
    expect(res.body.location_type).toBe('online');

    const { rows } = await db.query(
      'SELECT center_id FROM member_centers WHERE member_id = ? AND deleted_at IS NULL',
      [res.body.id],
    );
    expect(rows).toHaveLength(0);

    const centers = await request.get(`/members/${res.body.id}/centers`)
      .set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', multiGymId);
    expect(centers.status).toBe(200);
    expect(centers.body).toEqual([]);
  });

  it('gives an Online member no implied center in a single-center gym', async () => {
    const res = await post(singleGymId, { name: 'Online Two', email: uniqueEmail('b'), location_type: 'online' });
    expect(res.status).toBe(201);

    const centers = await request.get(`/members/${res.body.id}/centers`)
      .set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', singleGymId);
    expect(centers.body).toEqual([]);
    expect(await memberDefaultCenterId(db, singleGymId, res.body.id)).toBeNull();
  });

  it('still implies the sole center for a physical member with no assignment', async () => {
    const { insertId } = await db.query(
      'INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)',
      [singleGymId, 'Legacy Physical', uniqueEmail('c')],
    );
    expect(await memberDefaultCenterId(db, singleGymId, insertId)).toBe(soleCenterId);
  });

  it('refuses an Online member that names a center', async () => {
    const res = await post(multiGymId, {
      name: 'Online Bad', email: uniqueEmail('d'), location_type: 'online', default_center_id: mainCenterId,
    });
    expect(res.status).toBe(400);
  });

  it('refuses an unknown location', async () => {
    const res = await post(multiGymId, { name: 'Moon', email: uniqueEmail('e'), location_type: 'moon' });
    expect(res.status).toBe(400);
  });

  it('still requires a Default Center for a physical member in a multi-center gym', async () => {
    const missing = await post(multiGymId, { name: 'Physical', email: uniqueEmail('f'), location_type: 'physical' });
    expect(missing.status).toBe(400);

    const ok = await post(multiGymId, {
      name: 'Physical', email: uniqueEmail('g'), location_type: 'physical', default_center_id: secondCenterId,
    });
    expect(ok.status).toBe(201);
    expect(ok.body.location_type).toBe('physical');
    const { rows } = await db.query(
      'SELECT center_id, is_default FROM member_centers WHERE member_id = ? AND deleted_at IS NULL',
      [ok.body.id],
    );
    expect(rows).toEqual([{ center_id: secondCenterId, is_default: 1 }]);
  });

  it('creates a physical member when no location is sent, as before', async () => {
    const res = await post(multiGymId, { name: 'Default', email: uniqueEmail('h'), default_center_id: mainCenterId });
    expect(res.status).toBe(201);
    expect(res.body.location_type).toBe('physical');
  });

  it('refuses to assign a center to an Online member afterwards', async () => {
    const created = await post(multiGymId, { name: 'Online Lock', email: uniqueEmail('i'), location_type: 'online' });
    const res = await request.put(`/members/${created.body.id}/centers`)
      .set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', multiGymId)
      .send({ center_ids: [mainCenterId], default_center_id: mainCenterId });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('member_location_online_locked');
  });

  it('reports the location on the members list', async () => {
    const created = await post(multiGymId, { name: 'Online Listed', email: uniqueEmail('j'), location_type: 'online' });
    const res = await request.get('/members?search=Online%20Listed')
      .set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', multiGymId);
    expect(res.status).toBe(200);
    const rows = Array.isArray(res.body) ? res.body : res.body.rows ?? res.body.members;
    const row = rows.find((r: any) => r.id === created.body.id);
    expect(row?.location_type).toBe('online');
  });
});
