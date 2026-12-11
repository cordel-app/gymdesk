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
 * #4328: how the probe answer of an "enter Member mode" request is read. Only a
 * successful answer carrying the linked member (the server ran the Member mode
 * check and returned that member's profile) enters the mode; the refusal as not
 * linked keeps Support Mode as `unavailable`; every other answer — any other
 * 403 (a revoked access included), a 503 maintenance, 401, 429, a server error
 * or no answer at all — enters nothing.
 */
export function enterMemberModeOutcome(status: number | null, body: unknown): EnterMemberModeOutcome {
  if (status === null) return 'error';
  if (isMemberModeUnavailable(status, body)) return 'unavailable';
  if (status >= 200 && status < 300 && confirmsLinkedMember(body)) return 'entered';
  return 'error';
}

/** Whether a successful answer names a member (the profile the server resolved). */
function confirmsLinkedMember(body: unknown): boolean {
  if (typeof body !== 'object' || body === null) return false;
  const id = (body as { id?: unknown }).id;
  return typeof id === 'number' && Number.isInteger(id) && id > 0;
}

/**
 * #4328: the Support bar's Member mode eligibility, read from
 * `GET /me/member-mode/eligibility`. `true` only for a successful answer saying
 * eligible; `false` for one saying not; `null` (cannot be determined) for
 * anything else. The button is enabled only for `true`.
 */
export function readMemberModeEligibility(status: number | null, body: unknown): boolean | null {
  if (status !== 200 || typeof body !== 'object' || body === null) return null;
  const eligible = (body as { eligible?: unknown }).eligible;
  return typeof eligible === 'boolean' ? eligible : null;
}

/** Whether the Member mode button may be pressed. */
export function memberModeButtonEnabled(eligibility: boolean | null, switching: boolean): boolean {
  return eligibility === true && !switching;
}
