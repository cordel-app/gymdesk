/**
 * #1367: the Home dashboard's pure rules — date windows in the gym's time zone
 * and which sections a role may see. No DB, no HTTP.
 *
 * Every window is computed here once and handed to SQL as UTC instants, so no
 * DATETIME crosses a time-zone conversion inside a query (the convention the
 * reminder and cancellation windows already follow).
 */
import { DateTime } from 'luxon';
import { canAccess, type AppModule, type AppRole } from '../infra/permissions';
import { DEFAULT_GYM_LOCALIZATION, isValidTimeZone } from './gymLocalization';
import { deriveBillingEventStatus, isNonObligationEvent } from './billingEventStatus';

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
export function homeAccess(role: AppRole, isSuperadmin: boolean): Record<HomeSection, boolean> {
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
  | 'services_not_scheduled'
  | 'prebookings_released'
  | 'events_with_waitlist'
  | 'payments_with_issues';

export interface HomeTask {
  key: HomeTaskKey;
  count: number;
  /** Secondary figure (waiting-list people for E). */
  secondary?: number;
  /** Up to a few names, for the member tasks. */
  samples?: { id: number; name: string; detail?: string | null; image_url?: string | null; image_thumbnail_url?: string | null }[];
}

/** A task is shown only when something is outstanding. */
export function visibleTasks(tasks: HomeTask[]): HomeTask[] {
  return tasks.filter((t) => t.count > 0);
}

/** #1466: members listed under Home's pending-payments summary (most overdue first). */
export const PENDING_PAYMENT_MEMBER_LIMIT = 10;

/** #3569: the status a listed Billing Event shows. */
export type PendingPaymentEventStatus = 'pending' | 'overdue' | 'failed';

export interface PendingPaymentEventRow {
  billing_event_id: number | string;
  member_id: number | string | null;
  event_type: string;
  latest_tx_status: string | null;
  is_scheduled: number | boolean;
  /** `billing_events.overdue_at IS NOT NULL` (#3566). */
  overdue: number | boolean;
  cancelled: number | boolean;
  billing_date: string | Date | null;
  created_at: string | Date;
  attempt_count: number | string | null;
  amount: number | string | null;
}

export interface PendingPaymentEvent {
  billing_event_id: number;
  status: PendingPaymentEventStatus;
  /** `YYYY-MM-DD`: the event's `billing_date`, else the day it was written. */
  billing_date: string;
  attempt_count: number;
  amount: number;
}

export interface PendingPaymentGroup {
  member_id: number;
  outstanding_amount: number;
  oldest_due: string;
  events: PendingPaymentEvent[];
}

/**
 * #3569: whether a Billing Event needs staff attention on Home's pending
 * payments card, and how. It decides nothing new: a rejected or expired attempt
 * is `deriveBillingEventStatus()`'s `failed`, an attempt in flight its
 * `pending`, an event the billing run marked Overdue (`overdue_at`, #3566) reads
 * `overdue` while still unresolved (as `ledgerEventStatus()` does), and a
 * persisted obligation due today or earlier with no attempt is the same "due"
 * `unpaidMandatoryStatus()` calls `overdue`. A cancelled, paid or waived event,
 * a non-obligation event and anything due after `today` answer `null`.
 */
export function pendingPaymentEventStatus(row: PendingPaymentEventRow, today: string): PendingPaymentEventStatus | null {
  if (Number(row.cancelled) === 1 || row.cancelled === true) return null;
  if (isNonObligationEvent(row.event_type) || row.event_type === 'waived_billing') return null;
  const due = dateOnly(row.billing_date) ?? dateOnly(row.created_at);
  if (due == null || due > today) return null;
  const overdue = Number(row.overdue) === 1 || row.overdue === true;
  if (row.latest_tx_status == null && Number(row.is_scheduled) === 1) return 'overdue';
  const status = deriveBillingEventStatus(row.event_type, row.latest_tx_status);
  if (status === 'failed') return overdue ? 'overdue' : 'failed';
  if (status === 'pending') return 'pending';
  return null;
}

/**
 * One group per member from the events `pendingPaymentEventStatus()` lists: a
 * member with several is counted once, their amounts are summed, each event is
 * kept (oldest due first), and the groups are ordered by their oldest due date
 * so the most overdue member leads. Pure.
 */
export function groupPendingPaymentEvents(rows: PendingPaymentEventRow[], today: string): PendingPaymentGroup[] {
  const byMember = new Map<number, PendingPaymentEvent[]>();
  for (const r of rows) {
    if (r.member_id == null) continue;
    const status = pendingPaymentEventStatus(r, today);
    if (!status) continue;
    const id = Number(r.member_id);
    const list = byMember.get(id) ?? [];
    list.push({
      billing_event_id: Number(r.billing_event_id),
      status,
      billing_date: (dateOnly(r.billing_date) ?? dateOnly(r.created_at)) as string,
      attempt_count: Number(r.attempt_count ?? 0),
      amount: Math.round(Number(r.amount ?? 0) * 100) / 100,
    });
    byMember.set(id, list);
  }
  return [...byMember.entries()]
    .map(([member_id, events]) => {
      events.sort((a, b) => a.billing_date.localeCompare(b.billing_date) || a.billing_event_id - b.billing_event_id);
      const cents = events.reduce((sum, e) => sum + Math.round(e.amount * 100), 0);
      return { member_id, outstanding_amount: cents / 100, oldest_due: events[0].billing_date, events };
    })
    .sort((a, b) => a.oldest_due.localeCompare(b.oldest_due) || a.member_id - b.member_id);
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
  latest_tx_status: string | null;
  is_scheduled: number | boolean;
  /** `YYYY-MM-DD` (or a Date) — the obligation's due date; null for an event that carries none. */
  billing_date: string | Date | null;
  cancelled: boolean;
}

function dateOnly(v: string | Date | null): string | null {
  if (v == null) return null;
  return (v instanceof Date ? v.toISOString() : String(v)).slice(0, 10);
}

/**
 * #3186: whether a Billing Event that bills a Mandatory recurring Product leaves
 * that Product unpaid, and how. It decides nothing new: a rejected or expired
 * attempt is `deriveBillingEventStatus()`'s `failed` (#779), an attempt in
 * flight its `pending`, and a persisted obligation (`is_scheduled`) that is due
 * today or earlier with no attempt is the same "scheduled and due" the Billing
 * Events list offers payment actions for (`overdue` here). A future obligation,
 * a paid, waived or cancelled event and a non-obligation event answer `null`.
 */
export function unpaidMandatoryStatus(row: MandatoryProductEventRow, today: string): UnpaidMandatoryStatus | null {
  if (row.cancelled) return null;
  if (isNonObligationEvent(row.event_type) || row.event_type === 'waived_billing') return null;
  if (row.latest_tx_status == null && Number(row.is_scheduled) === 1) {
    const due = dateOnly(row.billing_date);
    return due != null && due <= today ? 'overdue' : null;
  }
  const status = deriveBillingEventStatus(row.event_type, row.latest_tx_status);
  if (status === 'failed') return 'failed';
  if (status === 'pending') return 'pending';
  return null;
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
  /** Members who attended at least one session in every one of the weeks. */
  top_trainers: number;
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
  attended: { member_id: number; at: string }[],
  weeks: UtcWindow[],
  activeMembers: number,
): AttendanceKpis {
  const perMember = new Map<number, Set<number>>();
  let total = 0;
  for (const a of attended) {
    const w = weeks.findIndex((x) => a.at >= x.from && a.at < x.to);
    if (w < 0) continue;
    total += 1;
    if (!perMember.has(a.member_id)) perMember.set(a.member_id, new Set());
    perMember.get(a.member_id)!.add(w);
  }
  const top = [...perMember.values()].filter((s) => s.size === weeks.length).length;
  const avg = activeMembers > 0 && weeks.length > 0 ? total / activeMembers / weeks.length : 0;
  return {
    top_trainers: weeks.length > 0 ? top : 0,
    average_classes_per_member_per_week: Math.round(avg * 100) / 100,
    weeks: weeks.length,
  };
}
