/**
 * #3614 — the Members App's half of "a gym in Maintenance cannot be used".
 *
 * The API decides (`api/src/domain/gymMaintenance.ts`): every request to a gym
 * in Maintenance answers `503 { code: 'gym_maintenance', gym_name,
 * maintenance_until, time_zone, date_format, time_format }`. This module only
 * recognises that answer, so the app can replace every screen with the
 * maintenance message. Pure: no React, no `t()`.
 */

export const GYM_MAINTENANCE_CODE = 'gym_maintenance';

/** Fired on `window` by `apiFetch` when a request is refused for maintenance. */
export const GYM_MAINTENANCE_EVENT = 'gd:gym-maintenance';

export interface GymMaintenance {
  gymName: string | null;
  /** UTC ISO instant of the expected end, or `null` when none is known. */
  until: string | null;
  /** The gym's own date and time settings (#1246), `null` where the API had none. */
  timeZone: string | null;
  dateFormat: string | null;
  timeFormat: string | null;
}

const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v : null);

/** The maintenance an API answer carries, or `null` for any other answer. */
export function readGymMaintenance(status: number, body: unknown): GymMaintenance | null {
  if (status !== 503 || !body || typeof body !== 'object') return null;
  const b = body as Record<string, unknown>;
  if (b.code !== GYM_MAINTENANCE_CODE) return null;
  return {
    gymName: str(b.gym_name),
    until: str(b.maintenance_until),
    timeZone: str(b.time_zone),
    dateFormat: str(b.date_format),
    timeFormat: str(b.time_format),
  };
}

/** The format settings the expected end is written in: the gym's own over the defaults. */
export function maintenanceFormatSettings<T extends { time_zone: string; date_format: string; time_format: string }>(
  defaults: T,
  m: GymMaintenance,
): T {
  return {
    ...defaults,
    ...(m.timeZone ? { time_zone: m.timeZone } : {}),
    ...(m.dateFormat ? { date_format: m.dateFormat } : {}),
    ...(m.timeFormat ? { time_format: m.timeFormat } : {}),
  };
}
