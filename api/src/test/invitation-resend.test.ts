// #3964: Members and Staff resend an invitation through one shared lifecycle
// (`resendClerkInvitation()`): ask Clerk, revoke what is pending, create the
// replacement. Each endpoint only supplies its own data and persists the result.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';

const clerk = vi.hoisted(() => ({
  createInvitation: vi.fn(),
  getInvitationList: vi.fn(),
  getUserList: vi.fn(),
  revokeInvitation: vi.fn(),
}));

vi.mock('@clerk/backend', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@clerk/backend')>();
  return {
    ...actual,
    verifyToken: vi.fn().mockResolvedValue({ sub: 'test-user-id' }),
    createClerkClient: vi.fn(() => ({
      users: {
        getUser: vi.fn().mockResolvedValue({ publicMetadata: {}, fullName: 'Test User', firstName: 'Test', lastName: 'User', emailAddresses: [], primaryEmailAddressId: null }),
        getUserList: clerk.getUserList,
        deleteUser: vi.fn().mockResolvedValue({}),
        updateUserMetadata: vi.fn().mockResolvedValue({}),
      },
      invitations: {
        createInvitation: clerk.createInvitation,
        getInvitationList: clerk.getInvitationList,
        revokeInvitation: clerk.revokeInvitation,
      },
    })),
  };
});

let gymId: string;
beforeAll(async () => {
  gymId = await createTestGym();
  await createTestMembership(gymId, 'admin');
});
afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

const as = (r: any) => r.set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);
let seq = 0;
const uniqueEmail = (tag: string) => `${tag}-${Date.now()}-${++seq}@resend.test`;
const pendingFor = (email: string, ...ids: string[]) =>
  ({ data: ids.map((id) => ({ id, emailAddress: email, status: 'pending' })) });
const accountFor = (id: string, email: string) =>
  ({ data: [{ id, emailAddresses: [{ id: 'e1', emailAddress: email }], primaryEmailAddressId: 'e1' }], totalCount: 1 });
const conflict422 = () => Object.assign(new Error('An invitation is already pending for this email.'), { status: 422 });

/**
 * The two entity types, as the shared lifecycle sees them: how a record with a
 * pending invitation is set up, how its resend is called, and where the
 * invitation id is stored.
 */
interface Subject { id: number; email: string }
interface Kind {
  name: string;
  pending: (invitationId: string) => Promise<Subject>;
  resend: (s: Subject) => Promise<any>;
  storedInvitationId: (s: Subject) => Promise<string | null>;
  recordStillThere: (s: Subject) => Promise<boolean>;
  metadataKey: string;
}

const memberKind: Kind = {
  name: 'Member (POST /members/:id/reinvite)',
  metadataKey: 'member_invite',
  async pending(invitationId) {
    const email = uniqueEmail('member');
    const { insertId } = await db.query(
      `INSERT INTO members (gym_id, name, email, invitation_id) VALUES (?, 'M', ?, ?)`, [gymId, email, invitationId],
    );
    return { id: insertId as number, email };
  },
  resend: (s) => as(request.post(`/members/${s.id}/reinvite`)),
  async storedInvitationId(s) {
    return (await db.query<any>('SELECT invitation_id FROM members WHERE id = ?', [s.id])).rows[0].invitation_id;
  },
  async recordStillThere(s) {
    return (await db.query<any>('SELECT id FROM members WHERE id = ? AND deleted_at IS NULL', [s.id])).rows.length === 1;
  },
};

const staffKind: Kind = {
  name: 'Staff (POST /staff/:id/access)',
  metadataKey: 'gym_invite',
  async pending(invitationId) {
    const email = uniqueEmail('staff');
    clerk.getUserList.mockResolvedValue({ data: [], totalCount: 0 });
    clerk.createInvitation.mockResolvedValueOnce({ id: invitationId });
    const created = await as(request.post('/staff')).send({
      first_name: 'Javier', last_name: 'Dominguez', profile: 'Front Desk', hire_date: '2026-01-15', email,
    });
    expect(created.status).toBe(201);
    const first = await as(request.post(`/staff/${created.body.id}/access`)).send({ email });
    expect(first.body.status).toBe('invited');
    clerk.createInvitation.mockReset();
    clerk.revokeInvitation.mockClear();
    return { id: created.body.id, email };
  },
  resend: (s) => as(request.post(`/staff/${s.id}/access`)).send({ email: s.email }),
  async storedInvitationId(s) {
    const { rows } = await db.query<any>(
      'SELECT gm.invitation_id FROM staff s JOIN gym_memberships gm ON gm.id = s.gym_membership_id WHERE s.id = ?', [s.id],
    );
    return rows[0]?.invitation_id ?? null;
  },
  async recordStillThere(s) {
    const { rows } = await db.query<any>(
      `SELECT gm.status, gm.role FROM staff s JOIN gym_memberships gm ON gm.id = s.gym_membership_id
        WHERE s.id = ? AND s.deleted_at IS NULL`, [s.id],
    );
    return rows.length === 1 && rows[0].status === 'invited' && rows[0].role === 'front_desk';
  },
};

beforeEach(() => {
  clerk.getInvitationList.mockReset().mockResolvedValue({ data: [] });
  clerk.getUserList.mockReset().mockResolvedValue({ data: [], totalCount: 0 });
  clerk.createInvitation.mockReset();
  clerk.revokeInvitation.mockReset().mockResolvedValue({});
});

describe.each([memberKind, staffKind])('invitation resend — $name', (kind) => {
  it('revokes every pending invitation, then creates the replacement and stores its id', async () => {
    const s = await kind.pending('inv_a');
    clerk.getInvitationList.mockResolvedValue(pendingFor(s.email, 'inv_a', 'inv_b'));
    clerk.createInvitation.mockResolvedValue({ id: 'inv_new' });

    const res = await kind.resend(s);

    expect(res.status).toBe(200);
    expect(clerk.revokeInvitation.mock.calls.map((c) => c[0])).toEqual(['inv_a', 'inv_b']);
    expect(clerk.createInvitation).toHaveBeenCalledTimes(1);
    expect(clerk.revokeInvitation.mock.invocationCallOrder[1]).toBeLessThan(clerk.createInvitation.mock.invocationCallOrder[0]);
    const sent = clerk.createInvitation.mock.calls[0][0];
    expect(String(sent.emailAddress).toLowerCase()).toBe(s.email.toLowerCase());
    expect(Object.keys(sent.publicMetadata)).toContain(kind.metadataKey);
    expect(await kind.storedInvitationId(s)).toBe('inv_new');
    expect(await kind.recordStillThere(s)).toBe(true);
  });

  it('can be resent again and again: each resend replaces the previous invitation', async () => {
    const s = await kind.pending('inv_1');
    let current = 'inv_1';
    for (const next of ['inv_2', 'inv_3', 'inv_4']) {
      clerk.getInvitationList.mockResolvedValue(pendingFor(s.email, current));
      clerk.revokeInvitation.mockClear();
      clerk.createInvitation.mockReset().mockResolvedValue({ id: next });
      const res = await kind.resend(s);
      expect(res.status).toBe(200);
      expect(clerk.revokeInvitation).toHaveBeenCalledWith(current);
      expect(await kind.storedInvitationId(s)).toBe(next);
      current = next;
    }
    expect(await kind.recordStillThere(s)).toBe(true);
  });

  it('does not fail because an invitation is already pending: Clerk refuses a second one only when it was not revoked', async () => {
    const s = await kind.pending('inv_live');
    clerk.getInvitationList.mockResolvedValue(pendingFor(s.email, 'inv_live'));
    // Clerk as it behaves: a create is refused while an invitation is still pending.
    const live = new Set(['inv_live']);
    clerk.revokeInvitation.mockImplementation(async (id: string) => { live.delete(id); return {}; });
    clerk.createInvitation.mockImplementation(async () => {
      if (live.size > 0) throw conflict422();
      return { id: 'inv_replacement' };
    });

    const res = await kind.resend(s);

    expect(res.status).toBe(200);
    expect(await kind.storedInvitationId(s)).toBe('inv_replacement');
  });

  it('creates nothing and revokes nothing when Clerk cannot be asked, keeping the stored invitation', async () => {
    const s = await kind.pending('inv_kept');
    clerk.getInvitationList.mockRejectedValue(new Error('down'));

    const res = await kind.resend(s);

    expect(res.status).toBe(502);
    expect(clerk.revokeInvitation).not.toHaveBeenCalled();
    expect(clerk.createInvitation).not.toHaveBeenCalled();
    expect(await kind.storedInvitationId(s)).toBe('inv_kept');
  });

  // #3964 follow-up (e.g. after moving Clerk from dev to pro): a pending invitation
  // Clerk refuses to revoke does not stop the resend — the replacement is sent with
  // `ignoreExisting` and the route answers a warning for the Admin's orange toast.
  it('still sends the replacement when a pending invitation cannot be revoked, and warns', async () => {
    const s = await kind.pending('inv_stuck');
    clerk.getInvitationList.mockResolvedValue(pendingFor(s.email, 'inv_stuck'));
    clerk.revokeInvitation.mockRejectedValue(Object.assign(new Error('boom'), { status: 500 }));
    clerk.createInvitation.mockResolvedValue({ id: 'inv_despite_revoke' });

    const res = await kind.resend(s);

    expect(res.status).toBe(200);
    expect(res.body.warning).toBe('previous_invitation_not_revoked');
    expect(clerk.revokeInvitation).toHaveBeenCalledWith('inv_stuck');
    expect(clerk.createInvitation).toHaveBeenCalledTimes(1);
    expect(clerk.createInvitation.mock.calls[0][0].ignoreExisting).toBe(true);
    expect(await kind.storedInvitationId(s)).toBe('inv_despite_revoke');
    expect(await kind.recordStillThere(s)).toBe(true);
  });

  it('revokes what it can when only some revocations fail, and still warns', async () => {
    const s = await kind.pending('inv_ok');
    clerk.getInvitationList.mockResolvedValue(pendingFor(s.email, 'inv_ok', 'inv_stuck'));
    clerk.revokeInvitation.mockImplementation(async (id: string) => {
      if (id === 'inv_stuck') throw Object.assign(new Error('boom'), { status: 500 });
      return {};
    });
    clerk.createInvitation.mockResolvedValue({ id: 'inv_partial' });

    const res = await kind.resend(s);

    expect(res.status).toBe(200);
    expect(res.body.warning).toBe('previous_invitation_not_revoked');
    expect(clerk.revokeInvitation.mock.calls.map((c) => c[0])).toEqual(['inv_ok', 'inv_stuck']);
    expect(await kind.storedInvitationId(s)).toBe('inv_partial');
  });

  it('answers no warning and no ignoreExisting when every revocation succeeded', async () => {
    const s = await kind.pending('inv_clean');
    clerk.getInvitationList.mockResolvedValue(pendingFor(s.email, 'inv_clean'));
    clerk.createInvitation.mockResolvedValue({ id: 'inv_clean_new' });

    const res = await kind.resend(s);

    expect(res.status).toBe(200);
    expect(res.body.warning).toBeUndefined();
    expect(clerk.createInvitation.mock.calls[0][0].ignoreExisting).toBeUndefined();
  });

  it('an invitation Clerk already dropped (404 on revoke) does not stop the replacement', async () => {
    const s = await kind.pending('inv_gone');
    clerk.getInvitationList.mockResolvedValue(pendingFor(s.email, 'inv_gone'));
    clerk.revokeInvitation.mockRejectedValue(Object.assign(new Error('not found'), { status: 404 }));
    clerk.createInvitation.mockResolvedValue({ id: 'inv_after_404' });

    const res = await kind.resend(s);

    expect(res.status).toBe(200);
    expect(await kind.storedInvitationId(s)).toBe('inv_after_404');
  });

  it('never keeps pointing at a revoked invitation when the replacement fails, and a retry succeeds', async () => {
    const s = await kind.pending('inv_old');
    clerk.getInvitationList.mockResolvedValue(pendingFor(s.email, 'inv_old'));
    clerk.createInvitation.mockRejectedValue(Object.assign(new Error('Clerk is down'), { status: 500 }));

    const failed = await kind.resend(s);

    expect(failed.status).toBeGreaterThanOrEqual(500);
    expect(clerk.revokeInvitation).toHaveBeenCalledWith('inv_old');
    expect(await kind.storedInvitationId(s)).toBeNull();
    expect(await kind.recordStillThere(s)).toBe(true);

    // The retry: Clerk holds nothing pending any more.
    clerk.getInvitationList.mockResolvedValue({ data: [] });
    clerk.createInvitation.mockReset().mockResolvedValue({ id: 'inv_retry' });
    const retried = kind === staffKind ? await kind.resend(s) : await as(request.post(`/members/${s.id}/invite`));
    expect(retried.status).toBe(200);
    expect(await kind.storedInvitationId(s)).toBe('inv_retry');
  });

  it('answers 409, not 500, when Clerk still reports a conflict on the replacement', async () => {
    const s = await kind.pending('inv_c');
    clerk.getInvitationList.mockResolvedValue(pendingFor(s.email, 'inv_c'));
    clerk.createInvitation.mockRejectedValue(conflict422());

    const res = await kind.resend(s);

    expect(res.status).toBe(409);
    expect(await kind.storedInvitationId(s)).toBeNull();
  });
});

describe('invitation resend — an email that already has a Clerk account', () => {
  it('Member: nothing is revoked or created; the admin is sent to the account link', async () => {
    const s = await memberKind.pending('inv_m');
    clerk.getInvitationList.mockResolvedValue({ data: [] });
    clerk.getUserList.mockResolvedValue(accountFor('user_existing_member', s.email));

    const res = await memberKind.resend(s);

    expect(res.status).toBe(409);
    expect(res.body.invitation_state).toBe('account_exists');
    expect(clerk.createInvitation).not.toHaveBeenCalled();
    expect(clerk.revokeInvitation).not.toHaveBeenCalled();
    // The stored invitation Clerk no longer holds is cleared; the account is not linked by email.
    const { rows } = await db.query<any>('SELECT invitation_id, clerk_user_id FROM members WHERE id = ?', [s.id]);
    expect(rows[0]).toMatchObject({ invitation_id: null, clerk_user_id: null });
  });

  it('Staff: no new invitation; access is granted to the existing account and the Staff record is kept', async () => {
    const s = await staffKind.pending('inv_s');
    clerk.getInvitationList.mockResolvedValue(pendingFor(s.email, 'inv_s'));
    clerk.getUserList.mockResolvedValue(accountFor(`user_existing_staff_${s.id}`, s.email));

    const res = await staffKind.resend(s);

    expect(res.status).toBe(201);
    expect(res.body.status).toBe('granted');
    expect(clerk.createInvitation).not.toHaveBeenCalled();
    // The superseded invitation is revoked with the placeholder it belonged to.
    expect(clerk.revokeInvitation).toHaveBeenCalledWith('inv_s');
    const { rows } = await db.query<any>(
      `SELECT gm.user_id, gm.status, gm.role, gm.invitation_id FROM staff s
         JOIN gym_memberships gm ON gm.id = s.gym_membership_id WHERE s.id = ?`, [s.id],
    );
    expect(rows[0]).toMatchObject({ user_id: `user_existing_staff_${s.id}`, status: 'active', role: 'front_desk', invitation_id: null });
  });
});

describe('invitation resend — a missing invitation', () => {
  it('Staff: an invitation Clerk no longer holds (expired or revoked elsewhere) is simply replaced', async () => {
    const s = await staffKind.pending('inv_expired');
    clerk.getInvitationList.mockResolvedValue({ data: [] });
    clerk.createInvitation.mockResolvedValue({ id: 'inv_fresh' });

    const res = await staffKind.resend(s);

    expect(res.status).toBe(200);
    expect(res.body.status).toBe('reinvited');
    expect(clerk.revokeInvitation).not.toHaveBeenCalled();
    expect(await staffKind.storedInvitationId(s)).toBe('inv_fresh');
  });

  it('Member: nothing pending clears the stale reference and points at Invite', async () => {
    const s = await memberKind.pending('inv_expired');
    clerk.getInvitationList.mockResolvedValue({ data: [] });

    const res = await memberKind.resend(s);

    expect(res.status).toBe(409);
    expect(res.body.invitation_state).toBe('not_invited');
    expect(clerk.createInvitation).not.toHaveBeenCalled();
    expect(await memberKind.storedInvitationId(s)).toBeNull();
  });
});

// One implementation of lookup → revoke → create: both endpoints call it, and
// neither re-implements a step of it.
describe('one shared resend implementation', () => {
  const src = (...p: string[]) => readFileSync(join(__dirname, '..', ...p), 'utf8');
  const members = src('api', 'members.ts');
  const staffAccess = src('infra', 'staff-access.ts');
  const shared = src('infra', 'clerk-invitation-resend.ts');
  const between = (text: string, from: string, to: string) => text.slice(text.indexOf(from), text.indexOf(to, text.indexOf(from)));

  it('both endpoints call resendClerkInvitation()', () => {
    const reinvite = between(members, "membersRouter.post('/:id/reinvite'", "membersRouter.post('/:id/revoke-invite'");
    const resend = between(staffAccess, 'export async function resendInvitation', 'export async function revokeAccess');
    for (const body of [reinvite, resend]) {
      expect(body).toContain('await resendClerkInvitation({');
      expect(body).not.toContain('createInvitation(');
      expect(body).not.toContain('revokeInvitation');
      expect(body).not.toContain('getInvitationList');
    }
    expect(src('api', 'staff.ts')).toContain('await resendInvitation(req, membership)');
  });

  it('the lookup → revoke → create sequence exists once', () => {
    const order = ['lookupClerkInvitation(email)', 'tryRevokeInvitations(lookup.pendingInvitationIds)', 'clerk().invitations.createInvitation('];
    const body = shared.slice(shared.indexOf('export async function resendClerkInvitation'));
    const at = order.map((step) => body.indexOf(step));
    expect(at.every((i) => i >= 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    // The paged pending-invitation lookup lives only in the shared module.
    for (const other of [members, staffAccess]) expect(other).not.toContain('getInvitationList(');
  });
});
