// #3953 — which App Access actions a saved Staff row's ⋮ menu offers, and the first
// invitation of a Staff record being created.
//
// The state is the API's (`GET /staff/:id/clerk-status`), read when the menu opens, so the
// menu follows the login the record actually has. Saving a record sends nothing: after the
// first Save the creation form stays open and offers `Send Invite` once; from then on the
// invitation is managed from the menu. Every send goes through the recipient confirmation.
//
// Pure — no React, no t(), no fetch.

export type StaffAccessStatus = 'not_enrolled' | 'invited' | 'active' | 'suspended' | 'error';

/** `checking` is the menu's own state while the read is in flight. */
export type StaffAccessMenuState = StaffAccessStatus | 'checking';

export type StaffAccessActionId = 'invite' | 'resend' | 'revoke';

export interface StaffAccessMenu {
  actions: StaffAccessActionId[];
  /** A disabled line shown instead of the actions (`staff.<key>`). */
  noticeKey: string | null;
}

/** Locale keys in the admin `staff` namespace. */
export const STAFF_ACCESS_ACTION_LABEL_KEYS: Record<StaffAccessActionId, string> = {
  invite: 'access_invite',
  resend: 'access_resend',
  revoke: 'access_revoke',
};

export function staffAccessMenu(state: StaffAccessMenuState): StaffAccessMenu {
  switch (state) {
    // No login and no invitation: the record can be invited (a record whose creation flow was
    // left without inviting, or whose access was revoked, would otherwise have no way in).
    case 'not_enrolled': return { actions: ['invite'], noticeKey: null };
    case 'invited': return { actions: ['resend', 'revoke'], noticeKey: null };
    case 'active':
    case 'suspended': return { actions: ['revoke'], noticeKey: null };
    // The login could not be read from Clerk: the link exists, so it can still be re-sent or revoked.
    case 'error': return { actions: ['invite', 'revoke'], noticeKey: null };
    case 'checking': return { actions: [], noticeKey: 'access_status_checking' };
  }
}

const STATUSES: readonly string[] = ['not_enrolled', 'invited', 'active', 'suspended', 'error'];

/**
 * The state before (or without) the read: a record with no linked login needs no read,
 * anything else is checked; a failed read is `error`.
 */
export function initialStaffAccessState(
  row: { gym_membership_id?: number | null },
  read?: { status?: string | null } | null,
): StaffAccessMenuState {
  const s = read?.status;
  if (s && STATUSES.includes(s)) return s as StaffAccessStatus;
  if (read === null) return 'error';
  return row.gym_membership_id ? 'checking' : 'not_enrolled';
}

/** The Staff record the open creation form has already saved, if any. */
export interface CreatedStaff {
  id: number;
  first_name: string;
  last_name: string;
  /** The email as saved, which is what an invitation is sent to. */
  email: string;
  /** Access was granted or an invitation sent from this creation flow. */
  inviteSent: boolean;
}

/** `Send Invite` is offered only after the first Save, and only until it has been sent. */
export function showFirstInvite(created: CreatedStaff | null): boolean {
  return !!created && !created.inviteSent;
}

/** A successful send hides the first-invite action for good; a failed one leaves it for a retry. */
export function afterStaffInviteAttempt(created: CreatedStaff | null, staffId: number, sent: boolean): CreatedStaff | null {
  if (!created || created.id !== staffId) return created;
  return sent ? { ...created, inviteSent: true } : created;
}
