import { createClerkClient } from '@clerk/backend';
import { db } from './db';
import { recordAudit } from './audit';
import { AppRole } from './permissions';
import { classifyAccount, loadAccountLinksFor } from './clerk-account-links';
import { resendClerkInvitation, resendWarning, PREVIOUS_INVITATION_NOT_REVOKED } from './clerk-invitation-resend';

/**
 * #592: App access for Staff records — the Clerk invite / grant / revoke
 * mechanics behind `staff.gym_membership_id`. Moved verbatim (in behavior)
 * from the removed Team router (`gym-users.ts`, #53): Staff is now the only
 * place an admin manages who can sign in to the admin app, and every Staff
 * record owns at most one `gym_memberships` row in its gym.
 *
 * Grant flow:
 *   - Email Clerk already knows → INSERT/UPDATE gym_memberships (status active).
 *   - Email Clerk doesn't know → Clerk invitation carrying `gym_invite`
 *     metadata + an `invited_<ts>` placeholder row.
 *   - On the invitee's first sign-in `linkGymInvite` (via POST /staff/link or
 *     the Clerk `user.created` webhook) swaps the placeholder's user_id for the
 *     real Clerk id. `staff.gym_membership_id` already points at that row, so
 *     the Staff record needs no further update.
 */

const clerkClient = createClerkClient({ secretKey: process.env.CLERK_SECRET_KEY! });

/** Thrown for expected failures the router should map straight to an HTTP status. */
export class AccessError extends Error {
  constructor(public readonly status: number, message: string) {
    super(message);
  }
}

export interface MembershipRow {
  id: number;
  user_id: string;
  gym_id: string;
  role: AppRole;
  status: 'invited' | 'active';
  email: string | null;
  name: string | null;
  invitation_id: string | null;
}

export type GrantStatus = 'granted' | 'already_granted' | 'invited';

/**
 * Demo follow-up to #594 (reversing it): one person may be both a Member and a
 * Staff member of the same gym, on the same email and Clerk account. Their
 * single `gym_memberships` row carries the staff role, being a Member is
 * `members.clerk_user_id`, and `tenantContext` lets the account act as the
 * Member on the Members App's routes (`domain/membersAppRole.ts`). So granting
 * staff access turns a `member` row into the staff role, and removing staff
 * access turns it back into `member` while the account is still linked to a
 * live Member (`revokeAccess()`).
 */

/** True when the Clerk account is linked to a live Member of the gym. */
export async function isLinkedMember(userId: string, gymId: string): Promise<boolean> {
  const { rows } = await db.query<{ id: number }>(
    'SELECT id FROM members WHERE gym_id = ? AND clerk_user_id = ? AND deleted_at IS NULL LIMIT 1',
    [gymId, userId],
  );
  return !!rows[0];
}

async function lookupClerkUser(email: string): Promise<any | undefined> {
  try {
    const { data } = await clerkClient.users.getUserList({ emailAddress: [email], limit: 1 });
    return data[0];
  } catch (err: any) {
    console.error('Clerk getUserList error:', { message: err.message, status: err.status, errors: err.errors });
    throw mapClerkError(err, 'Failed to lookup user');
  }
}

export async function getMembership(id: number): Promise<MembershipRow | null> {
  const { rows } = await db.query<MembershipRow>('SELECT * FROM gym_memberships WHERE id = ?', [id]);
  return rows[0] ?? null;
}

export function isPendingInvite(m: Pick<MembershipRow, 'status' | 'user_id'>): boolean {
  return m.status === 'invited' || String(m.user_id).startsWith('invited_');
}

function invitationRedirect(): { redirectUrl: string } | Record<string, never> {
  const adminUrl = process.env.CORDEL_FITNESS_ADMIN_URL ?? '';
  return adminUrl ? { redirectUrl: `${adminUrl}/en/sign-up` } : {};
}

/** The metadata `linkGymInvite` reads on the invitee's first sign-in. */
function staffInviteMetadata(gymId: string, role: AppRole) {
  return { gym_invite: { gym_id: gymId, role } };
}

async function createInvitation(email: string, gymId: string, role: AppRole) {
  return clerkClient.invitations.createInvitation({
    emailAddress: email,
    publicMetadata: staffInviteMetadata(gymId, role),
    ...invitationRedirect(),
  });
}

/** Translate Clerk SDK errors into the statuses the old Team router used. */
function mapClerkError(err: any, fallback: string): AccessError {
  const msg: string = err?.errors?.[0]?.message || err?.message || '';
  if (err?.status === 401) return new AccessError(500, 'Clerk authentication failed. Check CLERK_SECRET_KEY.');
  if (err?.status === 429 || msg.includes('rate_limited')) return new AccessError(429, 'Too many requests. Please try again later.');
  if (msg.includes('invalid_email')) return new AccessError(400, 'Invalid email address format.');
  if (err?.status === 400) return new AccessError(400, 'Invalid request: ' + msg);
  return new AccessError(500, `${fallback}: ${msg || 'Unknown error'}`);
}

/**
 * Grant (or re-grant) access for one email in one gym. Idempotent: an existing
 * active membership just has its role/name synced; an existing pending invite
 * is returned as-is (use `resendInvitation` to re-issue it).
 */
export async function grantAccess(
  req: any,
  opts: { gymId: string; email: string; role: AppRole; name: string; clerkUser?: any },
): Promise<{ status: GrantStatus; membershipId: number }> {
  const { gymId, role, name } = opts;
  const email = opts.email.trim().toLowerCase();

  const existing = 'clerkUser' in opts ? opts.clerkUser : await lookupClerkUser(email);

  if (existing) {
    const { rows } = await db.query<MembershipRow>(
      'SELECT * FROM gym_memberships WHERE user_id = ? AND gym_id = ?',
      [existing.id, gymId],
    );
    const row = rows[0];
    // A `member` row is the same person's Members App access: it takes the staff
    // role, and the account keeps acting as the Member on the Members App.
    if (row) {
      if (row.role === role && row.name === name) return { status: 'already_granted', membershipId: row.id };
      // COALESCE so a blank name never clobbers one saved earlier (#504).
      await db.query(
        "UPDATE gym_memberships SET role = ?, name = COALESCE(?, name), status = 'active' WHERE id = ?",
        [role, name || null, row.id],
      );
      recordAudit(req, { action: 'change_role', entityType: 'gym_user', entityId: String(row.id), previous: { role: row.role }, next: { role } });
      return { status: 'granted', membershipId: row.id };
    }
    // Persist the name on insert (#504: this path used to drop it, leaving the
    // row findable only by its raw Clerk user_id).
    const { insertId } = await db.query(
      'INSERT INTO gym_memberships (user_id, gym_id, role, status, name) VALUES (?, ?, ?, ?, ?)',
      [existing.id, gymId, role, 'active', name || null],
    );
    recordAudit(req, { action: 'grant', entityType: 'gym_user', entityId: String(insertId), next: { email, role, name } });
    return { status: 'granted', membershipId: insertId };
  }

  // Already invited to this gym → reuse the placeholder rather than 409ing:
  // a Staff record may be (re)created for an email whose invite is still open.
  const { rows: invitedRows } = await db.query<MembershipRow>(
    'SELECT * FROM gym_memberships WHERE LOWER(email) = ? AND gym_id = ? AND status = ?',
    [email, gymId, 'invited'],
  );
  if (invitedRows[0]) {
    await db.query('UPDATE gym_memberships SET role = ?, name = COALESCE(?, name) WHERE id = ?', [role, name || null, invitedRows[0].id]);
    return { status: 'invited', membershipId: invitedRows[0].id };
  }

  let invitation: any;
  try {
    invitation = await createInvitation(email, gymId, role);
  } catch (err: any) {
    const msg: string = err?.errors?.[0]?.message || err?.message || '';
    console.error('Clerk invitations.createInvitation error:', { message: err.message, status: err.status, errors: err.errors });
    // 422 / "already pending": Clerk still has a live invitation for this email
    // (e.g. the placeholder row was removed). Treat as invited and recreate the row.
    const alreadyPending = err?.status === 422
      || (err?.status === 400 && /existing|already|pending|duplicate/.test(msg));
    if (!alreadyPending) throw mapClerkError(err, 'Failed to send invitation');
  }

  const { insertId } = await db.query(
    'INSERT INTO gym_memberships (user_id, gym_id, role, status, email, name, invitation_id) VALUES (?, ?, ?, ?, ?, ?, ?)',
    [`invited_${Date.now()}`, gymId, role, 'invited', email, name || null, invitation?.id ?? null],
  );
  recordAudit(req, { action: 'invite', entityType: 'gym_user', entityId: email, next: { email, role } });
  return { status: 'invited', membershipId: insertId };
}

export type ResendStatus =
  | { status: 'reinvited'; warning?: typeof PREVIOUS_INVITATION_NOT_REVOKED }
  | { status: 'account_exists' };

/**
 * Re-issue a pending Admin App invitation (#3964). The lifecycle is the shared
 * `resendClerkInvitation()` — the one a Member's resend runs too: Clerk's
 * pending invitations for the email are revoked before the replacement is
 * created, so resending never fails because an invitation is already pending.
 * This function supplies the Staff invitation's data and persists the new id
 * on the placeholder row, which `staff.gym_membership_id` keeps pointing at.
 *
 * `account_exists`: the email has a Clerk account now, so nothing was sent or
 * changed; the caller grants access to that account directly. A previous
 * invitation Clerk would not revoke does not stop the resend: it answers
 * `reinvited` with a `warning` (#3964 follow-up).
 */
export async function resendInvitation(req: any, membership: MembershipRow): Promise<ResendStatus> {
  if (!isPendingInvite(membership) || !membership.email) {
    throw new AccessError(400, 'Can only resend an invitation that is still pending.');
  }
  const result = await resendClerkInvitation({
    email: membership.email,
    publicMetadata: staffInviteMetadata(membership.gym_id, membership.role),
    ...invitationRedirect(),
    // An invitation Clerk no longer holds (expired, revoked elsewhere) is simply replaced.
    requirePending: false,
  });
  switch (result.outcome) {
    case 'lookup_failed':
      throw new AccessError(502, 'Could not check the invitation in Clerk. Try again.');
    case 'account_exists':
      return { status: 'account_exists' };
    case 'not_pending': // unreachable with requirePending: false
      throw new AccessError(502, 'Failed to replace the invitation in Clerk.');
    case 'create_failed':
      // The previous invitation is already revoked: the row must not keep pointing at it.
      await db.query('UPDATE gym_memberships SET invitation_id = NULL WHERE id = ?', [membership.id]);
      if (result.conflict) throw new AccessError(409, 'An invitation or account already exists for this email.');
      throw mapClerkError(result.error, 'Failed to send invitation');
    case 'sent':
      await db.query('UPDATE gym_memberships SET invitation_id = ? WHERE id = ?', [result.invitationId, membership.id]);
      recordAudit(req, { action: 'reinvite', entityType: 'gym_user', entityId: String(membership.id), next: { email: membership.email } });
      {
        const warning = resendWarning(result);
        return warning ? { status: 'reinvited', warning } : { status: 'reinvited' };
      }
  }
}

/**
 * Whether removing this staff row leaves its Clerk account with nothing: no row in another gym, and
 * not linked by the platform-wide rule (`classifyAccount()`), which keeps a superadmin's account and a
 * Member's of any gym. A gym admin chooses whom they add as staff, so this is what keeps them from
 * deleting an account that is not their gym's. False too when the account no longer exists.
 */
async function accountCanGo(membership: MembershipRow): Promise<boolean> {
  const { rows } = await db.query<{ cnt: number }>(
    'SELECT COUNT(*) AS cnt FROM gym_memberships WHERE user_id = ? AND gym_id != ?',
    [membership.user_id, membership.gym_id],
  );
  if (Number(rows[0].cnt) > 0) return false;

  const clerkUser = await clerkClient.users.getUser(membership.user_id).catch((err: any) => {
    if (err?.status === 404) return null;
    throw err;
  });
  if (!clerkUser) return false;
  const links = await loadAccountLinksFor(membership.user_id);
  // The row being removed is the only staff one left.
  return !classifyAccount(clerkUser as any, { ...links, staffGyms: [] }).linked;
}

/**
 * Revoke access: a pending invite is revoked in Clerk (best-effort) and the row
 * deleted. For an active user the row is deleted; with `deleteClerkUser`, the
 * Clerk account is also removed when nothing else links it (`accountCanGo()`) —
 * and that Clerk delete must succeed first, so a failure never orphans the account.
 *
 * An account that is also a live Member of the gym keeps its Members App access:
 * the row goes back to the `member` role instead of being deleted, and the Clerk
 * account is never deleted.
 */
export async function revokeAccess(
  req: any,
  membership: MembershipRow,
  opts: { deleteClerkUser: boolean },
): Promise<void> {
  if (!isPendingInvite(membership) && await isLinkedMember(membership.user_id, membership.gym_id)) {
    await db.query(
      "UPDATE gym_memberships SET role = 'member', status = 'active', invitation_id = NULL WHERE id = ?",
      [membership.id],
    );
    recordAudit(req, { action: 'remove', entityType: 'gym_user', entityId: String(membership.id), previous: { role: membership.role }, next: { role: 'member' } });
    return;
  }

  if (isPendingInvite(membership)) {
    if (membership.invitation_id) {
      try {
        await clerkClient.invitations.revokeInvitation(membership.invitation_id);
      } catch (err: any) {
        console.error('Failed to revoke Clerk invitation:', { invitationId: membership.invitation_id, error: err.message });
      }
    }
  } else if (opts.deleteClerkUser) {
    try {
      if (await accountCanGo(membership)) await clerkClient.users.deleteUser(membership.user_id);
    } catch (err: any) {
      console.error('Failed to delete Clerk user:', { userId: membership.user_id, error: err.message });
      throw new AccessError(502, 'Failed to delete user from Clerk. Access was not revoked.');
    }
  }

  await db.query('DELETE FROM gym_memberships WHERE id = ?', [membership.id]);
  recordAudit(req, { action: 'remove', entityType: 'gym_user', entityId: String(membership.id), previous: { role: membership.role } });
}

/**
 * Materialize a gym_memberships row from a user's Clerk `gym_invite` metadata.
 * Shared by the admin-app self-heal (POST /staff/link) and the Clerk
 * `user.created` webhook, so activation happens whichever path fires first.
 * Idempotent: once the metadata is cleared, subsequent calls return null.
 *
 * The metadata only says which gym invited the person. The role, and whether the invitation still
 * stands, are the gym's placeholder row: staff may have changed the role or withdrawn the invitation
 * after Clerk sent it, and Clerk's copy keeps what was sent. No placeholder grants nothing.
 */
export async function linkGymInvite(userId: string): Promise<any | null> {
  const clerkUser = await clerkClient.users.getUser(userId);
  const meta = (clerkUser.publicMetadata as any) ?? {};
  const gymInvite = meta.gym_invite;
  if (!gymInvite) return null;

  const { gym_id: gymId } = gymInvite;
  // Placeholder rows store the email lowercased at invite time.
  const emails = (clerkUser.emailAddresses ?? [])
    .filter((e: any) => !e.verification || e.verification.status === 'verified')
    .map((e: any) => String(e.emailAddress).toLowerCase());

  const { rows: existingInvited } = emails.length === 0 ? { rows: [] } : await db.query<{ id: number; role: AppRole }>(
    `SELECT id, role FROM gym_memberships
      WHERE gym_id = ? AND status = 'invited' AND LOWER(email) IN (${emails.map(() => '?').join(',')})
      ORDER BY id DESC LIMIT 1`,
    [gymId, ...emails],
  );
  const role = existingInvited[0]?.role;

  const { rows: ownRow } = await db.query<{ id: number }>(
    'SELECT id FROM gym_memberships WHERE user_id = ? AND gym_id = ?',
    [userId, gymId],
  );

  if (ownRow[0] && existingInvited.length > 0) {
    // The account is already in the gym (it is a linked Member): its own row takes the
    // staff role and the Staff record moves onto it, so (user, gym) stays one row.
    await db.transaction(async (tx) => {
      await tx.query(
        "UPDATE gym_memberships SET role = ?, status = 'active' WHERE id = ?",
        [role, ownRow[0].id],
      );
      await tx.query('UPDATE staff SET gym_membership_id = ? WHERE gym_membership_id = ?', [ownRow[0].id, existingInvited[0].id]);
      await tx.query('DELETE FROM gym_memberships WHERE id = ?', [existingInvited[0].id]);
    });
  } else if (existingInvited.length > 0) {
    // Flip the placeholder to the real user — staff.gym_membership_id keeps pointing here.
    await db.query(
      'UPDATE gym_memberships SET user_id = ?, status = ?, email = NULL WHERE id = ?',
      [userId, 'active', existingInvited[0].id],
    );
  }

  const { rows } = await db.query<any>(
    'SELECT * FROM gym_memberships WHERE user_id = ? AND gym_id = ?',
    [userId, gymId],
  );

  await clerkClient.users.updateUserMetadata(userId, {
    publicMetadata: { ...meta, gym_invite: null },
  });

  // Nothing pending: either another call linked the account first (its staff row is the answer), or
  // the invitation was withdrawn.
  if (!role) return rows[0] && rows[0].role !== 'member' ? rows[0] : null;

  recordAudit(
    // No HTTP request reaches here from the webhook: give the audit an empty header set
    // (it reads the client address and user agent from it, and threw without one).
    { tenantCtx: { userId, gymId, role: 'admin' }, headers: {} } as any,
    { action: 'link', entityType: 'gym_user', entityId: userId, next: { gym_id: gymId, role } },
  );

  return rows[0];
}
