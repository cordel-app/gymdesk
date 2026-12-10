/**
 * #4291: a superadmin's **Member mode** in the Members App.
 *
 * A superadmin who is also a Member of a gym (their Clerk account is the
 * `members.clerk_user_id` of a live row there) opens the Members App in Support
 * Mode, acting as nobody. Member mode lets them act as that Member instead,
 * without impersonating anyone: the request carries `x-member-mode: self`, and
 * `tenantContext` resolves it to exactly what a plain member gets — the
 * `member` role, `isSuperadmin: false`, the member found through the
 * authenticated Clerk user. The header names no member, so a client can choose
 * only between "my own linked member" and Support Mode.
 *
 * This module is the one place that decides whether a request asks for it and
 * what a refusal says; `tenantContext` is the one place that applies it.
 */

/** The request header that asks for Member mode. */
export const MEMBER_MODE_HEADER = 'x-member-mode';

/** The one value that header accepts. */
export const MEMBER_MODE_SELF = 'self';

/** The refusal's code, read by the Members App to keep the user in Support Mode. */
export const MEMBER_MODE_UNAVAILABLE_CODE = 'member_mode_unavailable';

/**
 * Whether a request asks for Member mode. Any other value (absent, blank, a
 * member id) is not a request for it, so the header can never name a member.
 */
export function isMemberModeRequest(value: unknown): boolean {
  const raw = Array.isArray(value) ? value[0] : value;
  return typeof raw === 'string' && raw.trim().toLowerCase() === MEMBER_MODE_SELF;
}

/**
 * The 403 body for a superadmin who asked for Member mode and is not linked to
 * a live Member of the gym — the same rule as any account with no member there.
 */
export function memberModeUnavailableBody() {
  return {
    error: 'Your account is not linked to a member of this gym',
    code: MEMBER_MODE_UNAVAILABLE_CODE,
  };
}
