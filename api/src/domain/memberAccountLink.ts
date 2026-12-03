/**
 * #3859 — the Clerk account link: how a Member whose email already has a Clerk
 * account is connected to their Member record.
 *
 * Gymdesk sends no email (the ticket's option 2): staff create the link from the
 * Member's ⋮ menu, copy it and send it themselves. Opening it takes the recipient
 * through Clerk sign-in and then `POST /me/link/account-link` with the secret, where this module
 * decides whether the signed-in account may be linked. Possession of the URL is never
 * enough: the account must hold the Member's current email as a **verified** address.
 *
 * Pure: no database, no Clerk, no clock (expiry is compared in SQL and handed in).
 */
import { createHash, randomBytes } from 'node:crypto';

/** How long a created link stays usable. A declared constant, like the other lead times. */
export const ACCOUNT_LINK_TTL_DAYS = 7;

/** The query parameter the Members App `/link` page reads the secret from. */
export const ACCOUNT_LINK_PARAM = 'account_link';

/** A fresh secret for one link: 32 random bytes, URL-safe. */
export function generateAccountLinkToken(): string {
  return randomBytes(32).toString('base64url');
}

/** What is stored: the SHA-256 (hex) of the secret, never the secret itself. */
export function hashAccountLinkToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

/** A secret as received: a non-empty base64url string of sane length, else null. */
export function parseAccountLinkToken(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const t = value.trim();
  if (t.length < 16 || t.length > 128 || !/^[A-Za-z0-9_-]+$/.test(t)) return null;
  return t;
}

/** The URL staff copy: the Members App `/link` page of the Member's gym, with the secret. */
export function buildAccountLinkUrl(memberAppUrl: string, locale: string, gymId: string, token: string): string {
  const base = memberAppUrl.replace(/\/+$/, '');
  const qs = new URLSearchParams({ gym_id: gymId, [ACCOUNT_LINK_PARAM]: token });
  return `${base}/${locale}/link?${qs.toString()}`;
}

export function normalizeEmail(email: string | null | undefined): string {
  return (email ?? '').trim().toLowerCase();
}

/** The Clerk account's verified email addresses, normalized. */
export function verifiedEmailsOf(user: {
  emailAddresses?: Array<{ emailAddress?: string | null; verification?: { status?: string | null } | null }>;
}): string[] {
  return (user.emailAddresses ?? [])
    .filter((e) => e?.verification?.status === 'verified' && e.emailAddress)
    .map((e) => normalizeEmail(e.emailAddress));
}

export type AccountLinkRefusal =
  /** No link with that secret in this gym. */
  | 'account_link_invalid'
  /** Past its expiry. */
  | 'account_link_expired'
  /** A newer link was created for the Member. */
  | 'account_link_superseded'
  /** Already used, and the Member is not linked to this account. */
  | 'account_link_used'
  /** The Member's email changed after the link was created. */
  | 'account_link_email_changed'
  /** The Member is linked to another Clerk account, or was deleted. */
  | 'account_link_member_unavailable'
  /** The signed-in account does not hold the Member's email as a verified address. */
  | 'account_link_mismatch';

export const ACCOUNT_LINK_REFUSAL_STATUS: Record<AccountLinkRefusal, number> = {
  account_link_invalid: 404,
  account_link_expired: 410,
  account_link_superseded: 410,
  account_link_used: 409,
  account_link_email_changed: 409,
  account_link_member_unavailable: 409,
  account_link_mismatch: 403,
};

export interface AccountLinkRedemptionInput {
  link: {
    email: string;
    expired: boolean;
    superseded: boolean;
    used: boolean;
  } | null;
  member: {
    email: string | null;
    clerk_user_id: string | null;
    deleted: boolean;
  } | null;
  callerUserId: string;
  callerVerifiedEmails: string[];
}

/**
 * Whether the signed-in account may redeem the link. `already_linked` is the
 * idempotent answer for a retry: the Member is already this account's.
 */
export function judgeAccountLinkRedemption(
  input: AccountLinkRedemptionInput,
): { ok: true; already_linked: boolean } | { ok: false; refusal: AccountLinkRefusal } {
  const { link, member } = input;
  if (!link) return { ok: false, refusal: 'account_link_invalid' };
  if (!member || member.deleted) return { ok: false, refusal: 'account_link_member_unavailable' };
  // A retry after a successful link, by the same account, succeeds whatever the link's state.
  if (member.clerk_user_id && member.clerk_user_id === input.callerUserId) return { ok: true, already_linked: true };
  if (link.used) return { ok: false, refusal: 'account_link_used' };
  if (member.clerk_user_id) return { ok: false, refusal: 'account_link_member_unavailable' };
  if (link.superseded) return { ok: false, refusal: 'account_link_superseded' };
  if (link.expired) return { ok: false, refusal: 'account_link_expired' };
  const linkEmail = normalizeEmail(link.email);
  if (normalizeEmail(member.email) !== linkEmail) return { ok: false, refusal: 'account_link_email_changed' };
  if (!input.callerVerifiedEmails.includes(linkEmail)) return { ok: false, refusal: 'account_link_mismatch' };
  return { ok: true, already_linked: false };
}
