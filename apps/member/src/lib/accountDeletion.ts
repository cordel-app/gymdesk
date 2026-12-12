/**
 * #4342 — the Members App half of deleting one's own account (App Store
 * guideline 5.1.1(v)). Pure: no React, no `t()`; the API's `DELETE /me/account`
 * decides whether the login may be deleted, this module only decides what the
 * page offers and which locale key explains an answer.
 */

export const ACCOUNT_DELETION_PATH = '/me/account';

/**
 * The section is offered to the member themselves only: never to a superadmin
 * impersonating them or browsing in Support mode (the API refuses both too).
 */
export function offersAccountDeletion(opts: { isImpersonating: boolean; supportMode: boolean }): boolean {
  return !opts.isImpersonating && !opts.supportMode;
}

/** The typed word matches the localized one, ignoring case and surrounding spaces. */
export function isDeletionConfirmed(typed: string, word: string): boolean {
  return typed.trim().toLocaleLowerCase() === word.trim().toLocaleLowerCase() && word.trim() !== '';
}

/** The locale key under `profile.` explaining a failed deletion. */
export function accountDeletionErrorKey(err: { status?: number; code?: string } | null | undefined): string {
  if (err?.code === 'staff_login') return 'delete_account_error_staff';
  return 'delete_account_error';
}
