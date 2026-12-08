/**
 * #4122: *Refresh payment status* — which message a failed refresh reads as.
 * Pure: the API decides which transaction may be refreshed (`can_refresh_status`
 * on a transaction, `refresh_status_transaction_id` on a Billing Event) and
 * what the provider answered; this only words a refusal.
 */

const KNOWN_ERRORS = ['lookup_failed', 'not_refreshable', 'payment_mismatch'] as const;

/** The `billing_events_page` key for a refresh error (`err.body.error`), never a raw code. */
export function refreshStatusErrorKey(err: unknown): string {
  const code = (err as { body?: { error?: unknown } } | null)?.body?.error;
  return typeof code === 'string' && (KNOWN_ERRORS as readonly string[]).includes(code)
    ? `refresh_status_error_${code}`
    : 'refresh_status_error_generic';
}

/** The route a refresh posts to: one transaction, or a Billing Event's latest transaction. */
export function refreshStatusPath(target: { transactionId: number } | { billingEventId: number }): string {
  return 'transactionId' in target
    ? `/payments/transactions/${target.transactionId}/refresh-status`
    : `/payments/billing-events/${target.billingEventId}/refresh-status`;
}
