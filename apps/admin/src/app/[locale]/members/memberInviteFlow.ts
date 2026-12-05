// #3954 — the first Members App invitation of a Member being created, and the
// recipient confirmation every invitation send goes through.
//
// Saving a new Member sends nothing. After the first Save the Add Member form
// stays open in a post-save state that offers `Send Invite` once; the ⋮ menu's
// Invite / Resend stay the way to manage the invitation afterwards. Whichever
// entry point is used, nothing is sent before the admin has confirmed the
// Member and the exact saved email the invitation goes to.
//
// Pure — no React, no t(), no fetch.

/** The Member the open Add form has already created, if any. */
export interface CreatedMember {
  id: number;
  name: string;
  /** The email as saved, which is what an invitation is sent to. */
  email: string;
  /** The first invitation was sent from this creation flow. */
  inviteSent: boolean;
}

/** `Send Invite` is offered only after the first Save, and only until it has been sent. */
export function showSendInvite(created: CreatedMember | null): boolean {
  return !!created && !created.inviteSent;
}

/** The Add form's primary action: create the Member first, save changes to them afterwards. */
export function creationSaveMode(created: CreatedMember | null): 'create' | 'update' {
  return created ? 'update' : 'create';
}

/** A successful send hides the first-invite action for good; a failed one leaves it for a retry. */
export function afterInviteAttempt(created: CreatedMember | null, memberId: number, sent: boolean): CreatedMember | null {
  if (!created || created.id !== memberId) return created;
  return sent ? { ...created, inviteSent: true } : created;
}

export type InviteKind = 'invite' | 'resend';

/** An invitation waiting for the admin's confirmation. */
export interface PendingInvite {
  kind: InviteKind;
  memberId: number;
  name: string;
  /** The Member's currently saved email. */
  email: string;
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
