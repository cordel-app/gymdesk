/**
 * #3570 — which locale key a Billing Event's status reads under, decided once
 * for the list row and the expanded Details (which had spelled
 * `status_${status}` for itself and printed `billing_events_page.status_null`).
 *
 * Pure (no React, no `t()`): `null` means no badge — the status is absent or
 * one this app has no label for — so a caller never prints a missing key.
 */

// #2480 follow-up: `refunded` / `partially_refunded` are the API's display statuses of a paid event.
export const BILLING_EVENT_STATUS_VALUES = [
  'paid', 'failed', 'pending', 'scheduled', 'waived', 'cancelled', 'refunded', 'partially_refunded', 'expired_24h',
  // #3566: a due obligation the billing run did not collect (payer not on Automated).
  'overdue',
] as const;

export function billingEventStatusLabelKey(
  row: { status: string | null | undefined; event_type: string },
): string | null {
  if (row.event_type === 'waived_billing') return 'billing_events_page.status_waived';
  if (!row.status) return null;
  return (BILLING_EVENT_STATUS_VALUES as readonly string[]).includes(row.status)
    ? `billing_events_page.status_${row.status}`
    : null;
}

/**
 * #4166 — the Status filter's options: every primary Billing Event status, each
 * with its own label key. The one list the filter reads, so no option can be
 * offered without a label (the page's own partial map left `refunded`,
 * `partially_refunded`, `expired_24h` and `overdue` as blank checkboxes). The
 * Extended Status chips (Full / Partial Payment, Full / Partial Refund) are not
 * statuses and are never options here.
 */
export function billingEventStatusFilterOptions(): { value: string; labelKey: string }[] {
  return BILLING_EVENT_STATUS_VALUES.map((value) => ({ value, labelKey: `billing_events_page.status_${value}` }));
}

/**
 * #3864 — a Payment Transaction's own status (`payment_requests.status`) is shown
 * as stored, except `expired_24h`, which reads the same **Expired 24h** label as
 * the Billing Event it belongs to. `null` means print the stored value.
 */
export function transactionStatusLabelKey(status: string | null | undefined): string | null {
  return status === 'expired_24h' ? 'billing_events_page.status_expired_24h' : null;
}
