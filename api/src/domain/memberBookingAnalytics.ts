/**
 * #4217 stage 2 — the Member card's Bookings tab overview: the weekly booked /
 * attended series and the Top 10 activities by attendance, decided here and
 * nowhere else. Pure: no DB, no HTTP; the route hands in the rows and the gym's
 * clock.
 *
 * Four of its answers are the rule rather than the implementation.
 *
 * * **Booked is a place-holding booking** (`booked` or `pre_booked`,
 *   `PLACE_HOLDING_BOOKING_STATUSES`) of an occurrence that was not cancelled,
 *   so a Pre-booked session counts as booked and a waiting-list place or a
 *   cancelled booking does not.
 * * **Attended is `attendance_status = 'present'`** on such a booking, and
 *   nothing else: a booked or pre-booked session nobody confirmed is not
 *   attended, and the same definition feeds the weekly line, the Top 10 cards and
 *   the donut.
 * * **A week is the gym's**: an occurrence falls in the gym-local week containing
 *   its start, weeks begin on `gyms.first_day_of_week` (0 = Sunday … 6 =
 *   Saturday), and "today" is the gym's own date — `weekWindow()`'s rule.
 * * **The donut's denominator is the Top 10's own total**, never the member's
 *   whole attendance, so the ten shares always add up to 100 %.
 */
import { DateTime } from 'luxon';
import { holdsPlace } from './bookingStatus';

/** Completed weeks shown before the current one. */
export const ANALYTICS_PAST_WEEKS = 12;
/** Weeks shown after the current one, so upcoming bookings are on the chart. */
export const ANALYTICS_FUTURE_WEEKS = 4;
/** How many activities the ranking keeps. */
export const TOP_ACTIVITIES_LIMIT = 10;

export interface AnalyticsBookingRow {
  starts_at: Date | string;
  status: string;
  attendance_status: string | null;
  session_status: string | null;
}

export interface WeeklyBookingPoint {
  /** The gym-local date the week starts on, `YYYY-MM-DD`. */
  week_start: string;
  booked: number;
  attended: number;
}

export interface ActivityAttendance {
  activity_type_id: number;
  name: string;
  attended: number;
}

export interface TopActivity extends ActivityAttendance {
  /** Share of the Top 10's combined attendance, 0..100, one decimal. */
  share: number;
}

/** Whether the row counts as booked (a Pre-booked session included). */
export function countsAsBooked(row: Pick<AnalyticsBookingRow, 'status' | 'session_status'>): boolean {
  return holdsPlace(row.status) && row.session_status !== 'cancelled';
}

/** Whether the row counts as attended: booked and marked present. */
export function countsAsAttended(row: Pick<AnalyticsBookingRow, 'status' | 'session_status' | 'attendance_status'>): boolean {
  return countsAsBooked(row) && row.attendance_status === 'present';
}

/** The first day of the gym-local week containing `date` (a gym-local `YYYY-MM-DD`). */
export function weekStartOf(date: string, firstDayOfWeek: number): string {
  const day = DateTime.fromISO(date, { zone: 'utc' });
  const dow = day.weekday % 7; // luxon 1..7 (Mon..Sun) → 0..6 (Sun..Sat)
  const offset = (dow - (((firstDayOfWeek % 7) + 7) % 7) + 7) % 7;
  return day.minus({ days: offset }).toISODate()!;
}

/** The chart's weeks: `ANALYTICS_PAST_WEEKS` before the current one, it, and the future ones. */
export function analyticsWeeks(today: string, firstDayOfWeek: number): string[] {
  const current = DateTime.fromISO(weekStartOf(today, firstDayOfWeek), { zone: 'utc' });
  const weeks: string[] = [];
  for (let i = -ANALYTICS_PAST_WEEKS; i <= ANALYTICS_FUTURE_WEEKS; i++) {
    weeks.push(current.plus({ weeks: i }).toISODate()!);
  }
  return weeks;
}

/**
 * The window the weekly read needs, as UTC instants (`YYYY-MM-DD HH:mm:ss`):
 * from the first week's start to the end of the last week, in the gym's zone.
 */
export function analyticsWindow(today: string, zone: string, firstDayOfWeek: number): { from: string; to: string } {
  const weeks = analyticsWeeks(today, firstDayOfWeek);
  const start = DateTime.fromISO(weeks[0], { zone }).startOf('day');
  const end = DateTime.fromISO(weeks[weeks.length - 1], { zone }).startOf('day').plus({ weeks: 1 });
  const fmt = 'yyyy-LL-dd HH:mm:ss';
  return { from: start.toUTC().toFormat(fmt), to: end.toUTC().toFormat(fmt) };
}

function startsAtInstant(value: Date | string): DateTime {
  if (value instanceof Date) return DateTime.fromJSDate(value, { zone: 'utc' });
  // A MySQL DATETIME string is UTC (the pool runs on UTC, #3952).
  const iso = /[zZ]|[+-]\d\d:?\d\d$/.test(value) ? value : `${value.replace(' ', 'T')}Z`;
  return DateTime.fromISO(iso, { zone: 'utc' });
}

/** Booked and attended totals per gym-local week, every week of the chart present. */
export function weeklyBookingSeries(
  rows: AnalyticsBookingRow[],
  today: string,
  zone: string,
  firstDayOfWeek: number,
): WeeklyBookingPoint[] {
  const weeks = analyticsWeeks(today, firstDayOfWeek);
  const byWeek = new Map<string, WeeklyBookingPoint>(
    weeks.map((week_start) => [week_start, { week_start, booked: 0, attended: 0 }]),
  );
  for (const row of rows) {
    if (!countsAsBooked(row)) continue;
    const instant = startsAtInstant(row.starts_at);
    if (!instant.isValid) continue;
    const localDate = instant.setZone(zone).toISODate()!;
    const point = byWeek.get(weekStartOf(localDate, firstDayOfWeek));
    if (!point) continue;
    point.booked += 1;
    if (countsAsAttended(row)) point.attended += 1;
  }
  return weeks.map((w) => byWeek.get(w)!);
}

/**
 * The ten activities with the most attended sessions, highest first (ties by
 * name, then id), each with its share of the ten's combined total. An activity
 * with no attendance is never ranked.
 */
export function topActivities(rows: ActivityAttendance[]): { activities: TopActivity[]; total: number } {
  const ranked = rows
    .filter((r) => r.attended > 0)
    .sort((a, b) => b.attended - a.attended || a.name.localeCompare(b.name) || a.activity_type_id - b.activity_type_id)
    .slice(0, TOP_ACTIVITIES_LIMIT);
  const total = ranked.reduce((sum, r) => sum + r.attended, 0);
  return {
    total,
    activities: ranked.map((r) => ({ ...r, share: total > 0 ? Math.round((r.attended / total) * 1000) / 10 : 0 })),
  };
}
