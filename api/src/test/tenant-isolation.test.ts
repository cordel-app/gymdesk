import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import {
  TEST_AUTH_HEADER,
  TEST_USER_ID,
  cleanupTestGyms,
  createTestGym,
  createTestMembership,
  request,
} from './helpers';

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

describe('Tenant isolation', () => {
  let gymA: string;
  let gymB: string;
  let memberIdInA: number;

  beforeAll(async () => {
    gymA = await createTestGym('Gym A');
    gymB = await createTestGym('Gym B');
    await createTestMembership(gymA, 'admin');
    await createTestMembership(gymB, 'admin');

    // Insert a center for gymA (needed by POST /members)
    const { insertId: centerId } = await db.query(
      `INSERT INTO centers (gym_id, name) VALUES (?, 'Main')`,
      [gymA],
    );

    const { insertId } = await db.query(
      `INSERT INTO members (gym_id, name, email) VALUES (?, 'Alice', 'alice@gymA.test')`,
      [gymA],
    );
    memberIdInA = insertId;
    await db.query(
      `INSERT INTO member_centers (gym_id, member_id, center_id, is_default, assigned_at)
       VALUES (?, ?, ?, 1, UTC_TIMESTAMP())`,
      [gymA, memberIdInA, centerId],
    );
  });

  it('returns 404 when reading a gym-A member with gym-B credentials', async () => {
    const res = await request
      .get(`/members/${memberIdInA}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymB);

    expect(res.status).toBe(404);
  });

  it('returns 404 when updating a gym-A member with gym-B credentials', async () => {
    const res = await request
      .put(`/members/${memberIdInA}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymB)
      .send({ name: 'Hacked' });

    expect(res.status).toBe(404);
  });

  it('returns 404 when deleting a gym-A member with gym-B credentials', async () => {
    const res = await request
      .delete(`/members/${memberIdInA}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymB);

    expect(res.status).toBe(404);
  });

  it('list only returns members belonging to the requesting gym', async () => {
    const res = await request
      .get('/members')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymB);

    expect(res.status).toBe(200);
    const ids: number[] = res.body.map((m: any) => m.id);
    expect(ids).not.toContain(memberIdInA);
  });
});

// `/gyms/:gymId/memberships` authorized the gym of the `x-gym-id` header and wrote to the gym of
// the path. The routes are gone: a login is managed through `/staff/:id/access`.
describe('Gym logins are not reachable through another gym', () => {
  const VICTIM_USER_ID = 'user-of-gym-d';
  let gymC: string;
  let gymD: string;

  const loginsOfD = async () => {
    const { rows } = await db.query<{ user_id: string; role: string }>(
      'SELECT user_id, role FROM gym_memberships WHERE gym_id = ?', [gymD]);
    return rows;
  };

  beforeAll(async () => {
    gymC = await createTestGym('Gym C');
    gymD = await createTestGym('Gym D');
    await createTestMembership(gymC, 'admin', TEST_USER_ID);
    await createTestMembership(gymD, 'admin', VICTIM_USER_ID);
  });

  it('an admin of gym C cannot list the logins of gym D', async () => {
    const res = await request
      .get(`/gyms/${gymD}/memberships`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymC);

    expect(res.status).toBe(404);
    expect(JSON.stringify(res.body)).not.toContain(VICTIM_USER_ID);
  });

  it('an admin of gym C cannot give themselves a login in gym D', async () => {
    const res = await request
      .post(`/gyms/${gymD}/memberships`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymC)
      .send({ user_id: TEST_USER_ID, role: 'admin' });

    expect(res.status).toBe(404);
    expect(await loginsOfD()).toEqual([{ user_id: VICTIM_USER_ID, role: 'admin' }]);
  });

  it('an admin of gym C cannot remove a login of gym D', async () => {
    const res = await request
      .delete(`/gyms/${gymD}/memberships/${VICTIM_USER_ID}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymC);

    expect(res.status).toBe(404);
    expect(await loginsOfD()).toEqual([{ user_id: VICTIM_USER_ID, role: 'admin' }]);
  });
});

describe('A deleted gym', () => {
  it('lets none of its people in, and does again if it is brought back', async () => {
    const gym = await createTestGym('Deleted Gym');
    await createTestMembership(gym, 'admin');
    const read = () => request.get('/members').set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym);
    expect((await read()).status).toBe(200);

    await db.query('UPDATE gyms SET deleted_at = UTC_TIMESTAMP() WHERE id = ?', [gym]);
    expect((await read()).status).toBe(403);

    await db.query('UPDATE gyms SET deleted_at = NULL WHERE id = ?', [gym]);
    expect((await read()).status).toBe(200);
  });
});
