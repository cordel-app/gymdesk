// #592: Staff records own their login (gym_memberships) via staff.gym_membership_id.
// Covers the sync-on-update / revoke-on-deactivate-delete flow and the explicit
// POST/DELETE /staff/:id/access endpoints. Since #3858 creating or saving a record
// grants nothing: App Access's confirmed Invite (POST /staff/:id/access) does.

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

// Each test decides whether the staff email resolves to an existing Clerk user
// (direct grant) or to nobody (invitation path). Spies on the invitation / user
// mutations let tests assert which Clerk side effects fired.
const clerk = vi.hoisted(() => ({
  getUserList: vi.fn().mockResolvedValue({ data: [], totalCount: 0 }),
  getUser: vi.fn(),
  deleteUser: vi.fn().mockResolvedValue({}),
  createInvitation: vi.fn().mockResolvedValue({ id: 'inv-test-id' }),
  revokeInvitation: vi.fn().mockResolvedValue({}),
  // #3964: a resend asks Clerk for the email's pending invitations first.
  getInvitationList: vi.fn().mockResolvedValue({ data: [], totalCount: 0 }),
}));

const REGULAR_USER = { publicMetadata: {}, fullName: 'Test User', firstName: 'Test', lastName: 'User', emailAddresses: [], primaryEmailAddressId: null };
const SUPERADMIN = { ...REGULAR_USER, publicMetadata: { platform_role: 'superadmin' } };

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
        revokeInvitation: clerk.revokeInvitation,
        getInvitationList: clerk.getInvitationList,
      },
    })),
  };
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

const BASE = {
  first_name: 'Javier',
  last_name: 'Dominguez',
  profile: 'Front Desk',
  hire_date: '2026-01-15',
};

let seq = 0;
const uniqueEmail = (tag: string) => `${tag}-${Date.now()}-${++seq}@staff-access.test`;

async function postStaff(gymId: string, body: Record<string, unknown>) {
  return request
    .post('/staff')
    .set('Authorization', TEST_AUTH_HEADER)
    .set('x-gym-id', gymId)
    .send({ ...BASE, ...body });
}

async function postAccess(gymId: string, staffId: number, body: Record<string, unknown> = {}) {
  return request
    .post(`/staff/${staffId}/access`)
    .set('Authorization', TEST_AUTH_HEADER)
    .set('x-gym-id', gymId)
    .send(body);
}

/** Create a Staff record and invite it explicitly — the only way it gets a login since #3858. */
async function createWithAccess(gymId: string, body: Record<string, unknown>) {
  const created = await postStaff(gymId, body);
  expect(created.status).toBe(201);
  const access = await postAccess(gymId, created.body.id);
  expect([200, 201]).toContain(access.status);
  const { rows } = await db.query<any>('SELECT * FROM staff WHERE id = ?', [created.body.id]);
  return rows[0];
}

async function membershipFor(staffId: number) {
  const { rows } = await db.query<any>(
    `SELECT gm.* FROM staff s JOIN gym_memberships gm ON gm.id = s.gym_membership_id WHERE s.id = ?`,
    [staffId],
  );
  return rows[0] ?? null;
}

function knownClerkUser(id: string, email: string) {
  clerk.getUserList.mockResolvedValue({
    data: [{ id, emailAddresses: [{ id: 'e1', emailAddress: email }], primaryEmailAddressId: 'e1' }],
    totalCount: 1,
  });
}

describe('staff access (#592)', () => {
  let gymId: string;
  let gymBId: string;

  beforeAll(async () => {
    gymId = await createTestGym('Staff Access Gym A');
    gymBId = await createTestGym('Staff Access Gym B');
    await createTestMembership(gymId, 'admin');
    // Non-admin membership in gym B for the same caller — used for the 403 check.
    await createTestMembership(gymBId, 'front_desk');
  });

  beforeEach(() => {
    clerk.getUserList.mockReset().mockResolvedValue({ data: [], totalCount: 0 });
    clerk.getUser.mockReset().mockResolvedValue(REGULAR_USER);
    clerk.deleteUser.mockClear();
    clerk.createInvitation.mockReset().mockResolvedValue({ id: 'inv-test-id' });
    clerk.revokeInvitation.mockClear();
  });

  describe('auth + tenant isolation', () => {
    it('returns 401 without auth', async () => {
      const res = await request.post('/staff/1/access').set('x-gym-id', gymId);
      expect(res.status).toBe(401);
    });

    it('returns 403 when the caller is not an admin in the gym', async () => {
      const res = await request
        .post('/staff/1/access')
        .set('Authorization', TEST_AUTH_HEADER)
        .set('x-gym-id', gymBId);
      expect(res.status).toBe(403);
    });

    it('returns 404 when granting access to a gym B staff row with gym A credentials', async () => {
      const { insertId } = await db.query(
        `INSERT INTO staff (gym_id, first_name, last_name, email, profile, hire_date, created_at, modified_at)
         VALUES (?, 'Other', 'Gym', ?, 'Front Desk', '2026-01-01', UTC_TIMESTAMP(), UTC_TIMESTAMP())`,
        [gymBId, uniqueEmail('other-gym')],
      );
      const res = await request
        .post(`/staff/${insertId}/access`)
        .set('Authorization', TEST_AUTH_HEADER)
        .set('x-gym-id', gymId);
      expect(res.status).toBe(404);
    });
  });

  describe('POST /staff — creating the HR record sends nothing (#3858)', () => {
    it('does not link an existing Clerk user on create', async () => {
      const email = uniqueEmail('existing-create');
      knownClerkUser(`clerk-${email}`, email);

      const res = await postStaff(gymId, { email, profile: 'Nutritionist' });

      expect(res.status).toBe(201);
      expect(res.body.access).toEqual({ status: 'not_enrolled' });
      expect(res.body.gym_membership_id).toBeNull();
      expect(await membershipFor(res.body.id)).toBeNull();
    });

    it('does not send a Clerk invitation for an email Clerk does not know', async () => {
      const res = await postStaff(gymId, { email: uniqueEmail('new-create'), profile: 'Personal Trainer' });

      expect(res.status).toBe(201);
      expect(res.body.access).toEqual({ status: 'not_enrolled' });
      expect(res.body.gym_membership_id).toBeNull();
      expect(clerk.createInvitation).not.toHaveBeenCalled();
    });

    it('rejects a profile outside the fixed profile → role map', async () => {
      const res = await postStaff(gymId, { email: uniqueEmail('bad-profile'), profile: 'Trainer' });
      expect(res.status).toBe(400);
      expect(res.body.error).toMatch(/profiles must be a non-empty list of/);
    });

    it('does not grant access to an employee created as inactive', async () => {
      const res = await postStaff(gymId, { email: uniqueEmail('inactive'), employment_status: 'inactive' });
      expect(res.status).toBe(201);
      expect(res.body.access).toEqual({ status: 'not_enrolled' });
      expect(res.body.gym_membership_id).toBeNull();
      expect(clerk.createInvitation).not.toHaveBeenCalled();
    });
  });

  describe('POST /staff/:id/access — the explicit Invite / Resend Invite (#3858)', () => {
    it('links an existing Clerk user with the role mapped from the profile and the full name, sending no invitation', async () => {
      const email = uniqueEmail('existing');
      const clerkId = `clerk-${email}`;
      knownClerkUser(clerkId, email);
      const created = await postStaff(gymId, { email, profile: 'Nutritionist' });

      const res = await postAccess(gymId, created.body.id, { email });

      expect(res.status).toBe(201);
      expect(res.body).toEqual({ status: 'granted' });
      const gm = await membershipFor(created.body.id);
      expect(gm.user_id).toBe(clerkId);
      expect(gm.role).toBe('nutritionist');
      expect(gm.status).toBe('active');
      expect(gm.name).toBe('Javier Dominguez');
      expect(clerk.createInvitation).not.toHaveBeenCalled();
    });

    it('invites the confirmed email with the gym and role metadata and links the placeholder row', async () => {
      const email = uniqueEmail('Brand.New');
      const created = await postStaff(gymId, { email, profile: 'Personal Trainer' });

      const res = await postAccess(gymId, created.body.id, { email });

      expect(res.status).toBe(201);
      expect(res.body).toEqual({ status: 'invited' });
      const gm = await membershipFor(created.body.id);
      expect(gm.status).toBe('invited');
      expect(gm.user_id).toMatch(/^invited_/);
      expect(gm.role).toBe('trainer_performance');
      expect(gm.email).toBe(email.toLowerCase());
      expect(gm.name).toBe('Javier Dominguez');
      expect(gm.invitation_id).toBe('inv-test-id');
      expect(clerk.createInvitation).toHaveBeenCalledTimes(1);
      expect(clerk.createInvitation).toHaveBeenCalledWith(expect.objectContaining({
        emailAddress: email.toLowerCase(),
        publicMetadata: { gym_invite: { gym_id: gymId, role: 'trainer_performance' } },
      }));
    });

    it('refuses a confirmation for an address that is no longer the record\'s email, and sends nothing', async () => {
      const email = uniqueEmail('confirmed');
      const created = await postStaff(gymId, { email });

      const res = await postAccess(gymId, created.body.id, { email: uniqueEmail('stale') });

      expect(res.status).toBe(409);
      expect(res.body.code).toBe('email_changed');
      expect(res.body.email).toBe(email.toLowerCase());
      expect(clerk.createInvitation).not.toHaveBeenCalled();
      expect(await membershipFor(created.body.id)).toBeNull();
    });

    it('surfaces a Clerk failure, keeps the HR record, and can be retried', async () => {
      const email = uniqueEmail('clerk-down');
      const created = await postStaff(gymId, { email });
      clerk.createInvitation.mockRejectedValueOnce(Object.assign(new Error('boom'), { status: 500 }));

      const failed = await postAccess(gymId, created.body.id, { email });
      expect(failed.status).toBe(502);
      expect(await membershipFor(created.body.id)).toBeNull();
      const { rows } = await db.query('SELECT id FROM staff WHERE id = ?', [created.body.id]);
      expect(rows).toHaveLength(1);

      const retried = await postAccess(gymId, created.body.id, { email });
      expect(retried.status).toBe(201);
      expect(retried.body.status).toBe('invited');
    });

    it('Resend Invite re-sends a pending invitation to the same address and overwrites the stored invitation_id', async () => {
      const email = uniqueEmail('resend');
      const created = await createWithAccess(gymId, { email });
      const gmId = created.gym_membership_id;
      clerk.createInvitation.mockClear().mockResolvedValue({ id: 'inv-second-id' });

      const res = await postAccess(gymId, created.id, { email });

      expect(res.status).toBe(200);
      expect(res.body.status).toBe('reinvited');
      expect(clerk.createInvitation).toHaveBeenCalledWith(expect.objectContaining({ emailAddress: email.toLowerCase() }));
      const gm = await membershipFor(created.id);
      expect(gm.id).toBe(gmId);
      expect(gm.invitation_id).toBe('inv-second-id');
      const { rows } = await db.query('SELECT id FROM gym_memberships WHERE gym_id = ? AND LOWER(email) = ?', [gymId, email.toLowerCase()]);
      expect(rows).toHaveLength(1);
    });

    it('Resend Invite follows the current email: the old invitation is revoked and the new address invited', async () => {
      const oldEmail = uniqueEmail('old-address');
      const created = await createWithAccess(gymId, { email: oldEmail });
      const newEmail = uniqueEmail('new-address');
      // The record's email changed without passing through PUT (e.g. a record
      // edited before #3858): the pending invitation still names the old address.
      await db.query('UPDATE staff SET email = ? WHERE id = ?', [newEmail, created.id]);
      clerk.createInvitation.mockClear().mockResolvedValue({ id: 'inv-new-address' });

      const res = await postAccess(gymId, created.id, { email: newEmail });

      expect(res.status).toBe(201);
      expect(res.body.status).toBe('invited');
      expect(clerk.revokeInvitation).toHaveBeenCalledWith('inv-test-id');
      expect(clerk.createInvitation).toHaveBeenCalledTimes(1);
      expect(clerk.createInvitation).toHaveBeenCalledWith(expect.objectContaining({ emailAddress: newEmail.toLowerCase() }));
      const gm = await membershipFor(created.id);
      expect(gm.email).toBe(newEmail.toLowerCase());
      expect(gm.invitation_id).toBe('inv-new-address');
      const { rows } = await db.query('SELECT id FROM gym_memberships WHERE gym_id = ? AND LOWER(email) = ?', [gymId, oldEmail.toLowerCase()]);
      expect(rows).toHaveLength(0);
    });

    it('is a no-op for an already active login', async () => {
      const email = uniqueEmail('active');
      knownClerkUser(`clerk-${email}`, email);
      const created = await createWithAccess(gymId, { email });

      const res = await postAccess(gymId, created.id, { email });

      expect(res.status).toBe(200);
      expect(res.body.status).toBe('already_granted');
    });
  });

  describe('PUT /staff/:id — login follows the HR record', () => {
    it('syncs role and name onto the linked membership', async () => {
      const email = uniqueEmail('sync');
      knownClerkUser(`clerk-${email}`, email);
      const created = await createWithAccess(gymId, { email, profile: 'Front Desk' });

      const res = await request
        .put(`/staff/${created.id}`)
        .set('Authorization', TEST_AUTH_HEADER)
        .set('x-gym-id', gymId)
        .send({ ...BASE, email, first_name: 'Xavi', profile: 'Accountant' });

      expect(res.status).toBe(200);
      const gm = await membershipFor(created.id);
      expect(gm.role).toBe('accountant');
      expect(gm.name).toBe('Xavi Dominguez');
    });

    it('refuses to demote the gym\'s last admin', async () => {
      // Caller acts as a superadmin (no membership row) so the Gym Manager below is the only admin.
      clerk.getUser.mockResolvedValue(SUPERADMIN);
      const gymCId = await createTestGym('Staff Access Gym C');
      const email = uniqueEmail('manager');
      knownClerkUser(`clerk-${email}`, email);
      const created = await createWithAccess(gymCId, { email, profile: 'Gym Manager' });
      expect((await membershipFor(created.id)).role).toBe('admin');

      const res = await request
        .put(`/staff/${created.id}`)
        .set('Authorization', TEST_AUTH_HEADER)
        .set('x-gym-id', gymCId)
        .send({ ...BASE, email, profile: 'Front Desk' });

      expect(res.status).toBe(400);
      expect(res.body.error).toMatch(/last admin/);
      expect((await membershipFor(created.id)).role).toBe('admin');
    });

    it('refuses to change the caller\'s own role', async () => {
      const email = uniqueEmail('self');
      knownClerkUser(TEST_USER_ID, email);
      const created = await createWithAccess(gymId, { email, profile: 'Gym Manager' });
      // The caller already has the admin membership in gym A; the grant re-used it.
      expect((await membershipFor(created.id)).user_id).toBe(TEST_USER_ID);

      const res = await request
        .put(`/staff/${created.id}`)
        .set('Authorization', TEST_AUTH_HEADER)
        .set('x-gym-id', gymId)
        .send({ ...BASE, email, profile: 'Front Desk' });

      expect(res.status).toBe(400);
      expect(res.body.error).toMatch(/your own role/);

      // Unlink so the shared caller membership survives later revoke tests.
      await db.query('UPDATE staff SET gym_membership_id = NULL WHERE id = ?', [created.id]);
    });
  });

  describe('PUT /staff/:id — save removes a login but never grants one', () => {
    async function insertLegacyStaff(email: string, status: 'active' | 'inactive' = 'active') {
      // A record created before #592: no gym_membership_id.
      const { insertId } = await db.query(
        `INSERT INTO staff (gym_id, first_name, last_name, email, profile, hire_date, employment_status, created_at, modified_at)
         VALUES (?, 'Legacy', 'Record', ?, 'Personal Trainer', '2026-01-01', ?, UTC_TIMESTAMP(), UTC_TIMESTAMP())`,
        [gymId, email, status],
      );
      return insertId as number;
    }

    it('saving an active record with no login sends no invitation (#3858)', async () => {
      const email = uniqueEmail('legacy');
      const staffId = await insertLegacyStaff(email);

      const res = await request
        .put(`/staff/${staffId}`)
        .set('Authorization', TEST_AUTH_HEADER)
        .set('x-gym-id', gymId)
        .send({ first_name: 'Legacy', last_name: 'Record', email, profile: 'Personal Trainer', hire_date: '2026-01-01' });

      expect(res.status).toBe(200);
      expect(res.body.access).toBeUndefined();
      expect(await membershipFor(staffId)).toBeNull();
      expect(clerk.createInvitation).not.toHaveBeenCalled();
    });

    it('re-activating a record does not invite it; App Access does', async () => {
      const email = uniqueEmail('reactivate');
      const staffId = await insertLegacyStaff(email, 'inactive');

      const res = await request
        .put(`/staff/${staffId}`)
        .set('Authorization', TEST_AUTH_HEADER)
        .set('x-gym-id', gymId)
        .send({ first_name: 'Legacy', last_name: 'Record', email, profile: 'Personal Trainer', hire_date: '2026-01-01', employment_status: 'active' });

      expect(res.status).toBe(200);
      expect(await membershipFor(staffId)).toBeNull();
      expect(clerk.createInvitation).not.toHaveBeenCalled();
    });

    it('changing the email of a pending invitation cancels it and sends nothing to the new address', async () => {
      const oldEmail = uniqueEmail('pending-old');
      const created = await createWithAccess(gymId, { email: oldEmail });
      const newEmail = uniqueEmail('pending-new');
      clerk.createInvitation.mockClear();

      const res = await request
        .put(`/staff/${created.id}`)
        .set('Authorization', TEST_AUTH_HEADER)
        .set('x-gym-id', gymId)
        .send({ ...BASE, email: newEmail });

      expect(res.status).toBe(200);
      expect(res.body.access).toEqual({ status: 'not_enrolled' });
      expect(res.body.gym_membership_id).toBeNull();
      expect(clerk.revokeInvitation).toHaveBeenCalledWith('inv-test-id');
      expect(clerk.createInvitation).not.toHaveBeenCalled();
      const { rows } = await db.query('SELECT id FROM gym_memberships WHERE id = ?', [created.gym_membership_id]);
      expect(rows).toHaveLength(0);
    });

    it('App Access invites a staff member whose email is also a member\'s (reverses #594)', async () => {
      const email = uniqueEmail('legacy-member');
      const staffId = await insertLegacyStaff(email);
      await db.query(`INSERT INTO members (gym_id, name, email) VALUES (?, 'Personal', ?)`, [gymId, email]);

      const res = await postAccess(gymId, staffId, { email });

      expect(res.status).toBe(201);
      expect(res.body.status).toBe('invited');
      expect(await membershipFor(staffId)).not.toBeNull();
    });

    it('saving a record as inactive removes its login, like PATCH /deactivate', async () => {
      const email = uniqueEmail('form-inactive');
      knownClerkUser(`clerk-${email}`, email);
      const created = await createWithAccess(gymId, { email });
      expect(await membershipFor(created.id)).not.toBeNull();

      const res = await request
        .put(`/staff/${created.id}`)
        .set('Authorization', TEST_AUTH_HEADER)
        .set('x-gym-id', gymId)
        .send({ ...BASE, email, employment_status: 'inactive' });

      expect(res.status).toBe(200);
      expect(res.body.access).toEqual({ status: 'not_enrolled' });
      expect(res.body.gym_membership_id).toBeNull();
      expect(clerk.deleteUser).not.toHaveBeenCalled();
    });
  });

  describe('revoking', () => {
    it('PATCH /deactivate revokes a pending invitation and unlinks, keeping the HR record', async () => {
      const created = await createWithAccess(gymId, { email: uniqueEmail('deactivate') });
      const gmId = created.gym_membership_id;

      const res = await request
        .patch(`/staff/${created.id}/deactivate`)
        .set('Authorization', TEST_AUTH_HEADER)
        .set('x-gym-id', gymId);

      expect(res.status).toBe(200);
      expect(res.body.employment_status).toBe('inactive');
      expect(res.body.gym_membership_id).toBeNull();
      expect(clerk.revokeInvitation).toHaveBeenCalledWith('inv-test-id');
      const { rows } = await db.query('SELECT id FROM gym_memberships WHERE id = ?', [gmId]);
      expect(rows).toHaveLength(0);
    });

    it('PATCH /deactivate removes an active login but keeps the Clerk account', async () => {
      const email = uniqueEmail('deactivate-active');
      knownClerkUser(`clerk-${email}`, email);
      const created = await createWithAccess(gymId, { email });

      const res = await request
        .patch(`/staff/${created.id}/deactivate`)
        .set('Authorization', TEST_AUTH_HEADER)
        .set('x-gym-id', gymId);

      expect(res.status).toBe(200);
      expect(clerk.deleteUser).not.toHaveBeenCalled();
      expect(await membershipFor(created.id)).toBeNull();
    });

    it('DELETE /staff/:id also deletes the Clerk account when this was their last gym', async () => {
      const email = uniqueEmail('delete');
      const clerkId = `clerk-${email}`;
      knownClerkUser(clerkId, email);
      const created = await createWithAccess(gymId, { email });

      const res = await request
        .delete(`/staff/${created.id}`)
        .set('Authorization', TEST_AUTH_HEADER)
        .set('x-gym-id', gymId);

      expect(res.status).toBe(204);
      expect(clerk.deleteUser).toHaveBeenCalledWith(clerkId);
      const { rows } = await db.query('SELECT id FROM gym_memberships WHERE user_id = ?', [clerkId]);
      expect(rows).toHaveLength(0);
    });

    const removeStaff = (id: number) => request
      .delete(`/staff/${id}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);

    it('DELETE /staff/:id removes the access of a platform superadmin but never their account', async () => {
      const email = uniqueEmail('superadmin');
      const clerkId = `clerk-${email}`;
      knownClerkUser(clerkId, email);
      const created = await createWithAccess(gymId, { email });
      clerk.getUser.mockImplementation(async (id: string) => (id === clerkId ? SUPERADMIN : REGULAR_USER));

      expect((await removeStaff(created.id)).status).toBe(204);

      expect(clerk.deleteUser).not.toHaveBeenCalled();
      const { rows } = await db.query('SELECT id FROM gym_memberships WHERE user_id = ?', [clerkId]);
      expect(rows).toHaveLength(0);
    });

    it('DELETE /staff/:id keeps the account of a live Member of another gym', async () => {
      const email = uniqueEmail('member-elsewhere');
      const clerkId = `clerk-${email}`;
      knownClerkUser(clerkId, email);
      const created = await createWithAccess(gymId, { email });
      await db.query("INSERT INTO members (gym_id, name, email, clerk_user_id) VALUES (?, 'Member Elsewhere', ?, ?)", [gymBId, email, clerkId]);

      expect((await removeStaff(created.id)).status).toBe(204);

      expect(clerk.deleteUser).not.toHaveBeenCalled();
    });

    it('DELETE /staff/:id changes nothing when the account cannot be checked', async () => {
      const email = uniqueEmail('check-fails');
      const clerkId = `clerk-${email}`;
      knownClerkUser(clerkId, email);
      const created = await createWithAccess(gymId, { email });
      clerk.getUser.mockImplementation(async (id: string) => {
        if (id === clerkId) throw Object.assign(new Error('clerk down'), { status: 500 });
        return REGULAR_USER;
      });

      expect((await removeStaff(created.id)).status).toBe(502);

      expect(clerk.deleteUser).not.toHaveBeenCalled();
      expect((await membershipFor(created.id)).status).toBe('active');
    });

    it('DELETE /staff/:id/access revokes the login and leaves the staff row active', async () => {
      const email = uniqueEmail('revoke-only');
      knownClerkUser(`clerk-${email}`, email);
      const created = await createWithAccess(gymId, { email });

      const res = await request
        .delete(`/staff/${created.id}/access`)
        .set('Authorization', TEST_AUTH_HEADER)
        .set('x-gym-id', gymId);

      expect(res.status).toBe(204);
      expect(clerk.deleteUser).not.toHaveBeenCalled();
      const { rows } = await db.query<any>('SELECT employment_status, gym_membership_id FROM staff WHERE id = ?', [created.id]);
      expect(rows[0].employment_status).toBe('active');
      expect(rows[0].gym_membership_id).toBeNull();
    });

    it('refuses to revoke the caller\'s own access', async () => {
      const email = uniqueEmail('self-revoke');
      knownClerkUser(TEST_USER_ID, email);
      const created = await createWithAccess(gymId, { email, profile: 'Gym Manager' });

      const res = await request
        .delete(`/staff/${created.id}/access`)
        .set('Authorization', TEST_AUTH_HEADER)
        .set('x-gym-id', gymId);

      expect(res.status).toBe(400);
      expect(res.body.error).toMatch(/your own access/);
      await db.query('UPDATE staff SET gym_membership_id = NULL WHERE id = ?', [created.id]);
    });
  });
});

// The invitation e-mail carries the role it was sent with; the gym's own placeholder row is what
// counts when it is accepted, because staff can change or withdraw it in the meantime.
describe('POST /staff/link follows the gym\'s record, not the role stored in the invitation', () => {
  const rowsOf = async (gym: string, userId: string) => (await db.query<any>(
    'SELECT id, role, status FROM gym_memberships WHERE gym_id = ? AND user_id = ?', [gym, userId])).rows;
  const accept = async (gym: string, emails: string[], role: string, extra: object = {}) => {
    clerk.getUser.mockResolvedValue({
      ...REGULAR_USER,
      publicMetadata: { gym_invite: { gym_id: gym, role } },
      emailAddresses: emails.map((emailAddress, i) => ({ id: `e${i}`, emailAddress, verification: { status: 'verified' }, ...extra })),
    });
    return request.post('/staff/link').set('Authorization', TEST_AUTH_HEADER);
  };
  const invite = async (gym: string, email: string, role: string) => Number((await db.query(
    `INSERT INTO gym_memberships (user_id, gym_id, role, status, email, invitation_id) VALUES (?, ?, ?, 'invited', ?, 'inv-old')`,
    [`invited_${Date.now()}_${++seq}`, gym, role, email])).insertId);

  it('gives the role staff changed the invitation to', async () => {
    const gym = await createTestGym('Invite Role Changed');
    const email = uniqueEmail('downgraded');
    const placeholder = await invite(gym, email, 'front_desk');

    const res = await accept(gym, [email], 'admin');

    expect(res.status).toBe(200);
    expect(await rowsOf(gym, TEST_USER_ID)).toEqual([{ id: placeholder, role: 'front_desk', status: 'active' }]);
  });

  it('gives a Member the changed role too, on their own row', async () => {
    const gym = await createTestGym('Invite Role Changed Member');
    const email = uniqueEmail('downgraded-member');
    await db.query("INSERT INTO gym_memberships (user_id, gym_id, role, status) VALUES (?, ?, 'member', 'active')", [TEST_USER_ID, gym]);
    await invite(gym, email, 'front_desk');

    expect((await accept(gym, [email], 'admin')).status).toBe(200);
    const rows = await rowsOf(gym, TEST_USER_ID);
    expect(rows).toHaveLength(1);
    expect(rows[0].role).toBe('front_desk');
  });

  it('gives nothing when the invitation was withdrawn, even if Clerk still delivered it', async () => {
    const gym = await createTestGym('Invite Withdrawn');
    const res = await accept(gym, [uniqueEmail('withdrawn')], 'admin');
    expect(res.status).toBe(404);
    expect(await rowsOf(gym, TEST_USER_ID)).toEqual([]);
  });

  it('keeps a Member a Member when the invitation was withdrawn', async () => {
    const gym = await createTestGym('Invite Withdrawn Member');
    await db.query("INSERT INTO gym_memberships (user_id, gym_id, role, status) VALUES (?, ?, 'member', 'active')", [TEST_USER_ID, gym]);
    await accept(gym, [uniqueEmail('withdrawn-member')], 'admin');
    expect((await rowsOf(gym, TEST_USER_ID)).map((r: any) => r.role)).toEqual(['member']);
  });

  it('finds the invitation by any verified address of the account, never by an unverified one', async () => {
    const gym = await createTestGym('Invite Second Address');
    const invited = uniqueEmail('second');
    await invite(gym, invited, 'front_desk');

    expect((await accept(gym, [uniqueEmail('primary'), invited], 'front_desk', { verification: { status: 'unverified' } })).status).toBe(404);
    expect((await accept(gym, [uniqueEmail('primary'), invited.toUpperCase()], 'front_desk')).status).toBe(200);
    expect((await rowsOf(gym, TEST_USER_ID))[0].role).toBe('front_desk');
  });
});
