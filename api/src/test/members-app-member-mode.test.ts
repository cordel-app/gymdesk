// #4291: a superadmin's Member mode in the Members App — acting as their own
// linked member of the gym, never as another member and never with superadmin
// or staff capabilities.

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, TEST_USER_ID, cleanupTestGyms, createTestGym, request } from './helpers';

const mockGetUser = vi.hoisted(() => vi.fn());

vi.mock('@clerk/backend', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@clerk/backend')>();
  return {
    ...actual,
    verifyToken: vi.fn().mockResolvedValue({ sub: 'test-user-id' }),
    createClerkClient: vi.fn(() => ({
      users: {
        getUser: mockGetUser,
        getUserList: vi.fn().mockResolvedValue({ data: [], totalCount: 0 }),
      },
      invitations: {
        createInvitation: vi.fn().mockResolvedValue({ id: 'inv-test-id' }),
        revokeInvitation: vi.fn().mockResolvedValue({}),
      },
      emailAddresses: {
        getEmailAddress: vi.fn().mockResolvedValue({ emailAddress: 'test@example.com' }),
      },
    })),
  };
});

async function insertMember(gymId: string, name: string, clerkUserId: string | null): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO members (gym_id, name, email, clerk_user_id) VALUES (?, ?, ?, ?)`,
    [gymId, name, `mm-${name.replace(/\W/g, '')}-${Date.now()}-${Math.random()}@test.com`, clerkUserId],
  );
  return insertId;
}

function asSuperadmin() {
  mockGetUser.mockResolvedValue({
    publicMetadata: { platform_role: 'superadmin' },
    fullName: 'Super Admin',
    firstName: 'Super',
    lastName: 'Admin',
  });
}

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

beforeEach(() => {
  mockGetUser.mockReset();
  asSuperadmin();
});

describe('Member mode (#4291)', () => {
  let linkedGym: string;
  let unlinkedGym: string;
  let otherClerkGym: string;
  let ownMemberId: number;
  let otherMemberId: number;

  beforeAll(async () => {
    linkedGym = await createTestGym('Member Mode Linked Gym');
    ownMemberId = await insertMember(linkedGym, 'Super Own', TEST_USER_ID);
    otherMemberId = await insertMember(linkedGym, 'Someone Else', 'another-clerk-user');

    unlinkedGym = await createTestGym('Member Mode Unlinked Gym');
    await insertMember(unlinkedGym, 'Unlinked Member', null);

    otherClerkGym = await createTestGym('Member Mode Other Clerk Gym');
    await insertMember(otherClerkGym, 'Other Clerk', 'different-clerk-user');
  });

  it('acts as the superadmin\'s own linked member', async () => {
    const res = await request
      .get('/me/profile')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', linkedGym)
      .set('x-member-mode', 'self');
    expect(res.status).toBe(200);
    expect(res.body.id).toBe(ownMemberId);
  });

  it('without the header a superadmin stays in Support Mode (no member identity)', async () => {
    const res = await request
      .get('/me/profile')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', linkedGym);
    expect(res.status).toBe(403);
    expect(res.body.code).toBeUndefined();
  });

  it('refuses a superadmin with no linked member in the gym', async () => {
    const res = await request
      .get('/me/profile')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', unlinkedGym)
      .set('x-member-mode', 'self');
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('member_mode_unavailable');
  });

  it('a member row linked to a different Clerk user does not grant Member mode', async () => {
    const res = await request
      .get('/me/profile')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', otherClerkGym)
      .set('x-member-mode', 'self');
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('member_mode_unavailable');
  });

  it('the header cannot name another member', async () => {
    const res = await request
      .get('/me/profile')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', linkedGym)
      .set('x-member-mode', `member:${otherMemberId}`);
    // Not a Member mode request at all: the superadmin is left in Support Mode.
    expect(res.status).toBe(403);
    expect(res.body.code).toBeUndefined();
  });

  it('grants no staff or superadmin capability', async () => {
    const res = await request
      .get('/members')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', linkedGym)
      .set('x-member-mode', 'self');
    expect(res.status).toBe(403);
  });

  it('impersonation keeps working and takes precedence over the header', async () => {
    const res = await request
      .get('/me/profile')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', linkedGym)
      .set('x-impersonate-as', `member:${otherMemberId}`)
      .set('x-member-mode', 'self');
    expect(res.status).toBe(200);
    expect(res.body.id).toBe(otherMemberId);
  });

  it('is ignored for a non-superadmin, who is already their own member', async () => {
    mockGetUser.mockResolvedValue({ publicMetadata: {}, fullName: 'Plain', firstName: 'Plain', lastName: 'User' });
    await db.query(
      `INSERT INTO gym_memberships (user_id, gym_id, role) VALUES (?, ?, 'member')`,
      [TEST_USER_ID, linkedGym],
    );
    const res = await request
      .get('/me/profile')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', linkedGym)
      .set('x-member-mode', 'self');
    expect(res.status).toBe(200);
    expect(res.body.id).toBe(ownMemberId);
  });

  it('a deleted member row does not grant Member mode', async () => {
    await db.query('UPDATE members SET deleted_at = UTC_TIMESTAMP() WHERE id = ?', [ownMemberId]);
    const res = await request
      .get('/me/profile')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', linkedGym)
      .set('x-member-mode', 'self');
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('member_mode_unavailable');
  });
});

describe('Member mode eligibility (#4328)', () => {
  let eligibleGym: string;
  let otherGym: string;
  let deletedGym: string;
  let staffGym: string;
  let eligibleId: number;
  let deletedId: number;
  let staffId: number;

  // `members.clerk_user_id` is unique across gyms, so the test account is
  // linked to one member row at a time: each case links the row it is about.
  async function linkOnly(memberId: number) {
    await db.query('UPDATE members SET clerk_user_id = NULL WHERE clerk_user_id = ?', [TEST_USER_ID]);
    await db.query('UPDATE members SET clerk_user_id = ? WHERE id = ?', [TEST_USER_ID, memberId]);
  }

  beforeAll(async () => {
    eligibleGym = await createTestGym('Member Mode Eligible Gym');
    eligibleId = await insertMember(eligibleGym, 'Eligible Own', null);

    // A member of another gym is no evidence for this one.
    otherGym = await createTestGym('Member Mode Not A Member Gym');
    await insertMember(otherGym, 'Someone Here', 'someone-else-clerk');

    deletedGym = await createTestGym('Member Mode Deleted Gym');
    deletedId = await insertMember(deletedGym, 'Deleted Own', null);
    await db.query('UPDATE members SET deleted_at = UTC_TIMESTAMP() WHERE id = ?', [deletedId]);

    staffGym = await createTestGym('Member Mode Plain User Gym');
    staffId = await insertMember(staffGym, 'Plain Own', null);
    await db.query(
      `INSERT INTO gym_memberships (user_id, gym_id, role) VALUES (?, ?, 'member')`,
      [TEST_USER_ID, staffGym],
    );
  });

  beforeEach(async () => {
    await linkOnly(eligibleId);
  });

  const eligibility = (gymId: string) => request
    .get('/me/member-mode/eligibility')
    .set('Authorization', TEST_AUTH_HEADER)
    .set('x-gym-id', gymId);

  it('is eligible where the account is linked to a live member of that gym', async () => {
    const res = await eligibility(eligibleGym);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ eligible: true });
  });

  it('is not eligible in a gym where the account is no member, whatever other gyms say', async () => {
    const res = await eligibility(otherGym);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ eligible: false });
  });

  it('a deleted member row does not qualify', async () => {
    await linkOnly(deletedId);
    const res = await eligibility(deletedGym);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ eligible: false });
  });

  it('Member mode itself is refused in a gym the account is no member of', async () => {
    const res = await request
      .get('/me/profile')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', otherGym)
      .set('x-member-mode', 'self');
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('member_mode_unavailable');
  });

  it('answers only a superadmin in Support Mode', async () => {
    await linkOnly(staffId);
    mockGetUser.mockResolvedValue({ publicMetadata: {}, fullName: 'Plain', firstName: 'Plain', lastName: 'User' });
    const res = await eligibility(staffGym);
    expect(res.status).toBe(403);
  });

  it('requires authentication', async () => {
    const res = await request.get('/me/member-mode/eligibility').set('x-gym-id', eligibleGym);
    expect(res.status).toBe(401);
  });
});
