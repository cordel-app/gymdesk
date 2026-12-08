// #3859 — the Clerk account link: POST /members/:id/account-link (staff create it, Gymdesk
// sends nothing) and POST /me/link/account-link (the account holder redeems it).

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../infra/db';
import {
  TEST_AUTH_HEADER,
  TEST_USER_ID,
  cleanupTestGyms,
  createTestGym,
  createTestMembership,
  request,
} from './helpers';
import { createAccountLink } from '../api/member-account-links';
import { hashAccountLinkToken } from '../domain/memberAccountLink';

const clerk = vi.hoisted(() => ({
  getUser: vi.fn(),
  getUserList: vi.fn(),
  getInvitationList: vi.fn(),
  createInvitation: vi.fn(),
}));

vi.mock('@clerk/backend', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@clerk/backend')>();
  return {
    ...actual,
    verifyToken: vi.fn().mockResolvedValue({ sub: 'test-user-id' }),
    createClerkClient: vi.fn(() => ({
      users: {
        getUser: clerk.getUser,
        getUserList: clerk.getUserList,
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

let seq = 0;
const uniqueEmail = (tag: string) => `${tag}-${Date.now()}-${++seq}@account-link.test`;

function existingAccount(email: string) {
  return { data: [{ id: 'user_existing', emailAddresses: [{ emailAddress: email }] }], totalCount: 1 };
}
function signedIn(email: string, verified = true) {
  return {
    id: TEST_USER_ID,
    emailAddresses: [{ id: 'e1', emailAddress: email, verification: { status: verified ? 'verified' : 'unverified' } }],
    publicMetadata: {},
  };
}
async function insertMember(gymId: string, email: string, extra: { clerk_user_id?: string } = {}): Promise<number> {
  const { insertId } = await db.query(
    'INSERT INTO members (name, email, gym_id, clerk_user_id) VALUES (?, ?, ?, ?)',
    ['Ana Link', email, gymId, extra.clerk_user_id ?? null],
  );
  return insertId as number;
}
const tokenOf = (url: string) => new URL(url).searchParams.get('account_link')!;
const create = (gymId: string, memberId: number) =>
  request.post(`/members/${memberId}/account-link`).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);
const redeem = (gymId: string, token: unknown) =>
  request.post('/me/link/account-link').set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId).send({ account_link: token });

let staffGym: string;
let otherGym: string;
beforeAll(async () => {
  process.env.CORDEL_FITNESS_MEMBERS_URL = 'https://members.example.test';
  await db.query('UPDATE members SET clerk_user_id = NULL WHERE clerk_user_id = ?', [TEST_USER_ID]);
  staffGym = await createTestGym('Account Link Staff Gym');
  otherGym = await createTestGym('Account Link Other Gym');
  await createTestMembership(staffGym, 'admin');
});
beforeEach(async () => {
  clerk.getUser.mockReset().mockResolvedValue({ id: TEST_USER_ID, publicMetadata: {}, emailAddresses: [] });
  clerk.getUserList.mockReset().mockResolvedValue({ data: [], totalCount: 0 });
  clerk.getInvitationList.mockReset().mockResolvedValue({ data: [], totalCount: 0 });
  clerk.createInvitation.mockReset();
  // Each redemption below links the test account; free it for the next case.
  await db.query('UPDATE members SET clerk_user_id = NULL WHERE clerk_user_id = ?', [TEST_USER_ID]);
});
afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

describe('POST /members/:id/account-link', () => {
  it('requires auth and keeps tenants apart', async () => {
    const memberId = await insertMember(otherGym, uniqueEmail('iso'));
    expect((await request.post(`/members/${memberId}/account-link`).set('x-gym-id', staffGym)).status).toBe(401);
    expect((await create(staffGym, memberId)).status).toBe(404);
  });

  it('creates a single-use link for an existing Clerk account, stores only its hash and records the date', async () => {
    const email = uniqueEmail('create');
    const memberId = await insertMember(staffGym, email);
    clerk.getUserList.mockResolvedValue(existingAccount(email));

    const res = await create(staffGym, memberId);
    expect(res.status).toBe(201);
    expect(res.body.email).toBe(email);
    expect(res.body.url).toMatch(new RegExp(`^https://members\\.example\\.test/en/link\\?gym_id=${staffGym}&account_link=`));
    const token = tokenOf(res.body.url);
    const { rows } = await db.query<any>('SELECT * FROM member_account_links WHERE member_id = ?', [memberId]);
    expect(rows).toHaveLength(1);
    expect(rows[0].token_hash).toBe(hashAccountLinkToken(token));
    expect(JSON.stringify(rows[0])).not.toContain(token);
    expect(clerk.createInvitation).not.toHaveBeenCalled();

    // The audit names the email, never the secret URL (recordAudit is fire-and-forget).
    await vi.waitFor(async () => {
      const { rows: a } = await db.query<any>(
        `SELECT new_values FROM audit_logs WHERE entity_type = 'member' AND entity_id = ? AND action = 'create_account_link'`,
        [String(memberId)],
      );
      expect(a).toHaveLength(1);
      expect(JSON.stringify(a[0].new_values)).not.toContain(token);
    });

    const status = await request.get(`/members/${memberId}/clerk-status`).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', staffGym);
    expect(status.body.invitation_state).toBe('account_exists');
    expect(status.body.account_link_created_at).toBeTruthy();
    expect(status.body.account_link_used_at).toBeNull();
  });

  it('a second link supersedes the first and moves the created date', async () => {
    const email = uniqueEmail('again');
    const memberId = await insertMember(staffGym, email);
    clerk.getUserList.mockResolvedValue(existingAccount(email));
    const first = await create(staffGym, memberId);
    await db.query('UPDATE member_account_links SET created_at = created_at - INTERVAL 1 HOUR WHERE member_id = ?', [memberId]);
    const second = await create(staffGym, memberId);
    expect(second.status).toBe(201);
    expect(tokenOf(second.body.url)).not.toBe(tokenOf(first.body.url));
    const { rows } = await db.query<any>(
      'SELECT superseded_at FROM member_account_links WHERE member_id = ? ORDER BY id', [memberId]);
    expect(rows[0].superseded_at).not.toBeNull();
    expect(rows[1].superseded_at).toBeNull();
  });

  it('refuses a member with no Clerk account (Invite is the path), a failed lookup, and a linked member', async () => {
    const email = uniqueEmail('none');
    const memberId = await insertMember(staffGym, email);
    const none = await create(staffGym, memberId);
    expect(none.status).toBe(409);
    expect(none.body.code).toBe('no_clerk_account');

    clerk.getUserList.mockRejectedValue(new Error('clerk down'));
    const down = await create(staffGym, memberId);
    expect(down.status).toBe(502);

    const linkedId = await insertMember(staffGym, uniqueEmail('linked'), { clerk_user_id: `user_linked_${Date.now()}` });
    expect((await create(staffGym, linkedId)).body.code).toBe('already_linked');

    const { rows } = await db.query<any>('SELECT COUNT(*) AS n FROM member_account_links WHERE member_id IN (?, ?)', [memberId, linkedId]);
    expect(Number(rows[0].n)).toBe(0);
  });
});

describe('POST /me/link/account-link', () => {
  async function linkFor(gymId: string, email: string) {
    const memberId = await insertMember(gymId, email);
    const created = await createAccountLink(gymId, { id: memberId, email }, 'Staff');
    return { memberId, token: tokenOf(created.url) };
  }

  it('links the member once the signed-in account holds the email verified, then reads as used', async () => {
    const email = uniqueEmail('ok');
    const { memberId, token } = await linkFor(otherGym, email);
    clerk.getUser.mockResolvedValue(signedIn(email.toUpperCase()));

    const res = await redeem(otherGym, token);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ id: memberId, clerk_user_id: TEST_USER_ID, already_linked: false });
    const { rows } = await db.query<any>('SELECT used_at, used_by_clerk_user_id FROM member_account_links WHERE member_id = ?', [memberId]);
    expect(rows[0].used_at).not.toBeNull();
    expect(rows[0].used_by_clerk_user_id).toBe(TEST_USER_ID);
    const { rows: gm } = await db.query<any>('SELECT role FROM gym_memberships WHERE user_id = ? AND gym_id = ?', [TEST_USER_ID, otherGym]);
    expect(gm[0].role).toBe('member');

    // A retry by the same account is a success and links nothing twice.
    const again = await redeem(otherGym, token);
    expect(again.status).toBe(200);
    expect(again.body.already_linked).toBe(true);
    const { rows: count } = await db.query<any>('SELECT COUNT(*) AS n FROM members WHERE gym_id = ? AND email = ?', [otherGym, email]);
    expect(Number(count[0].n)).toBe(1);
    await db.query('DELETE FROM gym_memberships WHERE user_id = ? AND gym_id = ?', [TEST_USER_ID, otherGym]);
  });

  it('does not link on the URL alone: an unverified or different email is refused', async () => {
    const email = uniqueEmail('mismatch');
    const { memberId, token } = await linkFor(otherGym, email);
    clerk.getUser.mockResolvedValue(signedIn(email, false));
    const unverified = await redeem(otherGym, token);
    expect(unverified.status).toBe(403);
    expect(unverified.body.code).toBe('account_link_mismatch');
    clerk.getUser.mockResolvedValue(signedIn(uniqueEmail('someone-else')));
    expect((await redeem(otherGym, token)).body.code).toBe('account_link_mismatch');
    const { rows } = await db.query<any>('SELECT clerk_user_id FROM members WHERE id = ?', [memberId]);
    expect(rows[0].clerk_user_id).toBeNull();
  });

  it('refuses an expired, superseded, unknown or other-gym link', async () => {
    const email = uniqueEmail('stale');
    clerk.getUser.mockResolvedValue(signedIn(email));
    const { memberId, token } = await linkFor(otherGym, email);
    await db.query('UPDATE member_account_links SET expires_at = UTC_TIMESTAMP() - INTERVAL 1 MINUTE WHERE member_id = ?', [memberId]);
    const expired = await redeem(otherGym, token);
    expect(expired.status).toBe(410);
    expect(expired.body.code).toBe('account_link_expired');

    const newer = await createAccountLink(otherGym, { id: memberId, email }, 'Staff');
    // Creating a new link supersedes every open one; superseded is answered first.
    const old = await redeem(otherGym, token);
    expect(old.body.code).toBe('account_link_superseded');
    // A link is its gym's: the same secret in another gym names nothing.
    const thirdGym = await createTestGym('Account Link Third Gym');
    const elsewhere = await redeem(thirdGym, tokenOf(newer.url));
    expect(elsewhere.status).toBe(404);
    expect(elsewhere.body.code).toBe('account_link_invalid');
    expect((await redeem(otherGym, 'x'.repeat(43))).body.code).toBe('account_link_invalid');
    expect((await redeem(otherGym, 'not a token')).status).toBe(404);

    // Superseded (but not expired) is its own answer.
    const email2 = uniqueEmail('superseded');
    const first = await linkFor(otherGym, email2);
    await createAccountLink(otherGym, { id: first.memberId, email: email2 }, 'Staff');
    clerk.getUser.mockResolvedValue(signedIn(email2));
    expect((await redeem(otherGym, first.token)).body.code).toBe('account_link_superseded');
  });

  it('refuses when the member email changed after the link was created', async () => {
    const email = uniqueEmail('before');
    const { memberId, token } = await linkFor(otherGym, email);
    const changed = uniqueEmail('after');
    await db.query('UPDATE members SET email = ? WHERE id = ?', [changed, memberId]);
    clerk.getUser.mockResolvedValue(signedIn(changed));
    const res = await redeem(otherGym, token);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('account_link_email_changed');
  });

  it('refuses a link already used by another account, and links a staff login (it is also a Member)', async () => {
    const email = uniqueEmail('used');
    const { memberId, token } = await linkFor(otherGym, email);
    await db.query('UPDATE members SET clerk_user_id = ? WHERE id = ?', [`user_other_${Date.now()}`, memberId]);
    await db.query('UPDATE member_account_links SET used_at = UTC_TIMESTAMP() WHERE member_id = ?', [memberId]);
    clerk.getUser.mockResolvedValue(signedIn(email));
    expect((await redeem(otherGym, token)).body.code).toBe('account_link_used');

    const staffEmail = uniqueEmail('staff');
    const staffLink = await linkFor(staffGym, staffEmail);
    clerk.getUser.mockResolvedValue(signedIn(staffEmail));
    const staff = await redeem(staffGym, staffLink.token);
    expect(staff.status).toBe(200);
    expect(staff.body.id).toBe(staffLink.memberId);
    const { rows } = await db.query<{ role: string }>('SELECT role FROM gym_memberships WHERE user_id = ? AND gym_id = ?', [TEST_USER_ID, staffGym]);
    expect(rows[0].role).not.toBe('member');
  });

  it('leaves the invitation path untouched when no account_link is sent', async () => {
    const email = uniqueEmail('invite-path');
    const memberId = await insertMember(otherGym, email);
    clerk.getUser.mockResolvedValue(signedIn(email));
    const res = await request.post('/me/link').set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', otherGym);
    expect(res.status).toBe(200);
    expect(res.body.id).toBe(memberId);
    await db.query('DELETE FROM gym_memberships WHERE user_id = ? AND gym_id = ?', [TEST_USER_ID, otherGym]);
  });
});
