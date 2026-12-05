// #3951 stage 3 — an event is one instant, and a member reads it on the clock
// of the device they hold: a member travelling, or training Online from another
// country, sees their own local time, the hour the Calendar grid beside it
// already draws (FullCalendar renders in the browser's zone). The gym's
// Time & Localization settings (#1246) still decide HOW a time is written
// (12h/24h, the date format); only the zone is the device's.
//
// Only for instants of an event or a booking. A date with no time (a plan's
// period, a billing date) is a calendar date and is never shifted, and money
// and plain numbers keep the gym's settings untouched.
import { DEFAULT_GYM_FORMAT, formatGymDate, type GymFormatSettings } from './gymFormat';

/** The device's IANA zone, or null where the runtime cannot say (the gym's zone is then kept). */
export function deviceTimeZone(): string | null {
  try {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return typeof zone === 'string' && zone.trim() ? zone : null;
  } catch {
    return null;
  }
}

/** The gym's format settings with the zone an event time is read in. Pure. */
export function eventFormatSettings(gym: GymFormatSettings, zone: string | null | undefined): GymFormatSettings {
  const usable = typeof zone === 'string' && zone.trim() ? zone : null;
  return usable && usable !== gym.time_zone ? { ...gym, time_zone: usable } : gym;
}

/**
 * The calendar day an instant falls on, as `YYYY-MM-DD` in `zone` (the device's
 * by default). For grouping and comparing events by day: slicing the ISO string
 * gives the UTC day, which is the wrong one around midnight.
 */
export function eventDayKey(iso: string, zone: string | null | undefined = deviceTimeZone()): string {
  return formatGymDate(iso, { ...eventFormatSettings(DEFAULT_GYM_FORMAT, zone), date_format: 'YYYY-MM-DD' });
}
