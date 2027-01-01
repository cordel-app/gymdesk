/**
 * #1367: the Home dashboard's pure rules — date windows in the gym's time zone
 * and which sections a role may see. No DB, no HTTP.
 *
 * Every window is computed here once and handed to SQL as UTC instants, so no
 * DATETIME crosses a time-zone conversion inside a query (the convention the
 * reminder and cancellation windows already follow).
 */
import { DateTime } from 'luxon';
import { canAccess, type AppModule, type AppRole, type RoleSet } from '../infra/permissions';
import { DEFAULT_GYM_LOCALIZATION, isValidTimeZone } from './gymLocalization';
import { isNonObligationEvent } from './billingEventStatus';
import { retryProgress } from './billingRetryPolicy';
import { isZeroAmountFailure } from './unresolvedPayment';

export interface UtcWindow {
  /** Inclusive lower bound, `YYYY-MM-DD HH:mm:ss` UTC. */
  from: string;
  /** Exclusive upper bound, `YYYY-MM-DD HH:mm:ss` UTC. */
  to: string;
}

const SQL_FORMAT = 'yyyy-LL-dd HH:mm:ss';

export function resolveTimeZone(zone: unknown): string {
  return isValidTimeZone(zone) ? zone : DEFAULT_GYM_LOCALIZATION.time_zone;
}

/** `YYYY-MM-DD` strictly; anything else (including 2026-02-31) is not a date. */
export function parseDashboardDate(value: unknown): string | null {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const dt = DateTime.fromISO(value, { zone: 'utc' });
  return dt.isValid && dt.toISODate() === value ? value : null;
}

/** Today's calendar date in the gym's zone. */
export function todayInZone(zone: string, now: DateTime = DateTime.utc()): string {
  return now.setZone(zone).toISODate()!;
}

function toWindow(start: DateTime, end: DateTime): UtcWindow {
  return {
    from: start.toUTC().toFormat(SQL_FORMAT),
    to: end.toUTC().toFormat(SQL_FORMAT),
  };
}

/** The gym-local calendar day `date`, as a UTC window. */
export function dayWindow(date: string, zone: string): UtcWindow {
  const start = DateTime.fromISO(date, { zone }).startOf('day');
  return toWindow(start, start.plus({ days: 1 }));
}

/** #4912: the gym-local calendar days `from`..`to`, both included, as one UTC window. */
export function rangeWindow(from: string, to: string, zone: string): UtcWindow {
  return toWindow(
    DateTime.fromISO(from, { zone }).startOf('day'),
    DateTime.fromISO(to, { zone }).startOf('day').plus({ days: 1 }),
  );
}

/**
 * #4281: the `days` gym-local calendar days ending with `today` (today included),
 * as one UTC window — the New members card's "latest 30 days".
 */
export function recentDaysWindow(today: string, zone: string, days: number): UtcWindow {
  const end = DateTime.fromISO(today, { zone }).startOf('day').plus({ days: 1 });
  return toWindow(end.minus({ days: Math.max(1, days) }), end);
}

/**
 * The gym-local week containing `date`. `firstDayOfWeek` uses the project's
 * weekday base (0 = Sunday … 6 = Saturday), like `gyms.first_day_of_week`.
 */
export function weekWindow(date: string, zone: string, firstDayOfWeek: number): UtcWindow {
  const day = DateTime.fromISO(date, { zone }).startOf('day');
  const dow = day.weekday % 7; // luxon 1..7 (Mon..Sun) → 0..6 (Sun..Sat)
  const offset = (dow - (((firstDayOfWeek % 7) + 7) % 7) + 7) % 7;
  const start = day.minus({ days: offset });
  return toWindow(start, start.plus({ days: 7 }));
}

/** The current instant as a SQL UTC string. */
export function nowSql(now: DateTime = DateTime.utc()): string {
  return now.toUTC().toFormat(SQL_FORMAT);
}

export type HomeSection = 'members' | 'classes' | 'payments';

const SECTION_MODULE: Record<HomeSection, AppModule> = {
  members: 'MEMBERS',
  classes: 'CALENDAR',
  payments: 'PAYMENTS',
};

/**
 * Which parts of Home a role may read. A section is a data source, so it needs
 * the same module access its own management screen does — a Front Desk user
 * sees payments, an Accountant sees no member data, and so on.
 */
export function homeAccess(role: RoleSet, isSuperadmin: boolean): Record<HomeSection, boolean> {
  const out = {} as Record<HomeSection, boolean>;
  for (const section of Object.keys(SECTION_MODULE) as HomeSection[]) {
    out[section] = isSuperadmin || canAccess(role, SECTION_MODULE[section]);
  }
  return out;
}

export type HomeTaskKey =
  | 'events_without_space'
  | 'events_without_trainer'
  | 'welcome_new_members'
  | 'access_to_review'
  | 'prebookings_released'
  | 'prebookings_without_balance'
  | 'events_with_waitlist'
  | 'payments_with_issues';

export interface HomeTask {
  key: HomeTaskKey;
  count: number;
  /** Secondary figure (waiting-list people for E). */
  secondary?: number;
  /** Up to a few names, for the member tasks. */
  samples?: { id: number; name: string; detail?: string | null; image_url?: string | null; image_thumbnail_url?: string | null; sessions?: number }[];
}

/** A task is shown only when something is outstanding. */
export function visibleTasks(tasks: HomeTask[]): HomeTask[] {
  return tasks.filter((t) => t.count > 0);
}

/**
 * #1466 / #4208: Billing Events listed on Home's problem-payments card (oldest
 * due first); the rest is the count.
 */
export const PROBLEM_BILLING_EVENT_LIMIT = 10;

/**
 * #4208: the statuses that make a Billing Event a problem on Home. They are the
 * event's own persisted status (`billing_events.status`, #3816), the value the
 * Billing Events area shows: `pending` is an attempt in progress, `scheduled`
 * has not been collected yet, and `expired_24h`, `paid`, `waived` and
 * `cancelled` need no follow-up.
 */
export const PROBLEM_BILLING_EVENT_STATUSES = ['overdue', 'failed'] as const;
export type ProblemBillingEventStatus = typeof PROBLEM_BILLING_EVENT_STATUSES[number];

export interface ProblemBillingEventRow {
  billing_event_id: number | string;
  member_id: number | string | null;
  event_type: string;
  /** #3816: the event's persisted status (`billing_events.status`). */
  status: string | null;
  billing_date: string | Date | null;
  created_at: string | Date;
  /** #4906: the billing run's own attempts (`runAttemptCountSql()`). */
  run_attempts?: number | string | null;
  amount: number | string | null;
}

export interface ProblemBillingEvent {
  billing_event_id: number;
  member_id: number;
  status: ProblemBillingEventStatus;
  /** `YYYY-MM-DD`: the event's `billing_date`, else the day it was written. */
  billing_date: string;
  /** #4906: automatic retries made, of `max_retries` (null: never retried automatically). */
  retry_count: number;
  max_retries: number | null;
  amount: number;
}

/**
 * #4208: whether a Billing Event belongs on Home's problem-payments card, and
 * with which status: its persisted status when that is `overdue` or `failed`,
 * else `null`. Never re-derived, and never the member's aggregated Payment
 * Status (`memberPaymentStatusSql()`), so the label is the one the Billing
 * Events area shows. A non-obligation event (#1325 PR 2) is not revenue owed and
 * is left out, as is an event with no member and a failed payment of 0 (#4761,
 * `isZeroAmountFailure()`).
 */
export function problemBillingEventStatus(row: ProblemBillingEventRow): ProblemBillingEventStatus | null {
  if (row.member_id == null || isNonObligationEvent(row.event_type)) return null;
  if (isZeroAmountFailure(row.status, row.amount)) return null;
  return (PROBLEM_BILLING_EVENT_STATUSES as readonly string[]).includes(row.status ?? '')
    ? row.status as ProblemBillingEventStatus
    : null;
}

/**
 * #4208: one entry per problem Billing Event (`problemBillingEventStatus()`),
 * so a member with several is listed once per event and never collapsed into a
 * member-level status; oldest due first, then by id. Pure.
 */
export function listProblemBillingEvents(rows: ProblemBillingEventRow[]): ProblemBillingEvent[] {
  const out: ProblemBillingEvent[] = [];
  for (const r of rows) {
    const status = problemBillingEventStatus(r);
    if (!status) continue;
    out.push({
      billing_event_id: Number(r.billing_event_id),
      member_id: Number(r.member_id),
      status,
      billing_date: (dateOnly(r.billing_date) ?? dateOnly(r.created_at)) as string,
      ...retryProgress(r.event_type, r.run_attempts),
      amount: Math.round(Number(r.amount ?? 0) * 100) / 100,
    });
  }
  return out.sort((a, b) => a.billing_date.localeCompare(b.billing_date) || a.billing_event_id - b.billing_event_id);
}

/**
 * #3186: Home's "Members without mandatory product" — the rows listed (the rest
 * is the count).
 */
export const UNPAID_MANDATORY_PRODUCT_LIMIT = 10;

/** The payment status a listed row shows: the existing Billing Event vocabulary plus a due obligation. */
export type UnpaidMandatoryStatus = 'failed' | 'pending' | 'overdue';

export interface MandatoryProductEventRow {
  event_type: string;
  /** #3816 stage 4: the event's persisted status (`billing_events.status`). */
  status: string | null;
  /** `YYYY-MM-DD` (or a Date) — the obligation's due date; null for an event that carries none. */
  billing_date: string | Date | null;
}

function dateOnly(v: string | Date | null): string | null {
  if (v == null) return null;
  return (v instanceof Date ? v.toISOString() : String(v)).slice(0, 10);
}

/**
 * #3186: whether a Billing Event that bills a Mandatory recurring Product leaves
 * that Product unpaid, and how. #3816 stage 4: read from the event's persisted
 * status (`billing_events.status`): `failed` and `pending` are themselves,
 * `overdue` is `overdue`, and a `scheduled` obligation counts (as `overdue`) only
 * once it is due today or earlier. A paid, waived or cancelled event and a
 * non-obligation event answer `null`.
 */
export function unpaidMandatoryStatus(row: MandatoryProductEventRow, today: string): UnpaidMandatoryStatus | null {
  if (isNonObligationEvent(row.event_type)) return null;
  switch (row.status) {
    case 'failed': return 'failed';
    case 'pending': return 'pending';
    case 'overdue': return 'overdue';
    case 'scheduled': {
      const due = dateOnly(row.billing_date);
      return due != null && due <= today ? 'overdue' : null;
    }
    default: return null;
  }
}

/** #1754: the four-week attendance KPIs look at this many complete weeks. */
export const FOUR_WEEKS = 4;

/**
 * The last `count` complete gym-local ISO weeks (Monday–Sunday) before the week
 * containing `today`, oldest first. ISO weeks rather than the gym's first day of
 * week: the KPI is defined as "each of the last four weeks", and a fixed week
 * boundary keeps it comparable between gyms.
 */
export function completedWeekWindows(today: string, zone: string, count: number = FOUR_WEEKS): UtcWindow[] {
  const thisMonday = DateTime.fromISO(today, { zone }).startOf('day').minus({ days: DateTime.fromISO(today, { zone }).weekday - 1 });
  const out: UtcWindow[] = [];
  for (let i = count; i >= 1; i--) {
    const start = thisMonday.minus({ weeks: i });
    out.push(toWindow(start, start.plus({ weeks: 1 })));
  }
  return out;
}

export interface AttendanceKpis {
  /** Attended sessions per active member per week; 0 with no members. */
  average_classes_per_member_per_week: number;
  weeks: number;
}

/**
 * Pure: `at` is a `YYYY-MM-DD HH:mm:ss` UTC string of the attended session,
 * `weeks` the windows from `completedWeekWindows()`. An attendance outside every
 * window is ignored.
 */
export function attendanceKpis(
  attended: { at: string }[],
  weeks: UtcWindow[],
  activeMembers: number,
): AttendanceKpis {
  const total = attended.filter((a) => weeks.some((w) => a.at >= w.from && a.at < w.to)).length;
  const avg = activeMembers > 0 && weeks.length > 0 ? total / activeMembers / weeks.length : 0;
  return {
    average_classes_per_member_per_week: Math.round(avg * 100) / 100,
    weeks: weeks.length,
  };
}
