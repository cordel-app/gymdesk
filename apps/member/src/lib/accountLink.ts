// #3859 — the Clerk account link on the Members App `/link` page.
//
// Staff create the link for a Member whose email already has a Clerk account; the page
// reads its secret from the URL, takes the person through Clerk sign-in, and posts it to
// `POST /me/link/account-link`, which decides everything. This module only says where the secret is,
// where sign-in sends the person back to, and which `link.*` locale key words the API's
// refusal. Pure: no React, no `t()`.

export const ACCOUNT_LINK_PARAM = 'account_link';

export function accountLinkToken(search: URLSearchParams): string | null {
  const v = search.get(ACCOUNT_LINK_PARAM);
  return v && v.trim() ? v.trim() : null;
}

/** Clerk's sign-in page, returning to this same URL once the session exists. */
export function accountLinkSignInPath(locale: string, currentHref: string): string {
  return `/${locale}/sign-in?redirect_url=${encodeURIComponent(currentHref)}`;
}

const REFUSAL_KEYS: Record<string, string> = {
  account_link_invalid: 'account_link_invalid',
  account_link_expired: 'account_link_expired',
  account_link_superseded: 'account_link_superseded',
  account_link_used: 'account_link_used',
  account_link_email_changed: 'account_link_email_changed',
  account_link_member_unavailable: 'account_link_member_unavailable',
  account_link_mismatch: 'account_link_mismatch',
  clerk_account_linked_elsewhere: 'account_link_linked_elsewhere',
  staff_login: 'account_link_staff',
};

/** Refusals another signed-in account could get past. */
const ANOTHER_ACCOUNT = new Set(['account_link_mismatch', 'clerk_account_linked_elsewhere', 'staff_login']);

export interface AccountLinkFailure {
  /** Key under the `link` namespace. */
  messageKey: string;
  /** Offer to sign out and open the same link with another account. */
  offerAnotherAccount: boolean;
  /** Offer to try again (the API could not answer). */
  offerRetry: boolean;
}

export function accountLinkFailure(code: string | undefined): AccountLinkFailure {
  if (code && REFUSAL_KEYS[code]) {
    return { messageKey: REFUSAL_KEYS[code], offerAnotherAccount: ANOTHER_ACCOUNT.has(code), offerRetry: false };
  }
  return { messageKey: 'error_generic', offerAnotherAccount: false, offerRetry: true };
}
