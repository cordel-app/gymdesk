/**
 * #4342 — a Member deletes their own Members App account (App Store guideline
 * 5.1.1(v)). This module is the one place that decides whether the caller may.
 *
 * The account is the Clerk **login** the member signed in with, so deleting it
 * covers every gym where that login is a live member. It is refused when the
 * login is not only a member's:
 *
 * - `impersonating` — a superadmin acting as the member must not delete the
 *   member's own login;
 * - `staff_login` — the login also holds a staff profile in some gym (one
 *   person may be both, see member-and-staff.test.ts), or is a platform
 *   superadmin: that login is a work account the gym administers, so the app
 *   sends the person to the gym instead of deleting it.
 *
 * Payments, invoices and fiscal records are kept for their legal retention
 * period: the member rows are soft-deleted, never removed.
 */

export type AccountDeletionRefusal = 'impersonating' | 'staff_login';

export interface AccountDeletionInput {
  impersonating: boolean;
  isSuperadmin: boolean;
  staffGymCount: number;
}

export function accountDeletionRefusal(i: AccountDeletionInput): AccountDeletionRefusal | null {
  if (i.impersonating) return 'impersonating';
  if (i.isSuperadmin || i.staffGymCount > 0) return 'staff_login';
  return null;
}

export const ACCOUNT_DELETION_REFUSAL_MESSAGES: Record<AccountDeletionRefusal, string> = {
  impersonating: 'An account cannot be deleted while impersonating a member',
  staff_login: 'This login is also used to manage a gym, so it cannot be deleted from the Members App. Contact your gym.',
};
