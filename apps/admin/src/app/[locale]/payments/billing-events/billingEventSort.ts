/**
 * #3638: the Billing Events list's sort, as the page keeps it.
 *
 * The API sorts (`api/src/domain/billingEventListSort.ts`, mirrored keys
 * below); this module only maps a header click and the URL to the two query
 * parameters it sends, `sort` and `order` — the same `order` #779's failed
 * queue link already carries. It compares no rows.
 */
import { ariaSort, nextSort, sortIndicator, type ListSort } from '@/lib/listSort';

export const BILLING_EVENT_SORT_KEYS = [
  'id',
  'member',
  'event_name',
  'payment_method',
  'attempts',
  'billing_date',
  'last_transaction',
  'created_at',
  'amount',
  'actual_amount',
  'status',
  'normalized_payment_status',
  'actor',
  'payer',
] as const;

export type BillingEventSortKey = (typeof BILLING_EVENT_SORT_KEYS)[number];
export type BillingEventSort = ListSort<BillingEventSortKey>;

/** The list's order before a header is clicked (the API's default too). */
export const DEFAULT_BILLING_EVENT_SORT: BillingEventSort = { key: 'billing_date', direction: 'desc' };

interface ParamReader { get(name: string): string | null }

function isSortKey(value: string | null): value is BillingEventSortKey {
  return value != null && (BILLING_EVENT_SORT_KEYS as readonly string[]).includes(value);
}

export function sortFromUrl(params: ParamReader): BillingEventSort {
  return {
    key: isSortKey(params.get('sort')) ? (params.get('sort') as BillingEventSortKey) : DEFAULT_BILLING_EVENT_SORT.key,
    direction: params.get('order') === 'asc' ? 'asc' : 'desc',
  };
}

/** Writes the sort into a query string, leaving the default out. */
export function appendSort(p: URLSearchParams, sort: BillingEventSort): void {
  if (sort.key !== DEFAULT_BILLING_EVENT_SORT.key) p.set('sort', sort.key);
  if (sort.direction === 'asc') p.set('order', 'asc');
}

// #3697: the click, the triangle and `aria-sort` are every sortable list's.
export { nextSort, sortIndicator, ariaSort };
