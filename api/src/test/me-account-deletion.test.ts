// #4342: DELETE /me/account — a Member deletes their own Members App account
// (App Store guideline 5.1.1(v)): the Clerk login goes, the member rows are
// soft-deleted and unlinked, the login's member-role rows are removed.

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';

// A login of its own: the shared test user carries staff rows other files left behind.
const ACCOUNT_USER = vi.hoisted(() => `acct-del-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`);

const clerk = vi.hoisted(() => ({
  user: { publicMetadata: {}, fullName: 'Test User', firstName: 'Test', lastName: 'User' } as any,
  getUser: vi.fn(),
  deleteUser: vi.fn(),
}));

vi.mock('@clerk/backend', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@clerk/backend')>();
  return {
    ...actual,
    verifyToken: vi.fn().mockResolvedValue({ sub: ACCOUNT_USER }),
    createClerkClient: vi.fn(() => ({
      users: {
        getUser: clerk.getUser,
        getUserList: vi.fn().mockResolvedValue({ data: [], totalCount: 0 }),
        deleteUser: clerk.deleteUser,
      },
      invitations: { revokeInvitation: vi.fn() },
    })),
  };
});

let gymId: string;
let otherGymId: string;
let memberId: number;
let otherMemberId: number;

const del = (gid = gymId) =>
  request.delete('/me/account').set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gid).send();

async function memberRow(id: number) {
  const { rows } = await db.query<any>('SELECT clerk_user_id, deleted_at, deleted_by FROM members WHERE id = ?', [id]);
  return rows[0];
}
async function loginRows() {
  const { rows } = await db.query<any>('SELECT gym_id, role FROM gym_memberships WHERE user_id = ?', [ACCOUNT_USER]);
  return rows;
}

beforeAll(async () => {
  gymId = await createTestGym('Me Account Deletion Gym');
  otherGymId = await createTestGym('Me Account Deletion Other Gym');
});

beforeEach(async () => {
  clerk.user = { publicMetadata: {}, fullName: 'Test User', firstName: 'Test', lastName: 'User' };
  clerk.getUser.mockReset().mockImplementation(async () => clerk.user);
  clerk.deleteUser.mockReset().mockResolvedValue({});
  await db.query('DELETE FROM gym_memberships WHERE user_id = ? AND gym_id IN (?, ?)', [ACCOUNT_USER, gymId, otherGymId]);
  await createTestMembership(gymId, 'member', ACCOUNT_USER);
  // `clerk_user_id` is unique across the table: the test user's one row is re-pointed here.
  await db.query('UPDATE members SET clerk_user_id = NULL WHERE clerk_user_id = ?', [ACCOUNT_USER]);
  const r = await db.query('INSERT INTO members (gym_id, name, email, clerk_user_id) VALUES (?, ?, ?, ?)',
    [gymId, 'Account Owner', `acct-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@test.local`, ACCOUNT_USER]);
  memberId = r.insertId as number;
  const o = await db.query('INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)',
    [gymId, 'Somebody Else', `acct-other-${Date.now()}@test.local`]);
  otherMemberId = o.insertId as number;
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

describe('DELETE /me/account (#4342)', () => {
  it('401 without a session', async () => {
    const res = await request.delete('/me/account').set('x-gym-id', gymId).send();
    expect(res.status).toBe(401);
  });

  it('deletes the Clerk login, soft-deletes and unlinks the member, removes the member login row', async () => {
    const res = await del();
    expect(res.status).toBe(204);
    expect(clerk.deleteUser).toHaveBeenCalledWith(ACCOUNT_USER);
    const row = await memberRow(memberId);
    expect(row.clerk_user_id).toBeNull();
    expect(row.deleted_at).not.toBeNull();
    expect(await loginRows()).toHaveLength(0);
    const { rows: audit } = await db.query<any>(
      "SELECT action FROM audit_logs WHERE gym_id = ? AND entity_type = 'member' AND entity_id = ? AND action = 'delete_own_account'",
      [gymId, String(memberId)]);
    expect(audit).toHaveLength(1);
  });

  it('never touches another member of the gym', async () => {
    await del();
    expect((await memberRow(otherMemberId)).deleted_at).toBeNull();
  });

  it('removes the login\'s member rows in other gyms too', async () => {
    await createTestMembership(otherGymId, 'member', ACCOUNT_USER);
    await del();
    expect(await loginRows()).toHaveLength(0);
  });

  it('409 staff_login for a login that is also staff elsewhere: nothing changes', async () => {
    await createTestMembership(otherGymId, 'front_desk', ACCOUNT_USER);
    const res = await del();
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('staff_login');
    expect(clerk.deleteUser).not.toHaveBeenCalled();
    expect((await memberRow(memberId)).deleted_at).toBeNull();
  });

  it('refuses a superadmin login', async () => {
    clerk.user = { ...clerk.user, publicMetadata: { platform_role: 'superadmin' } };
    const res = await del();
    expect([403, 409]).toContain(res.status);
    expect(clerk.deleteUser).not.toHaveBeenCalled();
    expect((await memberRow(memberId)).deleted_at).toBeNull();
  });

  it('502 when Clerk refuses: the member is not deleted', async () => {
    clerk.deleteUser.mockRejectedValueOnce(new Error('clerk down'));
    const res = await del();
    expect(res.status).toBe(502);
    const row = await memberRow(memberId);
    expect(row.deleted_at).toBeNull();
    expect(row.clerk_user_id).toBe(ACCOUNT_USER);
  });

  it('a staff role cannot reach it outside the Members App role', async () => {
    await db.query('DELETE FROM gym_memberships WHERE user_id = ? AND gym_id = ?', [ACCOUNT_USER, gymId]);
    await db.query('UPDATE members SET clerk_user_id = NULL WHERE id = ?', [memberId]);
    await createTestMembership(gymId, 'admin', ACCOUNT_USER);
    const res = await del();
    expect(res.status).toBe(403);
    expect(clerk.deleteUser).not.toHaveBeenCalled();
  });
});
