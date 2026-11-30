/**
 * #3614 — the Admin App's half of "a gym in Maintenance cannot be used".
 *
 * The API decides (`api/src/domain/gymMaintenance.ts`): every tenant request to
 * a gym in Maintenance answers `503 { code: 'gym_maintenance', … }`, a superadmin
 * acting as themselves excepted. This module only reads the gym row and that
 * answer, so the shell can replace every screen with the maintenance message, and
 * converts the Cordel editor's date-and-time field. Pure: no React, no `t()`.
 */

export const GYM_MAINTENANCE_STATUS = 'maintenance';
export const GYM_MAINTENANCE_CODE = 'gym_maintenance';

/** Fired on `window` by `apiFetch` when a request is refused for maintenance. */
export const GYM_MAINTENANCE_EVENT = 'gd:gym-maintenance';

export interface GymMaintenanceInfo {
  gymName: string | null;
  /** UTC ISO instant of the expected end, or `null` when none is known. */
  until: string | null;
}

/** `true` when the API's answer is the maintenance refusal. */
export function isGymMaintenanceResponse(status: number, body: unknown): boolean {
  return status === 503 && !!body && typeof body === 'object'
    && (body as Record<string, unknown>).code === GYM_MAINTENANCE_CODE;
}

/**
 * The maintenance the shell must show for the active gym, or `null`. A superadmin
 * acting as themselves keeps the app (the API lets them through: they are who ends
 * a Maintenance); impersonating, they see what the person they act as sees.
 */
export function blockingMaintenance(
  gym: { name?: string | null; status?: string | null; maintenance_until?: string | null } | null,
  viewer: { isSuperadmin: boolean; impersonating: boolean },
): GymMaintenanceInfo | null {
  if (!gym || gym.status !== GYM_MAINTENANCE_STATUS) return null;
  if (viewer.isSuperadmin && !viewer.impersonating) return null;
  return { gymName: gym.name?.trim() ? gym.name : null, until: gym.maintenance_until ?? null };
}

const pad = (n: number) => String(n).padStart(2, '0');

/** A stored UTC instant as a `datetime-local` value in the browser's zone ('' for none). */
export function toDateTimeLocalValue(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** A `datetime-local` value (the browser's zone) as the UTC ISO instant the API takes, or `null`. */
export function fromDateTimeLocalValue(value: string): string | null {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/** The gym's own date and time settings (#1246), from the row the shell already holds. */
export function maintenanceFormatSettings<T extends { time_zone: string; date_format: string; time_format: string }>(
  defaults: T,
  gym: { time_zone?: string | null; date_format?: string | null; time_format?: string | null } | null,
): T {
  return {
    ...defaults,
    ...(gym?.time_zone ? { time_zone: gym.time_zone } : {}),
    ...(gym?.date_format ? { date_format: gym.date_format } : {}),
    ...(gym?.time_format ? { time_format: gym.time_format } : {}),
  };
}
