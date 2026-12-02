// #3739: a Staff member's Assigned Centers — All centers, Specific centers and Online.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';

let gymId: string;
let c1: number;
let c2: number;

async function createStaff(): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO staff (gym_id, first_name, last_name, email, profile, hire_date, employment_status, current_status, created_at, modified_at)
     VALUES (?, 'Loc', 'Staff', ?, 'Personal Trainer', '2025-01-01', 'active', 'available', UTC_TIMESTAMP(), UTC_TIMESTAMP())`,
    [gymId, `loc-${Date.now()}-${Math.random().toString(36).slice(2, 7)}@gym.test`],
  );
  return insertId as number;
}

async function createCenter(name: string): Promise<number> {
  const { insertId } = await db.query('INSERT INTO centers (gym_id, name, status) VALUES (?, ?, ?)', [gymId, name, 'active']);
  return insertId as number;
}

const put = (staffId: number, body: Record<string, unknown>) =>
  request.put(`/staff/${staffId}/centers`).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId).send(body);
const get = (path: string) => request.get(path).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);

beforeAll(async () => {
  gymId = await createTestGym('Staff Locations Gym');
  await createTestMembership(gymId, 'admin');
  c1 = await createCenter('Loc Center 1');
  c2 = await createCenter('Loc Center 2');
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

describe('PUT /staff/:id/centers with all_centers and online_access', () => {
  it('saves All centers with no specific rows, and reports it on the staff row', async () => {
    const staffId = await createStaff();
    await put(staffId, { center_ids: [c1, c2], default_center_id: c1 });

    const res = await put(staffId, { all_centers: true, online_access: false, center_ids: [] });
    expect(res.status).toBe(200);
    expect(res.body).toEqual([]);

    const row = await get(`/staff/${staffId}`);
    expect(row.body.all_centers).toBe(1);
    expect(row.body.online_access).toBe(0);
  });

  it('refuses All centers together with specific centers', async () => {
    const staffId = await createStaff();
    const res = await put(staffId, { all_centers: true, center_ids: [c1] });
    expect(res.status).toBe(400);
  });

  it('assigns Online independently of physical centers', async () => {
    const staffId = await createStaff();
    const res = await put(staffId, { online_access: true, center_ids: [] });
    expect(res.status).toBe(200);
    const row = await get(`/staff/${staffId}`);
    expect(row.body.online_access).toBe(1);
    expect(row.body.all_centers).toBe(0);
  });

  it('switching back to specific centers clears All centers and keeps Online when not mentioned', async () => {
    const staffId = await createStaff();
    await put(staffId, { all_centers: true, online_access: true, center_ids: [] });
    const res = await put(staffId, { all_centers: false, center_ids: [c2] });
    expect(res.status).toBe(200);
    expect(res.body.map((r: any) => r.center_id)).toEqual([c2]);
    const row = await get(`/staff/${staffId}`);
    expect(row.body.all_centers).toBe(0);
    expect(row.body.online_access).toBe(1);
  });

  it('refuses a non-boolean flag', async () => {
    const staffId = await createStaff();
    const res = await put(staffId, { online_access: 'false', center_ids: [] });
    expect(res.status).toBe(400);
  });
});

describe('GET /staff?center_id= with All centers', () => {
  it('lists a staff member assigned to all centers under every center, a later one included', async () => {
    const allId = await createStaff();
    const specificId = await createStaff();
    await put(allId, { all_centers: true, center_ids: [] });
    await put(specificId, { center_ids: [c1] });
    const later = await createCenter('Loc Center Later');

    const atLater = await get(`/staff?center_id=${later}`);
    expect(atLater.status).toBe(200);
    const ids = atLater.body.map((r: any) => r.id);
    expect(ids).toContain(allId);
    expect(ids).not.toContain(specificId);

    const atC1 = (await get(`/staff?center_id=${c1}`)).body.map((r: any) => r.id);
    expect(atC1).toEqual(expect.arrayContaining([allId, specificId]));
  });
});

describe('POST /staff and duplicate', () => {
  it('creates with All centers and Online, and Duplicate copies both', async () => {
    const res = await request.post('/staff').set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId).send({
      first_name: 'New', last_name: 'Loc', email: `newloc-${Date.now()}@gym.test`, profile: 'Personal Trainer',
      hire_date: '2025-01-01', employment_status: 'inactive', all_centers: true, online_access: true,
    });
    expect(res.status).toBe(201);
    expect(res.body.all_centers).toBe(1);
    expect(res.body.online_access).toBe(1);
    const { rows } = await db.query('SELECT 1 FROM staff_centers WHERE staff_id = ? AND deleted_at IS NULL', [res.body.id]);
    expect(rows).toHaveLength(0);

    const dup = await request.post(`/staff/${res.body.id}/duplicate`).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);
    expect(dup.status).toBe(201);
    expect(dup.body.all_centers).toBe(1);
    expect(dup.body.online_access).toBe(1);
  });
});
