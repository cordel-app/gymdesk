import { db } from '../infra/db';
import { resolveTimeZone } from '../domain/homeDashboard';
import { resolveEventTimes, type EventTimesResult } from '../domain/eventTime';

/**
 * #3951 — the gym's configured IANA time zone (Time & Localization, `gyms.time_zone`), which
 * is what an offset-less event time is read in. An unusable stored value reads as the default.
 */
export async function loadGymTimeZone(gymId: string): Promise<string> {
  const { rows } = await db.query<{ time_zone: string | null }>('SELECT time_zone FROM gyms WHERE id = ?', [gymId]);
  return resolveTimeZone(rows[0]?.time_zone);
}

/** A request's event times as UTC instants, read in the gym's zone (`domain/eventTime.ts`). */
export async function resolveRequestEventTimes(
  gymId: string,
  input: { starts_at?: unknown; ends_at?: unknown },
  opts: { allDay?: boolean } = {},
): Promise<EventTimesResult> {
  return resolveEventTimes(input, opts.allDay ? 'utc' : await loadGymTimeZone(gymId), opts);
}
