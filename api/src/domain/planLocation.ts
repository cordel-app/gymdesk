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
/** #3884: the creation form's other location type — a physical plan whose centers are chosen beside it. */
export const PHYSICAL_LOCATION = 'physical';

/** #3884: the center applicability a physical plan may be created with. */
export const PHYSICAL_CENTER_ACCESS_MODES = ['all_centers', 'member_default_center', 'specific_centers'] as const;
export type PhysicalCenterAccessMode = (typeof PHYSICAL_CENTER_ACCESS_MODES)[number];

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

export type PlanCreationLocation =
  | { kind: 'default' }
  | { kind: 'online' }
  | { kind: 'physical'; mode: PhysicalCenterAccessMode; centerIds: number[] }
  | { kind: 'error'; code?: 'specific_centers_required'; error: string };

function positiveIntegers(raw: unknown): number[] | null {
  if (!Array.isArray(raw)) return null;
  const ids: number[] = [];
  for (const v of raw) {
    const n = typeof v === 'number' ? v : typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : NaN;
    if (!Number.isInteger(n) || n <= 0) return null;
    if (!ids.includes(n)) ids.push(n);
  }
  return ids;
}

/**
 * #3884: the location a plan is created with, judged in one place. The location
 * type is `'online'` or `'physical'`; a physical plan names its center
 * applicability (`center_access_mode`, one of the three physical modes, else
 * `all_centers`) and, for Specific centers, at least one center
 * (`center_ids`) — an empty selection is refused, never saved. #3744's single
 * Center id is still read, as Specific centers with that one Center. Absent
 * keeps the default (specific centers, none named).
 */
export function parsePlanCreationLocation(body: {
  location?: unknown; center_access_mode?: unknown; center_ids?: unknown;
}): PlanCreationLocation {
  const raw = body.location;
  if (raw === PHYSICAL_LOCATION) {
    const modeRaw = body.center_access_mode ?? 'all_centers';
    if (!(PHYSICAL_CENTER_ACCESS_MODES as readonly unknown[]).includes(modeRaw)) {
      return { kind: 'error', error: `center_access_mode must be one of: ${PHYSICAL_CENTER_ACCESS_MODES.join(', ')}` };
    }
    const mode = modeRaw as PhysicalCenterAccessMode;
    if (mode !== 'specific_centers') return { kind: 'physical', mode, centerIds: [] };
    const ids = positiveIntegers(body.center_ids ?? []);
    if (ids === null) return { kind: 'error', error: 'center_ids must be an array of center ids' };
    if (ids.length === 0) {
      return { kind: 'error', code: 'specific_centers_required', error: 'Select at least one center for a plan at specific centers' };
    }
    return { kind: 'physical', mode, centerIds: ids };
  }
  const legacy = parsePlanLocationInput(raw);
  if (legacy.kind === 'absent') return { kind: 'default' };
  if (legacy.kind === 'online') return { kind: 'online' };
  if (legacy.kind === 'center') return { kind: 'physical', mode: 'specific_centers', centerIds: [legacy.centerId] };
  return { kind: 'error', error: "location must be 'online', 'physical' or a center id" };
}

/**
 * #3884: whether a Centers edit leaves a Specific centers plan with no center.
 * Refused, unless the plan already holds exactly that legacy configuration
 * (specific centers, no rows, no On-line — read as unrestricted by
 * `resolveCenterAccess()`), which keeps its saved meaning.
 */
export function emptySpecificCentersRefused(args: {
  nextMode: PlanCenterAccessMode;
  nextCenterCount: number;
  nextOnline: boolean;
  currentMode: PlanCenterAccessMode | string | null | undefined;
  currentCenterCount: number;
  currentOnline: boolean;
}): boolean {
  if (args.nextMode !== 'specific_centers' || args.nextCenterCount > 0 || args.nextOnline) return false;
  const alreadyLegacyEmpty = (args.currentMode ?? 'specific_centers') === 'specific_centers'
    && args.currentCenterCount === 0 && !args.currentOnline;
  return !alreadyLegacyEmpty;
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
