/**
 * #3926: the one place that decides which locations — physical centers and
 * Online — a Member's Calendar and My Bookings may show, and which one their
 * location filter starts on. Pure; the SQL half is `api/src/api/plan-center-access.ts`
 * (`memberLocationScope()`, `memberLocationOptions()`).
 *
 * The scope is what the Member's current Membership Plans grant, read through
 * `resolveCenterAccess()` (the booking gate's own resolver) over the plans
 * `loadMemberCenterAccessInputs()` reads — running or cancelling-until-end only,
 * so a Draft, a Pending Payment plan or one that ended grants nothing. A Product
 * grants no location in this codebase (no Product carries a center or an Online
 * access), so a one-off or recurring Product makes nothing visible. A Member
 * with no current plan at all keeps the pre-#3926 meaning, no restriction —
 * the booking gate checks no center for them either (#2953's `allCentersScope()`).
 */
import type { EffectiveCenterAccess } from './planCenterAccess';

/** The filter value for every entitled location, and for Online. */
export const ALL_LOCATIONS_FILTER = 'all';
export const ONLINE_LOCATION_FILTER = 'online';

/** `null` = no restriction (a Member with no current plan). */
export type LocationScope = { all: boolean; centerIds: number[]; online: boolean } | null;

export function locationScopeFromAccess(hasPlans: boolean, access: EffectiveCenterAccess): LocationScope {
  if (!hasPlans) return null;
  return {
    all: access.all,
    centerIds: [...access.centerIds].map(Number).sort((a, b) => a - b),
    online: access.online,
  };
}

export function scopeAllowsOnline(scope: LocationScope): boolean {
  return scope == null || scope.online;
}

export function scopeAllowsCenter(scope: LocationScope, centerId: number): boolean {
  return scope == null || scope.all || scope.centerIds.includes(Number(centerId));
}

/** Whether the scope grants any physical location at all. */
export function scopeAllowsPhysical(scope: LocationScope): boolean {
  return scope == null || scope.all || scope.centerIds.length > 0;
}

/** SQL over the calendar-event alias `alias`: the event's location kind. */
function isOnlineEventSql(alias: string): string {
  return `COALESCE(${alias}.location_type, 'physical') = 'online'`;
}

export type LocationFilterSql = { sql: string; params: number[] } | null;

/**
 * The condition an event read appends for the Member's scope and their chosen
 * filter value (`center_id` query parameter): `'all'`, `'online'`, a center id,
 * or absent (`fallbackCenterId`, the app's active center, keeps #478's
 * pre-#3926 behaviour inside the scope). An Online event belongs to no center
 * (#3742), so a center choice never shows one; a physical event tied to no
 * center (#478) stays visible under every physical choice. A choice outside
 * the scope matches nothing. `null` = append nothing.
 */
export function locationFilterSql(
  scope: LocationScope,
  filter: string | undefined,
  fallbackCenterId: number | null,
  alias = 'ce',
): LocationFilterSql {
  const online = isOnlineEventSql(alias);
  const physicalAt = (centerId: number): LocationFilterSql => (scopeAllowsCenter(scope, centerId)
    ? { sql: `(NOT ${online} AND (${alias}.center_id IS NULL OR ${alias}.center_id = ?))`, params: [centerId] }
    : { sql: '1 = 0', params: [] });

  if (filter === ONLINE_LOCATION_FILTER) {
    return scopeAllowsOnline(scope) ? { sql: online, params: [] } : { sql: '1 = 0', params: [] };
  }
  if (filter && filter !== ALL_LOCATIONS_FILTER) {
    const id = Number(filter);
    if (!Number.isInteger(id) || id <= 0) return { sql: '1 = 0', params: [] };
    return physicalAt(id);
  }
  if (!filter && fallbackCenterId != null) {
    // No explicit choice: the app's active center, as before #3926 — but an
    // Online event stays visible to a Member entitled to Online, and the
    // center only when the scope grants it.
    const physical = physicalAt(Number(fallbackCenterId))!;
    if (!scopeAllowsOnline(scope)) return physical;
    return { sql: `(${physical.sql} OR ${online})`, params: physical.params };
  }
  // Every entitled location.
  if (scope == null) return null;
  const parts: string[] = [];
  const params: number[] = [];
  if (scope.online) parts.push(online);
  if (scope.all) parts.push(`NOT ${online}`);
  else if (scope.centerIds.length > 0) {
    parts.push(`(NOT ${online} AND (${alias}.center_id IS NULL OR ${alias}.center_id IN (${scope.centerIds.map(() => '?').join(',')})))`);
    params.push(...scope.centerIds);
  }
  if (parts.length === 0) return { sql: '1 = 0', params: [] };
  return { sql: parts.length === 1 ? parts[0] : `(${parts.join(' OR ')})`, params };
}

export interface LocationOption {
  /** `'online'` or the center id as a string — the value sent as `center_id`. */
  value: string;
  kind: 'online' | 'center';
  center_id: number | null;
  /** The center's name; null for Online (the app words it). */
  name: string | null;
  /** The Member's own location: Online for an Online Member, else their Default Center. */
  is_default: boolean;
}

export interface LocationOptions {
  options: LocationOption[];
  /** `'all'` is offered only when more than one location is. */
  show_all: boolean;
  /** The value the filter starts on; null when no location is entitled. */
  default_value: string | null;
}

/**
 * The filter's options: the entitled physical centers (active, by name) then
 * Online when entitled. `onlineOffered` says whether Online is offered to an
 * unrestricted Member (the gym runs Online events at all). The default is the
 * Member's own location when entitled — Online for an Online Member, else
 * their Default Center — otherwise every location when there are several,
 * otherwise the only one.
 */
export function buildLocationOptions(input: {
  scope: LocationScope;
  activeCenters: { id: number; name: string }[];
  onlineOffered: boolean;
  memberIsOnline: boolean;
  memberDefaultCenterId: number | null;
}): LocationOptions {
  const { scope, memberIsOnline } = input;
  const defaultCenter = input.memberDefaultCenterId == null ? null : Number(input.memberDefaultCenterId);
  const centers = [...input.activeCenters]
    .filter((c) => scopeAllowsCenter(scope, Number(c.id)))
    .sort((a, b) => String(a.name).localeCompare(String(b.name)));
  const options: LocationOption[] = centers.map((c) => ({
    value: String(c.id), kind: 'center', center_id: Number(c.id), name: String(c.name),
    is_default: !memberIsOnline && defaultCenter === Number(c.id),
  }));
  const online = scope == null ? input.onlineOffered : scope.online;
  if (online) {
    options.push({ value: ONLINE_LOCATION_FILTER, kind: 'online', center_id: null, name: null, is_default: memberIsOnline });
  }
  const own = options.find((o) => o.is_default);
  const show_all = options.length > 1;
  const default_value = own ? own.value
    : show_all ? ALL_LOCATIONS_FILTER
    : options[0]?.value ?? null;
  return { options, show_all, default_value };
}
