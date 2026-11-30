// #918 — a Membership Plan **Session Benefit** carries a Frequency of its own:
// the period on which the included sessions are renewed.
//
//   SESSION BENEFITS
//   PRODUCT                   QUANTITY   FREQUENCY   BENEFIT
//   Personal Training Class      2       Weekly      Waive
//
// reads "2 Personal Training Classes every week, included in the membership".
//
// **Why this is its own option set, and not the Product's.** A Product
// Item's `billing_frequency` (`domain/productFrequency.ts`) answers "how
// often is this item *priced*", and #821 deliberately retired `week` from that
// surface: nobody sells a weekly locker rental. The question here is a
// different one — how often an *allowance* renews — and the ticket thread's Q2
// answer is explicit that weekly is exactly the case it exists for ("It is the
// way to cover 1 session per week or 2 sessions per week. Products cannot
// be purchased per weeks"). So `week` is offered here without being un-retired
// over there, and `per_session` is not offered at all: it is not a period, and
// it is being removed from the Product surface in #945.
//
// `once` is offered and means what the thread says it means — "Once will take
// place once. At the beginning of the assignment" — which is also what a
// Session Benefit stored before this ticket does. `null` (the dropdown's `—`)
// is the backwards-compatible default every existing row keeps and behaves
// identically; the two are kept distinct because an explicit `Once` is a
// statement the gym made and `—` is the absence of one.
//
// A new value goes in **two** places: `SESSION_BENEFIT_FREQUENCIES` below and
// the `chk_<table>_frequency` CHECK beside it (current definition: migration
// 205), which `session-benefit-frequency.unit.test.ts` asserts agree. The
// browser's mirror is `apps/admin/src/lib/sessionBenefitFrequency.ts`.

import { advanceBillingDate, BillingDateUnit } from './billingDate';
import { calendarAnchorOnOrBefore, FOUR_WEEK_GRID_EPOCH } from './calendarSchedule';

/** What a Session Benefit's Frequency may be configured with, in dropdown order. */
export const SESSION_BENEFIT_FREQUENCIES = ['once', 'week', 'four_weeks', 'month', 'year'] as const;

export type SessionBenefitFrequency = (typeof SESSION_BENEFIT_FREQUENCIES)[number];

/** The ones that renew: everything but `once`, which happens at the start and never again. */
export const RENEWING_SESSION_BENEFIT_FREQUENCIES: readonly SessionBenefitFrequency[] =
  SESSION_BENEFIT_FREQUENCIES.filter((f) => f !== 'once');

export function isSessionBenefitFrequency(value: unknown): value is SessionBenefitFrequency {
  return typeof value === 'string'
    && (SESSION_BENEFIT_FREQUENCIES as readonly string[]).includes(value);
}

/**
 * Whether this frequency renews the allowance — i.e. whether the Billing Event
 * Simulation projects the line over time instead of once at the start. `null`
 * and `once` are the same answer here, which is what keeps every Session
 * Benefit stored before #918 projecting exactly as it did.
 */
export function isRenewingSessionFrequency(value: unknown): value is SessionBenefitFrequency {
  return isSessionBenefitFrequency(value) && value !== 'once';
}

/** A stored column value, normalized: a known frequency or `null`. */
export function toSessionBenefitFrequency(value: unknown): SessionBenefitFrequency | null {
  return isSessionBenefitFrequency(value) ? value : null;
}

/** `once, week, four_weeks, month, year` — for a route's 400 message. */
export function describeSessionBenefitFrequencies(): string {
  return SESSION_BENEFIT_FREQUENCIES.join(', ');
}

/**
 * What a replace-all `PUT` should do with one line's Frequency.
 *
 * The three answers are #896's, for #896's reason: the six benefit section
 * `PUT`s are replace-all, so a client that sends `product_id` + `quantity`
 * alone — the Assigned Plan snapshot editor, a mandatory item re-added by
 * `withMandatoryBenefits()`, any caller written before this ticket — must keep
 * the Frequency the line is stored with rather than silently clearing it.
 *
 *   `keep`  — the request named no Frequency at all.
 *   `set`   — an explicit value, or `null` for the dropdown's `—`.
 *   `error` — anything else, which is a 400 and never a coercion.
 */
export type SessionFrequencyInput =
  | { keep: true; frequency?: undefined; error?: undefined }
  | { keep: false; frequency: SessionBenefitFrequency | null; error?: undefined }
  | { keep?: undefined; frequency?: undefined; error: string };

export function parseSessionBenefitFrequencyInput(item: unknown): SessionFrequencyInput {
  const raw = (item as { frequency?: unknown } | null | undefined)?.frequency;
  if (raw === undefined) return { keep: true };
  // `—` arrives as an empty string from the select and as `null` from a client
  // that normalizes it; both mean "no frequency", explicitly chosen.
  if (raw === null || raw === '') return { keep: false, frequency: null };
  if (isSessionBenefitFrequency(raw)) return { keep: false, frequency: raw };
  return { error: `frequency must be one of: ${describeSessionBenefitFrequencies()}` };
}

/** One renewal step of each frequency, in `advanceBillingDate()`'s vocabulary. */
const RENEWAL_STEP: Record<SessionBenefitFrequency, { interval: number; unit: BillingDateUnit }> = {
  // `once` never steps; it is here so the record is exhaustive and a new
  // frequency cannot be added without deciding its step.
  once: { interval: 0, unit: 'day' },
  week: { interval: 7, unit: 'day' },
  // 4-week billing is 28 days — never approximated as a month (#634 §10).
  four_weeks: { interval: 28, unit: 'day' },
  month: { interval: 1, unit: 'month' },
  year: { interval: 1, unit: 'year' },
};

/** Bounded so a degenerate anchor/period can never spin the projection. */
const MAX_RENEWAL_SCAN = 2000;

/**
 * How many renewals of `frequency` fall inside `[periodStart, periodEnd)`, on
 * the schedule anchored at `anchor`.
 *
 * This is what the ticket thread's Q1 answer asks for: the Billing Event
 * Simulation does not list one line per week, it **summarises the allowance on
 * the billing event it falls in** — "if 4 weeks → 4x2 sessions | 50% Discount |
 * 200€ (8 x 50€ x 50%)", "if 1 month → num_weeks_month x 2".
 *
 * The renewals are one schedule from the assignment's own start date rather
 * than from each cycle's start, so a weekly allowance on monthly billing
 * reports the 5 renewals that genuinely fall in a 31-day cycle beginning on the
 * 1st and the 4 that fall in the next — the same arithmetic a gym would do by
 * hand, and never a fractional "4.35 weeks".
 *
 * A period that contains no renewal answers 0, and the caller decides what that
 * means (the projection omits the line rather than showing an allowance of 0).
 */
export function renewalsInPeriod(
  anchor: string,
  periodStart: string,
  periodEnd: string,
  frequency: SessionBenefitFrequency | null,
): number {
  if (!isRenewingSessionFrequency(frequency)) return 0;
  if (periodEnd <= periodStart) return 0;
  const { interval, unit } = RENEWAL_STEP[frequency];
  let cursor = anchor;
  let count = 0;
  for (let steps = 0; steps < MAX_RENEWAL_SCAN && cursor < periodEnd; steps++) {
    if (cursor >= periodStart) count++;
    const next = advanceBillingDate(cursor, interval, unit);
    if (next <= cursor) break;
    cursor = next;
  }
  return count;
}

/**
 * #1227 stage 2: the renewal dates of `frequency` on the schedule anchored at
 * `anchor`, strictly after `after` and no later than `through` (all
 * `YYYY-MM-DD`). The anchor itself is not a renewal — the line's own quantity
 * already covers the start date — which is the same schedule `renewalsInPeriod`
 * counts, so the nightly renewal and the Billing Event Simulation agree.
 */
export function renewalDatesThrough(
  anchor: string,
  after: string,
  through: string,
  frequency: SessionBenefitFrequency | null,
): string[] {
  if (!isRenewingSessionFrequency(frequency)) return [];
  const { interval, unit } = RENEWAL_STEP[frequency];
  const dates: string[] = [];
  let cursor = advanceBillingDate(anchor, interval, unit);
  for (let steps = 0; steps < MAX_RENEWAL_SCAN && cursor <= through; steps++) {
    if (cursor > after) dates.push(cursor);
    const next = advanceBillingDate(cursor, interval, unit);
    if (next <= cursor) break;
    cursor = next;
  }
  return dates;
}

// #3306 — a Session Product whose own `billing_frequency` names a renewing
// period **decides** the Session Benefit's Frequency: the Plan's row shows it
// read-only and the server writes it whatever the request says, so a Plan
// cannot carry a renewal that contradicts the Product it renews. A Product with
// no period (`once` — a package bought once, the default Personal Training
// package —, the legacy `per_session`, or none) leaves the Frequency the
// Plan's own choice, exactly as #918 made it: locking those to `Once` would
// make the weekly allowance #918 exists for impossible, because `week` is
// retired from the Product surface (#821).
//
// This is the one place the rule lives: `productSessionFrequency()` for code,
// `effectiveSessionFrequencySql()` for the two snapshot copies that read the
// Plan's rows in SQL. The admin mirrors it in `lib/sessionBenefitFrequency.ts`.

/** Product frequencies that decide a Session Benefit's Frequency, mapped onto it. */
const PRODUCT_DECIDED_SESSION_FREQUENCY: Record<string, SessionBenefitFrequency> = {
  week: 'week',
  four_weeks: 'four_weeks',
  month: 'month',
  year: 'year',
};

/** The Frequency a Session Product decides, or `null` when it leaves it to the Plan. */
export function productSessionFrequency(
  productBillingFrequency: string | null | undefined,
): SessionBenefitFrequency | null {
  if (!productBillingFrequency) return null;
  return PRODUCT_DECIDED_SESSION_FREQUENCY[productBillingFrequency] ?? null;
}

/** The Frequency a Session Benefit line carries: the Product's when it decides one, else the line's own. */
export function effectiveSessionFrequency(
  productBillingFrequency: string | null | undefined,
  configured: unknown,
): SessionBenefitFrequency | null {
  return productSessionFrequency(productBillingFrequency) ?? toSessionBenefitFrequency(configured);
}

/** `effectiveSessionFrequency()` in SQL, over a Product's frequency column and the line's own. */
export function effectiveSessionFrequencySql(productFrequencyCol: string, lineFrequencyCol: string): string {
  const decided = Object.keys(PRODUCT_DECIDED_SESSION_FREQUENCY).map((f) => `'${f}'`).join(', ');
  return `CASE WHEN ${productFrequencyCol} IN (${decided}) THEN ${productFrequencyCol} ELSE ${lineFrequencyCol} END`;
}

// #3687 — a Session Benefit renewing **every 4 weeks** follows the gym's 4-week
// billing grid (`FOUR_WEEK_GRID_EPOCH`, #2125 M5c), never the Membership Plan's
// own cadence nor the member's start date: its renewals fall on the grid dates
// after the start, and a start between two grid dates is granted a prorated
// first allowance — the share of the 28 days it covers, rounded **up** to a
// whole session. Every other Frequency keeps the start-date schedule #918 and
// #1227 gave it.
//
// The rule applies to assignments starting on or after
// `SESSION_GRID_ALIGNMENT_FROM`: an existing contract keeps the schedule it was
// billed and granted on, so no balance or paid allowance moves retroactively.
// This is the one place it is decided — the billing engine, the renewal run and
// the wallet's SQL (`initialSessionAllowanceSql()`) all ask it.

/** The first assignment start date the 4-week grid alignment applies to. */
export const SESSION_GRID_ALIGNMENT_FROM = '2026-12-01';

const FOUR_WEEK_DAYS = 28;

/** Whether a Session Benefit of `frequency` on an assignment starting `startsAt` follows the 4-week grid. */
export function alignsToFourWeekGrid(startsAt: string, frequency: SessionBenefitFrequency | null): boolean {
  return frequency === 'four_weeks' && startsAt.slice(0, 10) >= SESSION_GRID_ALIGNMENT_FROM;
}

/**
 * The anchor its renewal schedule is counted from: the grid date on or before
 * the start for an aligned line (so the first renewal is the next grid date),
 * else the start date itself.
 */
export function sessionRenewalAnchor(startsAt: string, frequency: SessionBenefitFrequency | null): string {
  const day = startsAt.slice(0, 10);
  return alignsToFourWeekGrid(day, frequency) ? calendarAnchorOnOrBefore({ interval: 4, unit: 'week' }, day) : day;
}

/**
 * The partial first period of an aligned line: the days from the start to the
 * next grid date out of 28, or `null` when the line is not aligned or starts on
 * a grid date (a whole period).
 */
export function initialSessionStretch(
  startsAt: string, frequency: SessionBenefitFrequency | null,
): { days: number; periodDays: number; nextGridDate: string } | null {
  const day = startsAt.slice(0, 10);
  const anchor = sessionRenewalAnchor(day, frequency);
  if (anchor === day) return null;
  const nextGridDate = advanceBillingDate(anchor, FOUR_WEEK_DAYS, 'day');
  const days = Math.round((Date.parse(`${nextGridDate}T00:00:00Z`) - Date.parse(`${day}T00:00:00Z`)) / 86_400_000);
  return { days, periodDays: FOUR_WEEK_DAYS, nextGridDate };
}

/** Sessions granted on the start date: the line's quantity, prorated and rounded up for a partial grid period. */
export function initialSessionAllowance(
  quantity: number, startsAt: string, frequency: SessionBenefitFrequency | null,
): number {
  const stretch = initialSessionStretch(startsAt, frequency);
  if (!stretch || !(quantity > 0)) return quantity;
  return Math.ceil((quantity * stretch.days) / stretch.periodDays);
}

/**
 * `initialSessionAllowance()` in SQL, for the wallet's `plan_session` grant.
 * `startsCol` is a DATE/DATETIME, `frequencyCol` the line's stored Frequency,
 * `quantityCol` its quantity.
 */
export function initialSessionAllowanceSql(startsCol: string, frequencyCol: string, quantityCol: string): string {
  const offset = `MOD(MOD(DATEDIFF(${startsCol}, '${FOUR_WEEK_GRID_EPOCH}'), ${FOUR_WEEK_DAYS}) + ${FOUR_WEEK_DAYS}, ${FOUR_WEEK_DAYS})`;
  return `(CASE WHEN ${frequencyCol} = 'four_weeks' AND DATE(${startsCol}) >= '${SESSION_GRID_ALIGNMENT_FROM}' AND ${offset} > 0
    THEN CEIL(${quantityCol} * (${FOUR_WEEK_DAYS} - ${offset}) / ${FOUR_WEEK_DAYS})
    ELSE ${quantityCol} END)`;
}
