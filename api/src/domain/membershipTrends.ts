/**
 * #4281 — Home's membership trend: one month per bar group, the registrations and
 * departures of the month and the members active on one day of it. Pure: the
 * router hands it every Member as a span of gym-local dates.
 *
 * Active on a day is the issue's own definition over the project's inclusive
 * boundary: registered on or before the day, and no leave date or a leave date
 * on or after it (`memberLeaveDate()`, `domain/memberLeaveDate.ts`).
 */
import { DateTime } from 'luxon';

export interface MemberSpan {
  /** The gym-local day the Member was registered (`members.created_at`). */
  registered_on: string;
  /** The last day they were a member (inclusive), or `null` while they still are. */
  leave_date: string | null;
}

export interface MembershipTrendMonth {
  /** `YYYY-MM`. */
  month: string;
  /** Members registered during the month. */
  registrations: number;
  /** Members whose leave date fell in the month and has passed (before `today`). */
  departures: number;
  /** The day the active count is taken on: the month's last day, `today` for the current month. */
  active_on: string;
  /** Members active on `active_on`. */
  active_members: number;
}

export const TREND_MONTHS = 12;
/** The New members card's window, in gym-local days ending today. */
export const NEW_MEMBERS_WINDOW_DAYS = 30;

export function isActiveOn(span: MemberSpan, day: string): boolean {
  return span.registered_on <= day && (span.leave_date == null || span.leave_date >= day);
}

export function activeMembersOn(spans: MemberSpan[], day: string): number {
  let n = 0;
  for (const s of spans) if (isActiveOn(s, day)) n += 1;
  return n;
}

/** The `months` calendar months ending with `today`'s, oldest first. */
export function membershipTrendMonths(spans: MemberSpan[], today: string, months: number = TREND_MONTHS): MembershipTrendMonth[] {
  const current = DateTime.fromISO(today, { zone: 'utc' }).startOf('month');
  const out: MembershipTrendMonth[] = [];
  for (let i = months - 1; i >= 0; i -= 1) {
    const start = current.minus({ months: i });
    const month = start.toFormat('yyyy-LL');
    const last = start.endOf('month').toISODate()!;
    const activeOn = last < today ? last : today;
    let registrations = 0;
    let departures = 0;
    for (const s of spans) {
      if (s.registered_on.slice(0, 7) === month) registrations += 1;
      if (s.leave_date && s.leave_date.slice(0, 7) === month && s.leave_date < today) departures += 1;
    }
    out.push({ month, registrations, departures, active_on: activeOn, active_members: activeMembersOn(spans, activeOn) });
  }
  return out;
}
