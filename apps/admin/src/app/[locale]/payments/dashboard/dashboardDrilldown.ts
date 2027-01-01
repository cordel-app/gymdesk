// #4453 — where each figure of Payments → Dashboard opens the Billing Events list.
//
// Pure: no `t()`, no fetch. Every link is built through the Billing Events page's
// own URL contract (`filtersToUrl()`), so the list opens with its filter controls
// showing exactly the window and statuses the figure was counted over. The windows
// and the cards' statuses are the API's (`GET /payments/dashboard/summary`); this
// module never re-derives a month in the browser.

import {
  type BillingEventFilters, EMPTY_BILLING_EVENT_FILTERS, filtersToUrl,
} from '../billing-events/billingEventFilters';
import type { MonthlyBillingRow } from './monthlyBillingView';

/** The Billing Events list opened with these filters (everything else empty). */
export function billingEventsHref(locale: string, filters: Partial<BillingEventFilters>): string {
  const query = filtersToUrl({ ...EMPTY_BILLING_EVENT_FILTERS, ...filters }).toString();
  return `/${locale}/payments/billing-events${query ? `?${query}` : ''}`;
}

/**
 * The persisted statuses a month's bar adds up (`domain/monthlyBillingChart.ts`):
 * every month counts the events still owed in it; the current month also counts
 * the payments collected in it.
 */
const STILL_OWED = ['scheduled', 'pending', 'failed', 'overdue'];

export function monthDrilldownStatuses(row: MonthlyBillingRow, today: string): string[] {
  const current = row.start <= today && today <= row.end;
  return current ? [...STILL_OWED, 'paid'] : STILL_OWED;
}

/**
 * A month links to the list only when the list can show what its bar adds up: a month that
 * holds only forecast (obligations not persisted yet) has no Billing Event to show.
 */
export function isMonthDrillable(row: MonthlyBillingRow): boolean {
  return row.paid + row.scheduled > 0;
}

export function monthDrilldownHref(locale: string, row: MonthlyBillingRow, today: string): string {
  return billingEventsHref(locale, { from: row.start, to: row.end, status: monthDrilldownStatuses(row, today) });
}

/** A member's failed and overdue Billing Events, by their id (never their name alone). */
export function memberDebtHref(
  locale: string, member: { member_id: number; member_name: string | null }, statuses: string[],
): string {
  return billingEventsHref(locale, {
    memberId: member.member_id, memberName: member.member_name ?? '', status: statuses,
  });
}

/** A ranking bar's width, in percent of the largest debt (at least a sliver, so it is visible). */
export function debtBarPercent(amount: number, max: number): number {
  if (!(max > 0) || !(amount > 0)) return 0;
  return Math.max(2, Math.round((amount / max) * 1000) / 10);
}
