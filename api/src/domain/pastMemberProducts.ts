// #3847 — which of a Member's one-time purchases the Admin's Members → Products tab lists
// under **Past Products** instead of the current Products list. Pure: dates are
// 'YYYY-MM-DD' strings in the gym's own calendar, every field the purchase's own stored copy.
//
// It decides nothing new: it is the two existing rules about when a paid purchase stops
// being held, asked together.
//  - A cancelled purchase is past from the day its cancellation takes effect
//    (`pastOwnPurchaseEndDate()`, #3539 — the Members App's Past Plans and Products rule).
//  - An uncancelled purchase is past once its last valid day has gone by
//    (`purchaseValidityState()` reads it `expired`, #1693).
// A purchase whose payment never completed (`status = 'cancelled'`), one in the cart or
// awaiting payment is never past: the member never held it.
//
// #3847 (reopened) — and a purchase whose payment never completed is not current either: it is a
// failed attempt, not a Product the member held, so the tab lists it in neither section
// (`memberProductSection()` answers `null`). Its Billing Event stays on the Payments tab.
//
// The recurring half (a line of the Active Product Set whose End Date has passed) is
// decided in SQL by `loadRecurringPurchases(…, { ended: true })`, under #3539's bound.

import { pastOwnPurchaseEndDate, type OwnPurchaseRow } from './memberOwnPurchases';
import { purchaseValidityState } from './productValidity';

/** The day a one-time purchase stopped being held when that day has gone by, else `null`. */
export function pastPurchaseEndDate(row: OwnPurchaseRow, today: string): string | null {
  if (row.status !== 'active') return null;
  if (row.cancelled_on) return pastOwnPurchaseEndDate(row, today);
  return purchaseValidityState(row, today) === 'expired' ? row.valid_until : null;
}

export type MemberProductSection = 'current' | 'past';

/**
 * #3847 — the one section a one-time purchase is listed in on the Admin's Members → Products tab:
 * `past` once it stopped being held (`pastPurchaseEndDate()`), `null` for a purchase whose payment
 * never completed (`status = 'cancelled'`, an unpaid attempt the member never held), else `current`
 * (In Cart, Pending payment, Active, cancelling at its end date).
 */
export function memberProductSection(row: OwnPurchaseRow, today: string): MemberProductSection | null {
  if (row.status === 'cancelled') return null;
  return pastPurchaseEndDate(row, today) ? 'past' : 'current';
}
