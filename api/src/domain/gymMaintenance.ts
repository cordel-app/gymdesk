/**
 * #3614 — a gym in **Maintenance** cannot be used from the Admin App or the
 * Members App until a superadmin changes its status back by hand.
 *
 * This module is the one place that decides it (pure: no database, no clock):
 * the statuses a gym may be given, how a request's expected end date-and-time is
 * judged, who is let through while a gym is in Maintenance, and the `503` body
 * every refused request is answered with. `tenantContext` enforces it on every
 * tenant-scoped request; the two apps only recognise the answer and draw the
 * maintenance screen.
 *
 * The expected end (`gyms.maintenance_until`, UTC) is information for the people
 * who are kept out and nothing else: reaching it changes nothing, because only an
 * administrator ends a Maintenance (no sweep, no automatic return to Active).
 */

/** The statuses a gym may be given by an edit (`deleted` is the soft delete's own). */
export const GYM_WRITABLE_STATUSES = ['active', 'inactive', 'maintenance'] as const;
export type GymWritableStatus = (typeof GYM_WRITABLE_STATUSES)[number];

export const GYM_MAINTENANCE_STATUS = 'maintenance';
export const GYM_MAINTENANCE_CODE = 'gym_maintenance';

export function isGymWritableStatus(value: unknown): value is GymWritableStatus {
  return typeof value === 'string' && (GYM_WRITABLE_STATUSES as readonly string[]).includes(value);
}

export function isGymInMaintenance(status: unknown): boolean {
  return status === GYM_MAINTENANCE_STATUS;
}

export type GymStatusChange =
  | { ok: true; status: GymWritableStatus | undefined; maintenanceUntil: Date | null | undefined }
  | { ok: false; error: string };

function parseInstant(value: unknown): Date | null {
  if (typeof value !== 'string' || value.trim() === '') return null;
  // An instant must name its offset (`Z` or `±hh:mm`): the form sends the browser's
  // local date-and-time converted to UTC, and a bare `2026-12-01T10:00` would be read
  // in the API host's own zone.
  if (!/(Z|[+-]\d{2}:\d{2})$/i.test(value.trim())) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

/**
 * Judges a gym edit's `status` and `maintenance_until` against what the row holds.
 *
 * - `status` absent keeps it; anything outside `GYM_WRITABLE_STATUSES` is a 400.
 * - While the resulting status is `maintenance`, an expected end is required: an
 *   absent `maintenance_until` keeps the stored one (a 400 when there is none), an
 *   explicit `null`/`''` is a 400, and a value must be an ISO instant with its offset.
 * - Any other resulting status clears the stored end (`maintenanceUntil: null`); a
 *   non-empty `maintenance_until` sent with it is a 400 rather than silently dropped.
 *
 * `maintenanceUntil: undefined` means "leave the column as it is".
 */
export function parseGymStatusChange(
  input: { status?: unknown; maintenance_until?: unknown },
  current: { status: string; maintenance_until: Date | string | null },
): GymStatusChange {
  const { status, maintenance_until: until } = input;
  if (status !== undefined && !isGymWritableStatus(status)) {
    return { ok: false, error: `status must be one of: ${GYM_WRITABLE_STATUSES.join(', ')}` };
  }
  const effective = status ?? current.status;
  if (isGymInMaintenance(effective)) {
    if (until === undefined) {
      if (current.maintenance_until == null) {
        return { ok: false, error: 'maintenance_until is required while the gym is in maintenance' };
      }
      return { ok: true, status, maintenanceUntil: undefined };
    }
    const parsed = parseInstant(until);
    if (!parsed) {
      return { ok: false, error: 'maintenance_until must be an ISO date-time with its offset (e.g. 2026-12-01T10:00:00Z)' };
    }
    return { ok: true, status, maintenanceUntil: parsed };
  }
  if (until !== undefined && until !== null && until !== '') {
    return { ok: false, error: 'maintenance_until may only be set while the gym is in maintenance' };
  }
  return { ok: true, status, maintenanceUntil: current.maintenance_until == null ? undefined : null };
}

/**
 * Who is let through while a gym is in Maintenance: a superadmin acting as
 * themselves (they are who ends it, and Cordel must keep working), and the
 * removal of this device's push token, which is part of signing out (#1073) and
 * exposes no data. A superadmin impersonating somebody sees what that person sees.
 */
export function isAllowedDuringMaintenance(
  ctx: { isSuperadmin: boolean; impersonating: boolean },
  method: string,
  path: string,
): boolean {
  if (ctx.isSuperadmin && !ctx.impersonating) return true;
  return method.toUpperCase() === 'DELETE' && /^\/me\/devices\/[^/]+\/?$/.test(path);
}

export interface GymMaintenanceRow {
  name: string | null;
  maintenance_until: Date | string | null;
  time_zone: string | null;
  date_format: string | null;
  time_format: string | null;
}

export interface GymMaintenanceBody {
  error: string;
  code: typeof GYM_MAINTENANCE_CODE;
  gym_name: string | null;
  /** UTC ISO instant, or `null` for a row written without one. */
  maintenance_until: string | null;
  /** What the screen formats the end with (the gym's own Time & Localization, #1246). */
  time_zone: string | null;
  date_format: string | null;
  time_format: string | null;
}

function toIso(value: Date | string | null): string | null {
  if (value == null) return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
  // mysql2 may hand a DATETIME back as 'YYYY-MM-DD HH:MM:SS' (stored UTC).
  const d = new Date(/[zZ]|[+-]\d{2}:\d{2}$/.test(value) ? value : `${value.replace(' ', 'T')}Z`);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/** The `503` every refused request is answered with. */
export function gymMaintenanceBody(row: GymMaintenanceRow): GymMaintenanceBody {
  return {
    error: 'The system is under maintenance',
    code: GYM_MAINTENANCE_CODE,
    gym_name: typeof row.name === 'string' && row.name.trim() !== '' ? row.name : null,
    maintenance_until: toIso(row.maintenance_until),
    time_zone: row.time_zone ?? null,
    date_format: row.date_format ?? null,
    time_format: row.time_format ?? null,
  };
}
