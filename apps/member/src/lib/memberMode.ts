import { useSyncExternalStore } from 'react';

/**
 * #4291: a superadmin's **Member mode** — acting as their own linked Member of
 * the selected gym instead of Support Mode, without impersonating anyone.
 *
 * The API decides who that member is (`x-member-mode: self` names nobody; the
 * member is the one linked to the signed-in Clerk account, else a 403
 * `member_mode_unavailable`). This module only remembers that the superadmin
 * asked for it, and remembers it **in memory, never in storage**: a reload, a
 * new tab or a fresh app entry starts in Support Mode again, as the ticket
 * requires. Impersonation, when active, always wins over it.
 */

export const MEMBER_MODE_HEADER = 'x-member-mode';
export const MEMBER_MODE_SELF = 'self';
export const MEMBER_MODE_UNAVAILABLE_CODE = 'member_mode_unavailable';

let active = false;
const listeners = new Set<() => void>();

export function isMemberModeActive(): boolean {
  return active;
}

export function setMemberModeActive(next: boolean): void {
  if (active === next) return;
  active = next;
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** The current Member mode flag, re-rendering on change. False on the server. */
export function useMemberModeActive(): boolean {
  return useSyncExternalStore(subscribe, isMemberModeActive, () => false);
}

/**
 * Adds the Member mode header to a request's headers when the mode is on and
 * the request carries no impersonation (impersonation is a different identity
 * and always takes precedence).
 */
export function withMemberModeHeader(headers: Record<string, string>, memberMode = active): Record<string, string> {
  if (memberMode && !headers['x-impersonate-as']) headers[MEMBER_MODE_HEADER] = MEMBER_MODE_SELF;
  return headers;
}

/** Whether a refusal is the API saying this account has no linked member here. */
export function isMemberModeUnavailable(status: number, body: unknown): boolean {
  return status === 403
    && typeof body === 'object' && body !== null
    && (body as { code?: unknown }).code === MEMBER_MODE_UNAVAILABLE_CODE;
}

/** Support Mode: a superadmin acting as nobody (neither impersonating nor in Member mode). */
export function isSupportMode(opts: { isSuperadmin: boolean; impersonating: boolean; memberMode: boolean }): boolean {
  return opts.isSuperadmin && !opts.impersonating && !opts.memberMode;
}

export type EnterMemberModeOutcome = 'entered' | 'unavailable' | 'error';

/**
 * How the probe answer of an "enter Member mode" request is read: refused as
 * not linked keeps Support Mode; any other answer the API gave about the member
 * (their profile, a revoked access, a gym in maintenance) is the member's own
 * experience, so the mode is entered and the app shows it as for any member;
 * a server error or no answer at all enters nothing.
 */
export function enterMemberModeOutcome(status: number | null, body: unknown): EnterMemberModeOutcome {
  if (status === null || status >= 500 || status === 401 || status === 429) return 'error';
  if (isMemberModeUnavailable(status, body)) return 'unavailable';
  if (status >= 200 && status < 300) return 'entered';
  if (status === 403 || status === 503) return 'entered';
  return 'error';
}
