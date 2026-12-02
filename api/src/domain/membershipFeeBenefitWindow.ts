// #3777 — how long a Promotion's Membership Fee Benefit lasts, when its Duration is counted in the
// assigned Plan's billing periods.
//
// Until #3777 the Duration was a count of **calendar months** bounded by the Promotion's own
// Free / Paid / Bonus timeline (#625, #635 stage 12 answer (a)): a Promotion with no months
// discounted nothing. The owner's answer on #3777 changes that for every application made from now on:
//
//   1. The Duration is the benefit's own: it is counted in billing periods of the assigned plan's
//      cadence and applies even when the Promotion has no Free / Paid / Bonus months.
//   2. The discount applies from the start, the initial prorated charge included, and whether that
//      partial first stretch *consumes* one of the periods is decided by the midpoint of the billing
//      cycle it falls in: a start in the first half consumes it, a start on or after the midpoint
//      does not (monthly: the 15th does not consume; 4 weeks: two weeks in does not).
//   3. When the Promotion does have a Free / Paid / Bonus timeline, the discount still never
//      outlasts it.
//   4. An application made before #3777 keeps reading its stored Duration in calendar months: its
//      snapshot carries no unit, and `months` is what that means.
//
// This module is the one place the unit vocabulary and the window are decided. Pure: no database,
// no clock. Dates are `YYYY-MM-DD`, computed in UTC.

import { advanceBillingDate, type BillingDateUnit } from './billingDate';
import { calendarAnchorOnOrBefore, type CalendarCadence } from './calendarSchedule';

/** What a stored Membership Fee Benefit Duration counts. */
export const MEMBERSHIP_FEE_DURATION_UNITS = ['months', 'billing_periods'] as const;
export type MembershipFeeDurationUnit = (typeof MEMBERSHIP_FEE_DURATION_UNITS)[number];

/**
 * The unit the Promotion catalogue's Duration is counted in since #3777, and therefore the unit an
 * application frozen from it (or a Draft reference read from it) carries.
 */
export const CATALOGUE_MEMBERSHIP_FEE_DURATION_UNIT: MembershipFeeDurationUnit = 'billing_periods';

/** A stored unit, read back: anything but `billing_periods` is a pre-#3777 snapshot, i.e. months. */
export function toMembershipFeeDurationUnit(raw: unknown): MembershipFeeDurationUnit {
  return raw === 'billing_periods' ? 'billing_periods' : 'months';
}

/**
 * The longest Duration a Membership Fee Benefit may be configured with. Not a business rule of its
 * own — a guard against an absurd value — and the one the Admin's selector offers up to.
 */
export const MAX_MEMBERSHIP_FEE_DURATION_PERIODS = 36;

const DAY_MS = 86_400_000;

function toUtc(date: string): number {
  const [y, m, d] = date.slice(0, 10).split('-').map(Number);
  return Date.UTC(y, m - 1, d);
}

function daysBetween(from: string, to: string): number {
  return Math.round((toUtc(to) - toUtc(from)) / DAY_MS);
}

function advance(date: string, cadence: CalendarCadence, cycles: number): string {
  let d = date;
  for (let i = 0; i < cycles; i++) d = advanceBillingDate(d, Number(cadence.interval), cadence.unit as BillingDateUnit);
  return d;
}

/**
 * How many days into a billing cycle the midpoint falls: a start fewer than this many days after
 * the cycle's grid date consumes the cycle, one on or after it does not. Monthly is the owner's
 * "the 15th does not consume" (14 days after the 1st, whatever the month's length); every other
 * cadence is half its own length, rounded down (4 weeks: 14 days, as the owner states).
 */
export function membershipFeeCutoffDays(cadence: CalendarCadence, cycleStart: string, cycleEnd: string): number {
  if (Number(cadence.interval) === 1 && cadence.unit === 'month') return 14;
  return Math.floor(daysBetween(cycleStart, cycleEnd) / 2);
}

/**
 * The first date the benefit no longer applies to (exclusive), for a Duration of `periods` billing
 * periods counted from `start` on `cadence`'s billing calendar.
 *
 * A start on a grid date opens a whole period, which is the first of the `periods`. A start between
 * two grid dates opens a partial stretch up to the next grid date: in the first half of that cycle
 * it consumes one period, from the midpoint on it does not, so the benefit then runs for `periods`
 * whole periods after the stretch.
 */
export function membershipFeeBenefitWindowEnd(cadence: CalendarCadence, start: string, periods: number): string {
  const n = Math.max(0, Math.trunc(periods));
  const day = start.slice(0, 10);
  const gridStart = calendarAnchorOnOrBefore(cadence, day);
  if (gridStart === day) return advance(day, cadence, n);
  const nextGrid = advance(gridStart, cadence, 1);
  const consumes = daysBetween(gridStart, day) < membershipFeeCutoffDays(cadence, gridStart, nextGrid);
  if (n === 0) return day;
  return advance(nextGrid, cadence, consumes ? n - 1 : n);
}
