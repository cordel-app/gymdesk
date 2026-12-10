import { DateTime } from 'luxon';
import type { ListSortSpec } from './listSort';

/**
 * #4217 stage 1 — the sortable columns of the Member card's two Bookings tables
 * (Upcoming and Past Events), keyed by the column the header sorts, plus the
 * Past Events date range.
 *
 * Every expression orders by what the row shows: `event_name` is the SELECT's
 * own alias (the event title, else its Activity's name), Location is
 * `Center · Space` as `bookingLocation()` joins it, and Status is the label
 * `bookingStatusKey()` draws (the attendance once recorded on a booked place,
 * else Pre-booked, else the booking's own status), as a rank so a sort groups
 * the same label together. Time is the time of day of the start, so a sort by
 * Time lines up 07:00 classes across dates. Each expression is an alias or a
 * column of the bookings read, never request input.
 */
export const MEMBER_BOOKING_SORT_COLUMNS = {
  event: 'event_name',
  date: 'ce.starts_at',
  time: 'TIME(ce.starts_at)',
  status: `(CASE
      WHEN ceb.status IN ('booked','pre_booked') AND ceb.attendance_status = 'present' THEN 1
      WHEN ceb.status IN ('booked','pre_booked') AND ceb.attendance_status = 'absent' THEN 2
      WHEN ceb.status = 'pre_booked' THEN 3
      WHEN ceb.status = 'booked' THEN 4
      WHEN ceb.status = 'waitlisted' THEN 5
      WHEN ceb.status = 'cancelled' THEN 6
      ELSE 7 END)`,
  location: `CONCAT_WS(' · ', NULLIF(TRIM(c.name), ''), NULLIF(TRIM(sp.name), ''))`,
  trainer: 'tm.name',
  professional_service: 'ps.name',
} as const;

export type MemberBookingSortKey = keyof typeof MEMBER_BOOKING_SORT_COLUMNS;

/** Upcoming keeps its nearest-first order by default (#2720). */
export const UPCOMING_BOOKING_SORT: ListSortSpec<MemberBookingSortKey> = {
  columns: MEMBER_BOOKING_SORT_COLUMNS,
  defaultKey: 'date',
  defaultDirection: 'asc',
  tiebreaker: 'ceb.id',
};

/** Past Events keeps its most-recent-first order by default (#2731). */
export const PAST_BOOKING_SORT: ListSortSpec<MemberBookingSortKey> = {
  columns: MEMBER_BOOKING_SORT_COLUMNS,
  defaultKey: 'date',
  defaultDirection: 'desc',
  tiebreaker: 'ceb.id',
};

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export interface BookingDateRange {
  /** Inclusive gym-local start date, `YYYY-MM-DD`, or null for no lower bound. */
  from: string | null;
  /** Inclusive gym-local end date, `YYYY-MM-DD`, or null for no upper bound. */
  to: string | null;
}

function validDate(raw: string): boolean {
  return ISO_DATE.test(raw) && DateTime.fromISO(raw, { zone: 'UTC' }).isValid;
}

/**
 * Judges `from` / `to` of `GET /members/:id/bookings/past`: absent or blank is
 * "no bound", a malformed date or a `from` after `to` is an error, never coerced.
 */
export function parseBookingDateRange(q: Record<string, unknown>): { ok: true; value: BookingDateRange } | { ok: false; error: string } {
  const value: BookingDateRange = { from: null, to: null };
  for (const key of ['from', 'to'] as const) {
    const raw = q[key];
    if (raw === undefined || raw === '') continue;
    if (typeof raw !== 'string' || !validDate(raw)) return { ok: false, error: `${key} must be a date (YYYY-MM-DD)` };
    value[key] = raw;
  }
  if (value.from && value.to && value.from > value.to) return { ok: false, error: 'from must not be after to' };
  return { ok: true, value };
}

const SQL_DATETIME = 'yyyy-MM-dd HH:mm:ss';

/**
 * The WHERE conditions of a date range, read as whole days in the gym's zone:
 * an event is in range when it starts on or after the start of `from` and
 * before the start of the day after `to`, both converted to UTC here so the
 * comparison against the stored UTC `starts_at` crosses no zone in SQL.
 */
export function bookingDateRangeSql(range: BookingDateRange, timeZone: string): { sql: string; params: string[] } {
  const parts: string[] = [];
  const params: string[] = [];
  const dayStart = (date: string, plusDays = 0) =>
    DateTime.fromISO(date, { zone: timeZone }).startOf('day').plus({ days: plusDays }).toUTC().toFormat(SQL_DATETIME);
  if (range.from) { parts.push('ce.starts_at >= ?'); params.push(dayStart(range.from)); }
  if (range.to) { parts.push('ce.starts_at < ?'); params.push(dayStart(range.to, 1)); }
  return { sql: parts.map((p) => ` AND ${p}`).join(''), params };
}
