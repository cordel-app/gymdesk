/**
 * #3744 stage 1: a Membership Plan's location — a physical Center or Online.
 *
 * It is not a new column: the location is the plan's center access (#2383,
 * #2420) seen from the create form and the Plans table, so there is one source
 * of truth. A plan created at a physical Center is `specific_centers` with that
 * one Center; an Online plan is the `online` mode. Pure; the SQL half is
 * `api/src/api/membership-plans.ts`.
 */
import type { PlanCenterAccessMode } from './planCenterAccess';

export const ONLINE_LOCATION = 'online';

export type PlanLocationInput =
  | { kind: 'absent' }
  | { kind: 'online' }
  | { kind: 'center'; centerId: number }
  | { kind: 'error'; error: string };

/** `location` on `POST /membership-plans`: `'online'` or a Center id. Absent keeps the default. */
export function parsePlanLocationInput(raw: unknown): PlanLocationInput {
  if (raw === undefined || raw === null || raw === '') return { kind: 'absent' };
  if (raw === ONLINE_LOCATION) return { kind: 'online' };
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' && /^\d+$/.test(raw) ? Number(raw) : NaN;
  if (Number.isInteger(n) && n > 0) return { kind: 'center', centerId: n };
  return { kind: 'error', error: "location must be 'online' or a center id" };
}

export function isOnlineLocationMode(mode: string | null | undefined): boolean {
  return mode === 'online';
}

/**
 * Whether a plan's center access may move from `current` to `next`. An Online
 * plan stays Online; a physical plan may move between physical configurations
 * but never to Online. `null` = allowed.
 */
export function planLocationChangeError(
  current: PlanCenterAccessMode | string | null | undefined,
  next: PlanCenterAccessMode,
): { code: 'plan_location_online_locked' | 'plan_location_physical_only'; error: string } | null {
  const wasOnline = isOnlineLocationMode(current);
  const isOnline = isOnlineLocationMode(next);
  if (wasOnline && !isOnline) {
    return { code: 'plan_location_online_locked', error: 'The location of an Online plan cannot be changed' };
  }
  if (!wasOnline && isOnline) {
    return { code: 'plan_location_physical_only', error: 'A plan at a physical center cannot be changed to Online' };
  }
  return null;
}

export type PlanLocationFilter =
  | { kind: 'none' }
  | { kind: 'online' }
  | { kind: 'center'; centerId: number }
  | { kind: 'error'; error: string };

/** `?location=` on `GET /membership-plans`. */
export function parsePlanLocationFilter(raw: unknown): PlanLocationFilter {
  if (raw === undefined || raw === '') return { kind: 'none' };
  const parsed = parsePlanLocationInput(raw);
  if (parsed.kind === 'online' || parsed.kind === 'center' || parsed.kind === 'error') return parsed;
  return { kind: 'none' };
}

/**
 * The WHERE fragment for a location filter over `membership_plans mp`. A plan
 * is at a Center when it names it or spans every Center (All Centers, or a
 * legacy specific plan with no rows and no On-line, which `resolveCenterAccess()`
 * reads as unrestricted) — and the Center is one of the plan's gym. A Member's-default-center plan names no Center and is
 * not matched. Online matches the `online` mode and a legacy plan that combined
 * On-line with centers.
 */
export function planLocationFilterSql(filter: PlanLocationFilter): { sql: string; params: number[] } | null {
  if (filter.kind === 'online') {
    return { sql: `(mp.center_access_mode = 'online' OR (mp.center_access_mode = 'specific_centers' AND mp.online_access = 1))`, params: [] };
  }
  if (filter.kind === 'center') {
    return {
      sql: `EXISTS (SELECT 1 FROM centers fc WHERE fc.id = ? AND fc.gym_id = mp.gym_id)
            AND (mp.center_access_mode = 'all_centers'
             OR (mp.center_access_mode = 'specific_centers' AND (
                   EXISTS (SELECT 1 FROM membership_plan_centers f
                           WHERE f.membership_plan_id = mp.id AND f.gym_id = mp.gym_id AND f.center_id = ?)
                   OR (mp.online_access = 0 AND NOT EXISTS (SELECT 1 FROM membership_plan_centers f2
                           WHERE f2.membership_plan_id = mp.id AND f2.gym_id = mp.gym_id)))))`,
      params: [filter.centerId, filter.centerId],
    };
  }
  return null;
}
