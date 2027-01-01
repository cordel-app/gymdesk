/**
 * #3638: which column the Billing Events list is sorted by, and how.
 *
 * `GET /payments/billing-events` builds every row of the filtered list before
 * it pages it (the status is derived per row), so the sort runs over that one
 * list and the page is cut afterwards: a sort never narrows, widens or resets a
 * filter, and paging walks the sorted list. This module is the one place a sort
 * key is named and compared; the page only asks for one.
 *
 * Rules: a missing value (`null`, blank text) sorts last in both directions, so
 * reversing a column never brings the empty rows to the top; text compares
 * case-insensitively; ties fall back to the event id in the same direction, so
 * a page boundary is stable. Status sorts by the stored status value, never by
 * a translated label, so the order does not change with the language.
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
  'actual_amount',
  'status',
  'normalized_payment_status',
  'actor',
  // #4669: the recorded payer's Member name (the list's *Payer* column).
  'payer',
] as const;

export type BillingEventSortKey = (typeof BILLING_EVENT_SORT_KEYS)[number];
export type SortDirection = 'asc' | 'desc';

/** The list's order before anyone clicks a header (#779's `order` still flips it). */
export const DEFAULT_BILLING_EVENT_SORT: BillingEventSortKey = 'billing_date';

/** The fields of a list row a sort reads. */
export interface SortableBillingEventRow {
  id: number | null;
  member_name: string | null;
  name: string | null;
  plan_name: string | null;
  payment_method_name: string | null;
  /** #4906: the retries the Attempts column shows. */
  retry_count: number;
  billing_date: string;
  last_transaction_at: string | null;
  created_at: string | null;
  amount: string | null;
  /** #4221: the net money collected; absent on a row built before it (sorts last). */
  actual_amount?: string | null;
  status: string | null;
  normalized_payment_status: string | null;
  actor: string | null;
  actor_is_job: boolean;
  /** #4669: the recorded payer's Member name; absent or null with none recorded (sorts last). */
  payer_name?: string | null;
}

/** The wording a job reads under (`billing_events_page.actor_job`), for ordering only. */
const JOB_ACTOR_SORT_VALUE = 'system';

type SortValue = string | number | null;

function text(value: string | null | undefined): string | null {
  if (value == null) return null;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed.toLocaleLowerCase('en');
}

function num(value: string | number | null | undefined): number | null {
  if (value == null || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function sortValue(row: SortableBillingEventRow, key: BillingEventSortKey): SortValue {
  switch (key) {
    case 'id': return row.id;
    case 'member': return text(row.member_name);
    // The name the list shows (`billingEventDisplayName()`).
    case 'event_name': return text(row.name ?? row.plan_name);
    case 'payment_method': return text(row.payment_method_name);
    case 'attempts': return row.retry_count;
    // ISO strings compare in time order.
    case 'billing_date': return row.billing_date || null;
    case 'last_transaction': return row.last_transaction_at;
    case 'created_at': return row.created_at;
    case 'amount': return num(row.amount);
    case 'actual_amount': return num(row.actual_amount);
    case 'status': return text(row.status);
    case 'normalized_payment_status': return text(row.normalized_payment_status);
    case 'actor': return row.actor_is_job ? JOB_ACTOR_SORT_VALUE : text(row.actor);
    case 'payer': return text(row.payer_name);
  }
}

function compareValues(a: SortValue, b: SortValue): number {
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  const sa = String(a);
  const sb = String(b);
  return sa < sb ? -1 : sa > sb ? 1 : 0;
}

/** A comparator for `Array.prototype.sort`, by `key` in `direction`. */
export function billingEventComparator(
  key: BillingEventSortKey,
  direction: SortDirection,
): (a: SortableBillingEventRow, b: SortableBillingEventRow) => number {
  const sign = direction === 'asc' ? 1 : -1;
  return (a, b) => {
    const va = sortValue(a, key);
    const vb = sortValue(b, key);
    if (va == null && vb != null) return 1;
    if (vb == null && va != null) return -1;
    if (va != null && vb != null) {
      const c = compareValues(va, vb);
      if (c !== 0) return c * sign;
    }
    return ((a.id ?? 0) - (b.id ?? 0)) * sign;
  };
}
