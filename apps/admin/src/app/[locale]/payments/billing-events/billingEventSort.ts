/**
 * #3638: the Billing Events list's sort, as the page keeps it.
 *
 * The API sorts (`api/src/domain/billingEventListSort.ts`, mirrored keys
 * below); this module only maps a header click and the URL to the two query
 * parameters it sends, `sort` and `order` — the same `order` #779's failed
 * queue link already carries. It compares no rows.
 */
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
  'status',
  'normalized_payment_status',
  'actor',
] as const;

export type BillingEventSortKey = (typeof BILLING_EVENT_SORT_KEYS)[number];
export type SortDirection = 'asc' | 'desc';

export interface BillingEventSort {
  key: BillingEventSortKey;
  direction: SortDirection;
}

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

/** A header click: the same column reverses, another column starts ascending. */
export function nextSort(current: BillingEventSort, key: BillingEventSortKey): BillingEventSort {
  if (current.key === key) return { key, direction: current.direction === 'asc' ? 'desc' : 'asc' };
  return { key, direction: 'asc' };
}

/** The triangle beside the active header; nothing beside the others. */
export function sortIndicator(current: BillingEventSort, key: BillingEventSortKey): '▲' | '▼' | null {
  if (current.key !== key) return null;
  return current.direction === 'asc' ? '▲' : '▼';
}

/** `aria-sort` for a header cell. */
export function ariaSort(current: BillingEventSort, key: BillingEventSortKey): 'ascending' | 'descending' | undefined {
  if (current.key !== key) return undefined;
  return current.direction === 'asc' ? 'ascending' : 'descending';
}
