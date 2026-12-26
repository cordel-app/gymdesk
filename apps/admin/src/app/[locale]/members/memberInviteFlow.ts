// #3954 — the first Members App invitation of a Member being created, and the
// recipient confirmation every invitation send goes through.
//
// Saving a new Member sends nothing. Since #3980 the Save closes the Add Member
// form and opens the new Member's Profile in Edit mode, whose Account section
// offers `Send Invite` while the Member has not been invited (in both modes);
// the ⋮ menu's Invite / Resend stay the way to manage it afterwards. Whichever
// entry point is used, nothing is sent before the admin has confirmed the
// Member and the exact saved email the invitation goes to.
//
// Pure — no React, no t(), no fetch.

/**
 * #3980 — the Profile's `Send Invite`, offered in both its Read Only and Edit modes
 * while the Member has not been invited yet. The state is the API's reconciled
 * `invitation_state` (`GET /members/:id/clerk-status`, #2680); anything else —
 * pending, linked, an existing account, a failed or unfinished read — offers none.
 */
export function showProfileSendInvite(invitationState: string | null | undefined): boolean {
  return invitationState === 'not_invited';
}

export type InviteKind = 'invite' | 'resend';

/** An invitation waiting for the admin's confirmation. */
export interface PendingInvite {
  kind: InviteKind;
  memberId: number;
  name: string;
  /** The Member's currently saved email. */
  email: string;
  /** #4788 — the record holds data its recipient would see, so the address deserves a second look. */
  showsPersonalData: boolean;
}

/** The route each kind sends through — the existing Members App invitation flow. */
export function inviteRequestPath(invite: Pick<PendingInvite, 'kind' | 'memberId'>): string {
  return `/members/${invite.memberId}/${invite.kind === 'resend' ? 'reinvite' : 'invite'}`;
}

/** Locale keys (`members.<key>`) of the confirmation, decided before `t()` is called. */
export function inviteConfirmationKeys(kind: InviteKind): { title: string; message: string; confirm: string; toast: string } {
  return kind === 'resend'
    ? { title: 'invite_confirm_resend_title', message: 'invite_confirm_resend_message', confirm: 'invite_confirm_resend_action', toast: 'toast_reinvited' }
    : { title: 'invite_confirm_title', message: 'invite_confirm_message', confirm: 'invite_confirm_action', toast: 'toast_invited' };
}
