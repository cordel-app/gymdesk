// Demo follow-up to #594 (which it reverses): one person may be both a Member and
// a Staff member of the same gym, on the same email and Clerk account. Their one
// gym_memberships row carries the staff role, being a Member is
// members.clerk_user_id, and on the Members App's routes (/me/*) the account acts
// as the Member (domain/membersAppRole.ts).

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../infra/db';
import {
  TEST_AUTH_HEADER,
  TEST_USER_ID,
  cleanupTestGyms,
  createTestGym,
  createTestMembership,
  request,
} from './helpers';
import { membersAppActsAsMember } from '../domain/membersAppRole';

const clerk = vi.hoisted(() => ({
  getUserList: vi.fn().mockResolvedValue({ data: [], totalCount: 0 }),
  getUser: vi.fn(),
  createInvitation: vi.fn().mockResolvedValue({ id: 'inv-test-id' }),
  deleteUser: vi.fn().mockResolvedValue({}),
  getInvitationList: vi.fn().mockResolvedValue({ data: [] }),
}));

const REGULAR_USER = { publicMetadata: {}, fullName: 'Test User', firstName: 'Test', lastName: 'User', emailAddresses: [] as any[], primaryEmailAddressId: null };

vi.mock('@clerk/backend', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@clerk/backend')>();
  return {
    ...actual,
    verifyToken: vi.fn().mockResolvedValue({ sub: 'test-user-id' }),
    createClerkClient: vi.fn(() => ({
      users: {
        getUser: clerk.getUser,
        getUserList: clerk.getUserList,
        deleteUser: clerk.deleteUser,
        updateUserMetadata: vi.fn().mockResolvedValue({}),
      },
      invitations: {
        createInvitation: clerk.createInvitation,
        getInvitationList: clerk.getInvitationList,
        revokeInvitation: vi.fn().mockResolvedValue({}),
      },
    })),
  };
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

let seq = 0;
const uniqueEmail = (tag: string) => `${tag}-${Date.now()}-${++seq}@member-staff.test`;

const STAFF_BASE = { first_name: 'Same', last_name: 'Person', profile: 'Front Desk', hire_date: '2026-01-15' };

async function insertMember(gymId: string, email: string, clerkUserId: string | null = null): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO members (gym_id, name, email, clerk_user_id) VALUES (?, 'Same Person', ?, ?)`,
    [gymId, email, clerkUserId],
  );
  return insertId as number;
}

async function insertStaff(gymId: string, email: string, membershipId: number | null = null): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO staff (gym_id, gym_membership_id, first_name, last_name, email, profile, hire_date, created_at, modified_at)
     VALUES (?, ?, 'Same', 'Person', ?, 'Front Desk', '2026-01-01', UTC_TIMESTAMP(), UTC_TIMESTAMP())`,
    [gymId, membershipId, email],
  );
  return insertId as number;
}

async function insertMembership(gymId: string, userId: string, role: string, email: string | null = null, status = 'active'): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO gym_memberships (user_id, gym_id, role, status, email) VALUES (?, ?, ?, ?, ?)`,
    [userId, gymId, role, status, email],
  );
  return insertId as number;
}

const roleOf = async (userId: string, gymId: string) =>
  (await db.query<{ role: string }>('SELECT role FROM gym_memberships WHERE user_id = ? AND gym_id = ?', [userId, gymId])).rows[0]?.role ?? null;

const auth = (r: any, gymId: string) => r.set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);
const clerkAccount = (id: string, email: string) =>
  ({ data: [{ id, emailAddresses: [{ id: 'e1', emailAddress: email, verification: { status: 'verified' } }], primaryEmailAddressId: 'e1' }], totalCount: 1 });

beforeEach(() => {
  clerk.getUserList.mockReset().mockResolvedValue({ data: [], totalCount: 0 });
  clerk.getUser.mockReset().mockResolvedValue(REGULAR_USER);
  clerk.createInvitation.mockReset().mockResolvedValue({ id: 'inv-test-id' });
  clerk.deleteUser.mockClear();
  clerk.getInvitationList.mockReset().mockResolvedValue({ data: [] });
});

// members.clerk_user_id is unique platform-wide: a test that links the caller removes it.
afterEach(async () => {
  await db.query('DELETE FROM members WHERE clerk_user_id = ?', [TEST_USER_ID]);
});

describe('membersAppActsAsMember()', () => {
  it('acts as the Member only on the Members App, for a staff role linked to a live Member', () => {
    expect(membersAppActsAsMember({ channel: 'members_app', storedRole: 'admin', linkedToLiveMember: true })).toBe(true);
    expect(membersAppActsAsMember({ channel: 'admin_app', storedRole: 'admin', linkedToLiveMember: true })).toBe(false);
    expect(membersAppActsAsMember({ channel: 'members_app', storedRole: 'admin', linkedToLiveMember: false })).toBe(false);
    expect(membersAppActsAsMember({ channel: 'members_app', storedRole: 'member', linkedToLiveMember: true })).toBe(false);
  });
});

describe('a Member who is also given staff access', () => {
  let gymId: string;
  beforeAll(async () => {
    gymId = await createTestGym('Member then Staff');
    await createTestMembership(gymId, 'admin');
    await db.query(`INSERT INTO centers (gym_id, name) VALUES (?, 'Main Center')`, [gymId]);
  });

  it('POST /staff accepts a member\'s email', async () => {
    const email = uniqueEmail('member');
    await insertMember(gymId, email);

    const res = await auth(request.post('/staff'), gymId).send({ ...STAFF_BASE, email });

    expect(res.status).toBe(201);
    const { rows } = await db.query('SELECT id FROM staff WHERE gym_id = ? AND email = ?', [gymId, email]);
    expect(rows).toHaveLength(1);
  });

  it('PUT /staff/:id accepts changing the email to a member\'s', async () => {
    const staffId = await insertStaff(gymId, uniqueEmail('orig'));
    const memberEmail = uniqueEmail('member');
    await insertMember(gymId, memberEmail);

    const res = await auth(request.put(`/staff/${staffId}`), gymId).send({ ...STAFF_BASE, email: memberEmail });

    expect(res.status).toBe(200);
    const { rows } = await db.query<{ email: string }>('SELECT email FROM staff WHERE id = ?', [staffId]);
    expect(rows[0].email).toBe(memberEmail);
  });

  it('App Access turns the linked Member\'s login into staff and keeps the Member linked', async () => {
    const email = uniqueEmail('linked');
    const clerkId = `clerk-${email}`;
    const memberId = await insertMember(gymId, email, clerkId);
    const gmId = await insertMembership(gymId, clerkId, 'member');
    const staffId = await insertStaff(gymId, email);
    clerk.getUserList.mockResolvedValue(clerkAccount(clerkId, email));

    const res = await auth(request.post(`/staff/${staffId}/access`), gymId).send({ email });

    expect(res.status).toBe(201);
    expect(res.body.status).toBe('granted');
    expect(clerk.createInvitation).not.toHaveBeenCalled();
    expect(await roleOf(clerkId, gymId)).toBe('front_desk');
    const { rows } = await db.query<{ gym_membership_id: number }>('SELECT gym_membership_id FROM staff WHERE id = ?', [staffId]);
    expect(rows[0].gym_membership_id).toBe(gmId);
    const { rows: m } = await db.query<{ clerk_user_id: string }>('SELECT clerk_user_id FROM members WHERE id = ?', [memberId]);
    expect(m[0].clerk_user_id).toBe(clerkId);
  });

  it('removing the staff access gives the account back its Member role and never deletes it in Clerk', async () => {
    const email = uniqueEmail('revoke');
    const clerkId = `clerk-${email}`;
    await insertMember(gymId, email, clerkId);
    const gmId = await insertMembership(gymId, clerkId, 'front_desk');
    const staffId = await insertStaff(gymId, email, gmId);

    const res = await auth(request.delete(`/staff/${staffId}/access`), gymId);

    expect(res.status).toBeLessThan(300);
    expect(await roleOf(clerkId, gymId)).toBe('member');
    expect(clerk.deleteUser).not.toHaveBeenCalled();
  });

  it('accepting a staff invitation on an account that is already a Member keeps one row, with the staff role', async () => {
    const gym = await createTestGym('Invite on Member');
    const email = uniqueEmail('invite');
    await insertMember(gym, email, TEST_USER_ID);
    const ownRow = await insertMembership(gym, TEST_USER_ID, 'member');
    const placeholder = await insertMembership(gym, `invited_${Date.now()}`, 'front_desk', email, 'invited');
    const staffId = await insertStaff(gym, email, placeholder);
    clerk.getUser.mockResolvedValue({
      ...REGULAR_USER,
      publicMetadata: { gym_invite: { gym_id: gym, role: 'front_desk' } },
      emailAddresses: [{ id: 'e1', emailAddress: email, verification: { status: 'verified' } }],
    });

    const res = await request.post('/staff/link').set('Authorization', TEST_AUTH_HEADER);

    expect(res.status).toBe(200);
    expect(await roleOf(TEST_USER_ID, gym)).toBe('front_desk');
    const { rows } = await db.query<{ gym_membership_id: number }>('SELECT gym_membership_id FROM staff WHERE id = ?', [staffId]);
    expect(rows[0].gym_membership_id).toBe(ownRow);
    const { rows: gone } = await db.query('SELECT id FROM gym_memberships WHERE id = ?', [placeholder]);
    expect(gone).toHaveLength(0);
  });
});

describe('a Staff member who is also registered as a Member', () => {
  let gymId: string;
  beforeAll(async () => {
    gymId = await createTestGym('Staff then Member');
    await createTestMembership(gymId, 'admin');
    await db.query(`INSERT INTO centers (gym_id, name) VALUES (?, 'Main Center')`, [gymId]);
  });

  it('POST /members accepts an email that is a staff login, or has a pending staff invitation', async () => {
    const linked = uniqueEmail('staff');
    const gmId = await insertMembership(gymId, `clerk-${linked}`, 'front_desk');
    await insertStaff(gymId, linked, gmId);
    const pending = uniqueEmail('pending');
    await insertMembership(gymId, `invited_${Date.now()}`, 'front_desk', pending, 'invited');

    expect((await auth(request.post('/members'), gymId).send({ name: 'Same Person', email: linked })).status).toBe(201);
    expect((await auth(request.post('/members'), gymId).send({ name: 'Same Person', email: pending })).status).toBe(201);
  });

  it('POST /members/:id/invite invites a member whose email is a staff login', async () => {
    const email = uniqueEmail('invite');
    const memberId = await insertMember(gymId, email);
    const gmId = await insertMembership(gymId, `clerk-${email}`, 'front_desk');
    await insertStaff(gymId, email, gmId);

    const res = await auth(request.post(`/members/${memberId}/invite`), gymId);

    expect(res.status).toBe(200);
    expect(clerk.createInvitation).toHaveBeenCalledTimes(1);
  });

  it('POST /me/link links the Member to a staff account and keeps its staff role', async () => {
    const gym = await createTestGym('Link as Staff');
    const email = uniqueEmail('owner');
    await createTestMembership(gym, 'front_desk');
    const memberId = await insertMember(gym, email);
    clerk.getUser.mockResolvedValue({ ...REGULAR_USER, emailAddresses: [{ id: 'e1', emailAddress: email, verification: { status: 'verified' } }] });

    const res = await request.post('/me/link').set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym);

    expect(res.status).toBe(200);
    const { rows } = await db.query<{ clerk_user_id: string | null }>('SELECT clerk_user_id FROM members WHERE id = ?', [memberId]);
    expect(rows[0].clerk_user_id).toBe(TEST_USER_ID);
    expect(await roleOf(TEST_USER_ID, gym)).toBe('front_desk');
  });

  it('the same account uses the Members App as the Member and the Admin App as staff', async () => {
    const gym = await createTestGym('Both Apps');
    await createTestMembership(gym, 'admin');
    const memberId = await insertMember(gym, uniqueEmail('both'), TEST_USER_ID);

    const profile = await auth(request.get('/me/profile'), gym);
    expect(profile.status).toBe(200);
    expect(profile.body.id).toBe(memberId);

    expect((await auth(request.get('/members'), gym)).status).toBe(200);
    expect(await roleOf(TEST_USER_ID, gym)).toBe('admin');
  });

  it('a staff account that is not a Member, or whose Member was deleted, is still refused by the Members App', async () => {
    const gym = await createTestGym('Staff Only');
    await createTestMembership(gym, 'admin');
    expect((await auth(request.get('/me/profile'), gym)).status).toBe(403);

    await insertMember(gym, uniqueEmail('deleted'), TEST_USER_ID);
    await db.query('UPDATE members SET deleted_at = UTC_TIMESTAMP() WHERE clerk_user_id = ?', [TEST_USER_ID]);
    expect((await auth(request.get('/me/profile'), gym)).status).toBe(403);
    expect((await auth(request.get('/members'), gym)).status).toBe(200);
  });
});
