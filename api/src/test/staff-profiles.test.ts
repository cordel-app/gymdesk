/**
 * #4060 — a Staff member holds one or more profiles, and a login's access is the
 * union of its profiles' roles. The combined Personal Trainer & Nutritionist
 * profile is retired.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, TEST_USER_ID, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

const BASE = { first_name: 'Pat', last_name: 'Multi', hire_date: '2025-01-15' };
let n = 0;
const email = () => `multi-${Date.now()}-${n++}@gym.test`;

async function profilesInDb(staffId: number): Promise<string[]> {
  const { rows } = await db.query<{ profile: string }>(
    'SELECT profile FROM staff_profiles WHERE staff_id = ? ORDER BY id', [staffId]);
  return rows.map((r) => r.profile);
}

describe('Staff profiles (#4060)', () => {
  let gymId: string;
  let otherGymId: string;

  beforeAll(async () => {
    gymId = await createTestGym('Staff Profiles Gym');
    otherGymId = await createTestGym('Staff Profiles Other Gym');
    await createTestMembership(gymId, 'admin');
  });

  const post = (body: Record<string, unknown>, gym = gymId) =>
    request.post('/staff').set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym).send(body);

  it('creates a staff member with several profiles, primary first in the canonical order', async () => {
    const res = await post({ ...BASE, email: email(), profiles: ['Nutritionist', 'Personal Trainer'] });
    expect(res.status).toBe(201);
    expect(res.body.profiles).toEqual(['Personal Trainer', 'Nutritionist']);
    expect(res.body.profile).toBe('Personal Trainer');
    expect(await profilesInDb(res.body.id)).toEqual(['Personal Trainer', 'Nutritionist']);

    const read = await request.get(`/staff/${res.body.id}`).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);
    expect(read.body.profiles).toEqual(['Personal Trainer', 'Nutritionist']);
  });

  it('still accepts a single legacy `profile`', async () => {
    const res = await post({ ...BASE, email: email(), profile: 'Front Desk' });
    expect(res.status).toBe(201);
    expect(res.body.profiles).toEqual(['Front Desk']);
  });

  it('refuses an empty selection, an unknown profile and the retired combined profile', async () => {
    expect((await post({ ...BASE, email: email(), profiles: [] })).status).toBe(400);
    expect((await post({ ...BASE, email: email(), profiles: ['Personal Trainer', 'Wizard'] })).status).toBe(400);
    expect((await post({ ...BASE, email: email(), profile: 'Personal Trainer & Nutritionist' })).status).toBe(400);
  });

  it('adds and removes profiles on update, and keeps them when a save names none', async () => {
    const created = await post({ ...BASE, email: email(), profiles: ['Front Desk'] });
    const id = created.body.id;
    const put = (body: Record<string, unknown>) =>
      request.put(`/staff/${id}`).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId).send(body);

    let res = await put({ profiles: ['Accountant', 'Front Desk'] });
    expect(res.status).toBe(200);
    expect(res.body.profiles).toEqual(['Front Desk', 'Accountant']);

    res = await put({ notes: 'unrelated' });
    expect(res.body.profiles).toEqual(['Front Desk', 'Accountant']);

    res = await put({ profiles: ['Accountant'] });
    expect(res.body.profiles).toEqual(['Accountant']);
    expect(res.body.profile).toBe('Accountant');
    expect(await profilesInDb(id)).toEqual(['Accountant']);

    expect((await put({ profiles: [] })).status).toBe(400);
    expect(await profilesInDb(id)).toEqual(['Accountant']);
  });

  it('filters the list by any profile a record holds, and Duplicate copies them', async () => {
    const created = await post({ ...BASE, last_name: 'Filtered', email: email(), profiles: ['Personal Trainer', 'Nutritionist'] });
    const list = await request.get('/staff?profile=Nutritionist').set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);
    expect(list.body.map((r: any) => r.id)).toContain(created.body.id);

    const dup = await request.post(`/staff/${created.body.id}/duplicate`).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);
    expect(dup.status).toBe(201);
    expect(dup.body.profiles).toEqual(['Personal Trainer', 'Nutritionist']);
  });

  it('does not reach another gym\'s staff', async () => {
    const created = await post({ ...BASE, email: email(), profiles: ['Front Desk'] });
    const res = await request.put(`/staff/${created.body.id}`).set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', otherGymId).send({ profiles: ['Accountant'] });
    expect([403, 404]).toContain(res.status);
  });
});

describe('a login\'s access is the union of its staff profiles\' roles (#4060)', () => {
  let gymId: string;
  let membershipId: number;
  let staffId: number;

  beforeAll(async () => {
    gymId = await createTestGym('Staff Union Gym');
    await createTestMembership(gymId, 'accountant');
    const { rows } = await db.query<{ id: number }>(
      'SELECT id FROM gym_memberships WHERE gym_id = ? AND user_id = ?', [gymId, TEST_USER_ID]);
    membershipId = rows[0].id;
    const { insertId } = await db.query(
      `INSERT INTO staff (gym_id, gym_membership_id, first_name, last_name, email, profile, employment_status, current_status, hire_date)
       VALUES (?, ?, 'Acc', 'Nut', ?, 'Accountant', 'active', 'available', '2026-01-01')`,
      [gymId, membershipId, email()]);
    staffId = Number(insertId);
    await db.query(`INSERT INTO staff_profiles (gym_id, staff_id, profile) VALUES (?, ?, 'Accountant')`, [gymId, staffId]);
  });

  const members = () => request.get('/members').set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);

  it('an Accountant alone has no Members access', async () => {
    expect((await members()).status).toBe(403);
  });

  it('an Accountant who is also a Nutritionist reads Members, and /gyms reports both roles', async () => {
    await db.query(`INSERT INTO staff_profiles (gym_id, staff_id, profile) VALUES (?, ?, 'Nutritionist')`, [gymId, staffId]);
    expect((await members()).status).toBe(200);

    const gyms = await request.get('/gyms').set('Authorization', TEST_AUTH_HEADER);
    const gym = gyms.body.find((g: any) => g.id === gymId);
    expect(gym.role).toBe('accountant');
    expect(gym.roles).toEqual(['accountant', 'nutritionist']);
  });

  it('a deleted Staff record grants nothing beyond the login\'s own role', async () => {
    await db.query('UPDATE staff SET deleted_at = UTC_TIMESTAMP() WHERE id = ?', [staffId]);
    expect((await members()).status).toBe(403);
    await db.query('UPDATE staff SET deleted_at = NULL WHERE id = ?', [staffId]);
  });
});
