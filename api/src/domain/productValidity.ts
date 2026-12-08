// #1693 — when a purchased Product stops being valid, and what a cancellation
// does to that. Pure: dates are 'YYYY-MM-DD' strings in the gym's own calendar.
//
// Rules (the issue leaves them open; these reuse what the product already has):
//  1. An explicit `validity_days` on the Product wins: valid for that many days,
//     the purchase day included, so the last day is purchase + (days - 1).
//     Since #4092 only a non-recurring frequency reads it: a recurring Product's
//     validity is its billing period, whatever `validity_days` a row still holds.
//  2. Otherwise a recurring-period frequency gives the period the purchase paid
//     for: `month` → one calendar month (Oct 1 → Oct 31, Oct 15 → Nov 14),
//     `four_weeks` → 28 days, `year` → one year; the last day is the day before
//     the period would renew.
//  3. Otherwise (`once`, legacy `per_session`, ...) there is no defined validity:
//     `valid_until` is NULL and the product does not expire by itself.
// A cancellation never moves a defined end date. With none, the entitlement
// ends the day it is cancelled.

import { DateTime } from 'luxon';

/** The frequencies whose billing period is the validity (rule 2), never `validity_days`. */
const RECURRING_VALIDITY_FREQUENCIES: ReadonlySet<string> = new Set(['four_weeks', '4_weeks', 'month', 'year']);

/**
 * #4092 — a Product's Validity (days) is configurable only for a Once Product;
 * every other frequency (recurring, legacy, none) stores none.
 */
export function productValidityDaysAllowed(billingFrequency: string | null | undefined): boolean {
  return billingFrequency === 'once';
}

/**
 * #4092 — what a Product write stores in `validity_days`, given the frequency
 * the row has after the write: `undefined` keeps the stored value, `null`
 * clears it (no expiry, read as —). A frequency other than Once always clears
 * it, whatever was sent; for Once, absent keeps, `null`/'' clears and a
 * non-negative integer sets. Anything else is a 400, never a coercion.
 */
export function decideProductValidityDays(input: {
  billingFrequency: string | null | undefined;
  requested: unknown;
}): { ok: true; value: number | null | undefined } | { ok: false; error: string } {
  const r = input.requested;
  if (r !== undefined && r !== null && r !== '') {
    const n = Number(r);
    if (typeof r === 'boolean' || !Number.isInteger(n) || n < 0) {
      return { ok: false, error: 'validity_days must be a non-negative integer' };
    }
    if (productValidityDaysAllowed(input.billingFrequency)) return { ok: true, value: n };
  }
  if (!productValidityDaysAllowed(input.billingFrequency)) return { ok: true, value: null };
  if (r === undefined) return { ok: true, value: undefined };
  return { ok: true, value: null };
}

export function computeValidUntil(input: {
  purchasedOn: string;
  validityDays: number | null;
  billingFrequency: string | null;
}): string | null {
  const start = DateTime.fromISO(input.purchasedOn, { zone: 'utc' });
  if (!start.isValid) return null;
  const days = input.validityDays;
  if (!RECURRING_VALIDITY_FREQUENCIES.has(input.billingFrequency ?? '')
    && days != null && Number.isInteger(days) && days > 0) {
    return start.plus({ days: days - 1 }).toISODate();
  }
  switch (input.billingFrequency) {
    case 'month':
      return start.plus({ months: 1, days: -1 }).toISODate();
    case 'four_weeks':
    case '4_weeks':
      return start.plus({ days: 27 }).toISODate();
    case 'year':
      return start.plus({ years: 1, days: -1 }).toISODate();
    default:
      return null;
  }
}

/** The end date once a cancellation is recorded on `today`. */
export function endDateOnCancel(validUntil: string | null, today: string): string {
  return validUntil ?? today;
}

export type PurchaseValidityState = 'in_cart' | 'pending' | 'failed' | 'active' | 'cancelled' | 'expired';

/**
 * A cancelled purchase stays valid through its end date, inclusive; it is
 * `expired` only from the day after. Cancelled and expired are different facts.
 */
export function purchaseValidityState(row: {
  status: string;
  valid_until: string | null;
  cancelled_on: string | null;
}, today: string): PurchaseValidityState {
  if (row.status === 'in_cart') return 'in_cart';
  if (row.status === 'pending_payment') return 'pending';
  if (row.status !== 'active') return 'failed';
  if (row.valid_until && row.valid_until < today) return 'expired';
  return row.cancelled_on ? 'cancelled' : 'active';
}
