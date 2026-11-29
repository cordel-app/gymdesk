/**
 * #3562: Send Mass Communication — which Members a bulk `staff_message` (#1390)
 * reaches. Pure: the I/O half is `api/src/api/mass-communications.ts`.
 *
 * A send names one or more **scopes** and reaches the union of their Members, each
 * once:
 *  - `all_members` — every Member of the gym whose Access Rights are Granted;
 *  - `all_centers` — Granted Members whose live plans give them at least one active
 *    physical center of the gym;
 *  - `online` — Granted Members whose live plans give them the On-line pseudo-center
 *    (`resolveCenterAccess().online`, #2406/#2420);
 *  - `center_ids` — Granted Members whose live plans give them that center.
 *
 * Since #3619 the scopes are mutually exclusive where they overlap: `all_members`
 * stands alone, and `all_centers` is never combined with `center_ids` (the picker's
 * All centers / Specific centers pair). `online` combines with either center choice.
 *
 * "Granted" is `deriveAccessRights()` answering `granted` (#1238): a revoked Member
 * and one To be Reviewed are both left out. Center access is `resolveCenterAccess()`
 * over the Member's live plans (#2383) — the booking gate's own rule — and a Member
 * holding no live plan has access to no center.
 */
import { centerAllowed, type EffectiveCenterAccess } from './planCenterAccess';

export interface MassCommunicationScopes {
  all_members: boolean;
  all_centers: boolean;
  online: boolean;
  center_ids: number[];
}

export type ScopesParse =
  | { ok: true; scopes: MassCommunicationScopes }
  | { ok: false; error: string };

/**
 * Judges a request's `scopes`. At least one scope; center ids are positive integers,
 * deduplicated; `all_members` with any other scope, or `all_centers` with `center_ids`,
 * is a 400 (#3619) rather than a silent widening.
 */
export function parseMassCommunicationScopes(raw: unknown): ScopesParse {
  if (raw == null || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'scopes is required' };
  }
  const s = raw as Record<string, unknown>;
  for (const key of ['all_members', 'all_centers', 'online'] as const) {
    if (s[key] !== undefined && typeof s[key] !== 'boolean') {
      return { ok: false, error: `scopes.${key} must be a boolean` };
    }
  }
  const rawIds = s.center_ids ?? [];
  if (!Array.isArray(rawIds)) return { ok: false, error: 'scopes.center_ids must be an array' };
  const ids: number[] = [];
  for (const v of rawIds) {
    const n = typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : v;
    if (typeof n !== 'number' || !Number.isInteger(n) || n <= 0) {
      return { ok: false, error: 'scopes.center_ids must be positive integers' };
    }
    if (!ids.includes(n)) ids.push(n);
  }
  const scopes: MassCommunicationScopes = {
    all_members: s.all_members === true,
    all_centers: s.all_centers === true,
    online: s.online === true,
    center_ids: ids.sort((a, b) => a - b),
  };
  if (!scopes.all_members && !scopes.all_centers && !scopes.online && scopes.center_ids.length === 0) {
    return { ok: false, error: 'select at least one recipient scope' };
  }
  if (scopes.all_members && (scopes.all_centers || scopes.online || scopes.center_ids.length > 0)) {
    return { ok: false, error: 'scopes.all_members cannot be combined with another scope' };
  }
  if (scopes.all_centers && scopes.center_ids.length > 0) {
    return { ok: false, error: 'scopes.all_centers cannot be combined with scopes.center_ids' };
  }
  return { ok: true, scopes };
}

/** Whether any scope needs a Member's center access (`all_members` alone does not). */
export function scopesNeedCenterAccess(scopes: MassCommunicationScopes): boolean {
  return !scopes.all_members && (scopes.all_centers || scopes.online || scopes.center_ids.length > 0);
}

/**
 * Whether one Granted Member falls in the selected scopes. `access` is `null` for a
 * Member with no live plan (no center access at all); `activeCenterIds` are the gym's
 * active, non-deleted physical centers.
 */
export function memberInScopes(
  scopes: MassCommunicationScopes,
  access: EffectiveCenterAccess | null,
  activeCenterIds: readonly number[],
): boolean {
  if (scopes.all_members) return true;
  if (!access) return false;
  if (scopes.online && access.online) return true;
  if (scopes.all_centers && activeCenterIds.some((id) => centerAllowed(access, id))) return true;
  return scopes.center_ids.some((id) => centerAllowed(access, id));
}

/** A send key the client generated once per compose: 8–64 URL-safe characters. */
export function parseSendKey(raw: unknown): string | null {
  return typeof raw === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(raw) ? raw : null;
}
