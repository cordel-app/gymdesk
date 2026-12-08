/**
 * #1234 — the Clerk Status and Clerk Invitation lines of a Member's account.
 *
 * Pure: it picks the locale key and the date, and resolves no `t()`. The two
 * lines answer different questions and neither reads membership, payment or
 * eligibility: Status is whether a Clerk account is linked (`enrolled`), and
 * Invitation is whether one is pending. Dates are stored history, so a missing
 * one (a member who linked before the column existed) renders the line without
 * a date rather than inventing one.
 */
import { DEFAULT_GYM_FORMAT, formatGymDate, formatGymDateTime, type GymFormatSettings } from './gymFormat';

export interface ClerkAccountFields {
  clerk_user_id?: string | null;
  enrolled?: boolean;
  has_pending_invitation?: boolean;
  /** #2183: an unlinked member whose email already has a Clerk account. */
  account_exists?: boolean;
  /** #1574: a reusable payment token is stored (the boolean only, never the token). */
  has_payment_token?: boolean;
  /** #4127: both the token and the MONEI sequence id are stored (off-session charges possible). */
  recurring_payments_enabled?: boolean;
  invited_at?: string | null;
  enrolled_at?: string | null;
  /** #3859: when staff last created a Clerk account link for the member. */
  account_link_created_at?: string | null;
  /** #3859: when a Clerk account link last linked the member. */
  account_link_used_at?: string | null;
  /** #2680: the reconciled Members App invitation state (`not_invited`, `invitation_pending`, …). */
  invitation_state?: string | null;
}

export interface ClerkAccountLine {
  /** Locale key under the caller's namespace. */
  key: string;
  /** Pre-formatted date to interpolate as `{date}`, or null when the key takes none. */
  date: string | null;
}

// #1246: the date is the gym's own (`date_format`, in the gym time zone); `locale`
// stays in the signature for callers and is no longer a formatting input.
export function formatClerkDate(
  value: string | null | undefined,
  _locale: string,
  settings: GymFormatSettings = DEFAULT_GYM_FORMAT,
): string | null {
  if (!value) return null;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  return formatGymDate(d, settings);
}

export function clerkStatusLine(f: ClerkAccountFields, locale: string, settings: GymFormatSettings = DEFAULT_GYM_FORMAT): ClerkAccountLine {
  const enrolled = f.enrolled ?? !!f.clerk_user_id;
  // #2183: an existing unlinked Clerk account is a fact about the link, not the invitation.
  if (!enrolled) return { key: f.account_exists ? 'clerk_status_account_exists' : 'clerk_status_not_enrolled', date: null };
  const date = formatClerkDate(f.enrolled_at, locale, settings);
  return { key: date ? 'clerk_status_enrolled_on' : 'clerk_status_enrolled', date };
}

export function clerkInvitationLine(f: ClerkAccountFields, locale: string, settings: GymFormatSettings = DEFAULT_GYM_FORMAT): ClerkAccountLine {
  // #1326: `invitation_id` is cleared when an invitation is accepted or revoked, so
  // "no pending invitation" alone read "None" for a member who *was* invited. The
  // stored `invited_at` is history (#1234) and tells those apart from never invited:
  // pending = the invitation id; accepted = not pending, enrolled, was invited;
  // cancelled = not pending, not enrolled, was invited; none = never invited.
  if (f.has_pending_invitation) {
    const date = formatClerkDate(f.invited_at, locale, settings);
    return { key: date ? 'clerk_invitation_invited_on' : 'clerk_invitation_invited', date };
  }
  // #2183: an unlinked member whose email already has a Clerk account was invited (or
  // registered) outside Gymdesk; the refused invite marks them Invited (owner, 2026-11-08), never "None".
  // #3859: an account link staff created is its own state, never a Clerk invitation;
  // it reads with its date and time, and once used, as the account link completing.
  if (!(f.enrolled ?? !!f.clerk_user_id) && f.account_exists && f.account_link_created_at) {
    const d = new Date(f.account_link_created_at);
    const date = Number.isNaN(d.getTime()) ? null : formatGymDateTime(d, settings);
    return { key: date ? 'clerk_invitation_account_link_created_on' : 'clerk_invitation_account_link_created', date };
  }
  if ((f.enrolled ?? !!f.clerk_user_id) && f.account_link_used_at) {
    const date = formatClerkDate(f.account_link_used_at, locale, settings);
    return { key: date ? 'clerk_invitation_account_link_completed_on' : 'clerk_invitation_account_link_completed', date };
  }
  if (!(f.enrolled ?? !!f.clerk_user_id) && f.account_exists) {
    const date = formatClerkDate(f.invited_at, locale, settings);
    return { key: date ? 'clerk_invitation_invited_on' : 'clerk_invitation_invited', date };
  }
  if (f.invited_at) {
    const enrolled = f.enrolled ?? !!f.clerk_user_id;
    if (enrolled) {
      const date = formatClerkDate(f.enrolled_at, locale, settings);
      return { key: date ? 'clerk_invitation_accepted_on' : 'clerk_invitation_accepted', date };
    }
    return { key: 'clerk_invitation_cancelled', date: null };
  }
  return { key: 'clerk_invitation_none', date: null };
}
