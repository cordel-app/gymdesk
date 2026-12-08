/**
 * #4108 — `GET /gyms` is the Admin app's list of gyms, so it holds only the gyms
 * the user works in. A Members App login (a `gym_memberships` row whose only
 * role is `member`) gets none, which is what keeps a member out of the Admin.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, TEST_USER_ID, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

describe('Admin gym list excludes member-only gyms (#4108)', () => {
  let memberOnlyGymId: string;
  let staffGymId: string;
  let memberWithProfileGymId: string;

  beforeAll(async () => {
    memberOnlyGymId = await createTestGym('Member Only Gym');
    staffGymId = await createTestGym('Staff Gym');
    memberWithProfileGymId = await createTestGym('Member With Staff Profile Gym');
    await createTestMembership(memberOnlyGymId, 'member');
    await createTestMembership(staffGymId, 'front_desk');
    await createTestMembership(memberWithProfileGymId, 'member');

    // A Members App login that also has a live Staff record with a profile.
    const { rows } = await db.query<{ id: number }>(
      'SELECT id FROM gym_memberships WHERE gym_id = ? AND user_id = ?', [memberWithProfileGymId, TEST_USER_ID]);
    const { insertId } = await db.query(
      `INSERT INTO staff (gym_id, gym_membership_id, first_name, last_name, email, profile, employment_status, current_status, hire_date)
       VALUES (?, ?, 'Sam', 'Both', ?, 'Front Desk', 'active', 'available', '2026-01-01')`,
      [memberWithProfileGymId, rows[0].id, `both-${Date.now()}@gym.test`]);
    await db.query(`INSERT INTO staff_profiles (gym_id, staff_id, profile) VALUES (?, ?, 'Front Desk')`,
      [memberWithProfileGymId, Number(insertId)]);
  });

  const listedIds = async (): Promise<string[]> => {
    const res = await request.get('/gyms').set('Authorization', TEST_AUTH_HEADER);
    expect(res.status).toBe(200);
    return res.body.map((g: any) => g.id);
  };

  it('does not list a gym where the user is only a member', async () => {
    expect(await listedIds()).not.toContain(memberOnlyGymId);
  });

  it('lists a gym where the user holds a staff role', async () => {
    expect(await listedIds()).toContain(staffGymId);
  });

  it('lists a gym where a member login also holds a staff profile', async () => {
    const res = await request.get('/gyms').set('Authorization', TEST_AUTH_HEADER);
    const gym = res.body.find((g: any) => g.id === memberWithProfileGymId);
    expect(gym).toBeTruthy();
    expect(gym.roles).toContain('front_desk');
  });

  it('a member-only gym still answers the Members App list', async () => {
    const res = await request.get('/me/gyms').set('Authorization', TEST_AUTH_HEADER);
    expect(res.status).toBe(200);
  });
});
