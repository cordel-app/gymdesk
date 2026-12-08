import { createClerkClient } from '@clerk/backend';
import { listItems, resolveInviteConflict } from '../domain/clerkInviteConflict';
import { pendingInvitationIdsFor, type ClerkInvitationLookup } from '../domain/memberInvitationState';

/**
 * #3964 — the one invitation resend lifecycle, for a Member's Members App
 * invitation and a Staff member's Admin App invitation alike:
 *
 *   1. ask Clerk what it holds for the email (pending invitations, an account);
 *   2. try to revoke every pending invitation;
 *   3. create the replacement — also when a revocation failed (#3964 follow-up): the
 *      failure is reported back as a warning, never a reason to send nothing;
 *   4. answer the new invitation id, or which step failed.
 *
 * What differs between the two is data, passed in: the invitation's metadata
 * and redirect, and whether an email with no pending invitation is still
 * resent to. Persisting the result (`members.invitation_id`,
 * `gym_memberships.invitation_id`) and the HTTP answer stay with each caller.
 *
 * It never throws for a Clerk failure: every outcome is a value, so both
 * callers handle a failed lookup or create the same way. Nothing is revoked
 * unless the lookup succeeded, and nothing is created for an email that
 * already has a Clerk account.
 *
 * A pending invitation that cannot be revoked does not stop the resend (#3964 follow-up,
 * e.g. an invitation another Clerk instance issued): the replacement is
 * created with `ignoreExisting`, so Clerk does not refuse it as a duplicate of
 * the one still live, and `sent` lists the ids left unrevoked so each caller
 * answers with a warning.
 */

// Created on first use, not at import: this module is imported before
// `tenantContext` by `members.ts`, and the client `tenantContext` creates must
// stay the first one the process builds (the API tests swap that client's
// `getUser` to act as a superadmin).
let lazyClient: ReturnType<typeof createClerkClient> | null = null;
const clerk = () => (lazyClient ??= createClerkClient({ secretKey: process.env.CLERK_SECRET_KEY! }));

/**
 * #3964 follow-up: the `warning` a resend route answers when the replacement was
 * sent but a previous invitation could not be revoked. The Admin shows it as a
 * warning toast; the resend itself succeeded.
 */
export const PREVIOUS_INVITATION_NOT_REVOKED = 'previous_invitation_not_revoked' as const;

/** The warning a `sent` result carries, if any. */
export function resendWarning(result: { unrevokedInvitationIds: string[] }): typeof PREVIOUS_INVITATION_NOT_REVOKED | null {
  return result.unrevokedInvitationIds.length > 0 ? PREVIOUS_INVITATION_NOT_REVOKED : null;
}

export interface ResendInvitationParams {
  email: string;
  /** The invitation's `publicMetadata` (Member vs Staff, gym, role…). */
  publicMetadata: Record<string, unknown>;
  /** Where the invitation's link lands; omitted when the deployment configures none. */
  redirectUrl?: string;
  /**
   * `true`: an email Clerk holds no pending invitation for is not resent to
   * (`not_pending`), so the caller can reconcile its stored reference and send
   * the admin to its first-invite action. `false`: a missing, expired or
   * revoked invitation is simply replaced.
   */
  requirePending: boolean;
}

export type ResendInvitationResult =
  /**
   * The replacement exists. `unrevokedInvitationIds` are the previous pending
   * invitations Clerk refused to revoke (#3964 follow-up); empty when every one was.
   */
  | {
      outcome: 'sent';
      invitationId: string;
      revokedInvitationIds: string[];
      unrevokedInvitationIds: string[];
      lookup: ClerkInvitationLookup;
    }
  /** Clerk could not be asked. Nothing was revoked or created. */
  | { outcome: 'lookup_failed' }
  /** The email already has a Clerk account. Nothing was revoked or created. */
  | { outcome: 'account_exists'; lookup: ClerkInvitationLookup }
  /** `requirePending` and Clerk holds no pending invitation. Nothing was created. */
  | { outcome: 'not_pending'; lookup: ClerkInvitationLookup }
  /**
   * The previous invitations ARE revoked and the replacement was refused: the
   * caller must clear its stored invitation reference so a retry starts clean.
   * `conflict`: Clerk answered that an invitation or account already exists.
   */
  | { outcome: 'create_failed'; lookup: ClerkInvitationLookup; conflict: boolean; error: unknown };

// #2183 follow-up: Clerk's list is paged (10 by default) and the email filter is not
// guaranteed, so a tenant with many pending invitations never saw the email's own.
// Walk the pages; the match on email is made by pendingInvitationIdsFor().
export async function listPendingInvitations(email: string) {
  const out: any[] = [];
  const limit = 500;
  for (let offset = 0; offset < 5000; offset += limit) {
    const page = listItems<any>(
      await clerk().invitations.getInvitationList({ status: 'pending', query: email, limit, offset } as any),
    );
    out.push(...page);
    if (page.length < limit) break;
  }
  return out;
}

/**
 * #2680: what Clerk holds for an email — its pending invitations and whether an
 * account exists. Throws when Clerk cannot be asked.
 */
export async function lookupClerkInvitation(email: string): Promise<ClerkInvitationLookup> {
  const [invitations, users] = await Promise.all([
    listPendingInvitations(email),
    clerk().users.getUserList({ emailAddress: [email] }),
  ]);
  return {
    pendingInvitationIds: pendingInvitationIdsFor(email, invitations),
    accountExists: resolveInviteConflict(email, [], listItems(users)).kind === 'account_exists',
  };
}

/** Revokes each invitation; one Clerk no longer has (404) is already gone. */
export async function revokeInvitations(ids: string[]): Promise<void> {
  for (const id of ids) {
    try {
      await clerk().invitations.revokeInvitation(id);
    } catch (err: any) {
      if (err?.status !== 404) throw err;
    }
  }
}

/**
 * #3964 follow-up: revokes each invitation and reports the ones Clerk refused instead of
 * throwing, so the resend can still send its replacement. A 404 counts as
 * revoked (it is already gone).
 */
async function tryRevokeInvitations(ids: string[]): Promise<{ revoked: string[]; unrevoked: string[] }> {
  const revoked: string[] = [];
  const unrevoked: string[] = [];
  for (const id of ids) {
    try {
      await revokeInvitations([id]);
      revoked.push(id);
    } catch (err: any) {
      console.warn('Could not revoke a pending invitation before resending; sending the replacement anyway:', {
        invitationId: id, message: err?.message, status: err?.status,
      });
      unrevoked.push(id);
    }
  }
  return { revoked, unrevoked };
}

/** Clerk's "an invitation or an account already exists for this email". */
function isInvitationConflict(err: any): boolean {
  const msg: string = err?.errors?.[0]?.message || err?.message || '';
  return err?.status === 422 || (err?.status === 400 && /existing|already|pending|duplicate/i.test(msg));
}

export async function resendClerkInvitation(params: ResendInvitationParams): Promise<ResendInvitationResult> {
  const email = params.email.trim();

  let lookup: ClerkInvitationLookup;
  try {
    lookup = await lookupClerkInvitation(email);
  } catch (err: any) {
    console.error('Clerk invitation lookup failed before resending:', { message: err?.message, status: err?.status });
    return { outcome: 'lookup_failed' };
  }

  if (lookup.accountExists) return { outcome: 'account_exists', lookup };
  if (params.requirePending && lookup.pendingInvitationIds.length === 0) return { outcome: 'not_pending', lookup };

  const { revoked, unrevoked } = await tryRevokeInvitations(lookup.pendingInvitationIds);

  try {
    const invitation = await clerk().invitations.createInvitation({
      emailAddress: email,
      publicMetadata: params.publicMetadata,
      ...(params.redirectUrl ? { redirectUrl: params.redirectUrl } : {}),
      // An invitation still live would make Clerk refuse the replacement as a duplicate.
      ...(unrevoked.length > 0 ? { ignoreExisting: true } : {}),
    });
    return {
      outcome: 'sent',
      invitationId: invitation.id,
      revokedInvitationIds: revoked,
      unrevokedInvitationIds: unrevoked,
      lookup,
    };
  } catch (err: any) {
    console.error('Failed to create the replacement invitation:', { message: err?.message, status: err?.status, errors: err?.errors });
    return { outcome: 'create_failed', lookup, conflict: isInvitationConflict(err), error: err };
  }
}
