/**
 * #3865 — the 24-hour checkout expiry is the Billing Event's.
 *
 * A Billing Event that represents a hosted checkout (a Product Set's initial
 * event, a standalone purchase's or a cart's `product_purchase` event) carries
 * `billing_events.expires_at`: 24 hours after it was created, then 24 hours
 * after its latest Payment Transaction was created. The cleanup expires the
 * due ones (`expireDueCheckouts()` in `api/checkout-expiry.ts`). A NULL deadline
 * is an event that never expires this way (scheduled obligations, the staff
 * ledger, a staff stored-token charge). `page_token_expires` is a different
 * clock (the hosted page's 10 minutes) and never moves this one.
 */
export const CHECKOUT_EXPIRY_HOURS = 24;

/** The event types a checkout deadline may be written on. */
export const CHECKOUT_EVENT_TYPES = ['payment_recorded', 'product_purchase'] as const;

/**
 * The persisted statuses of an event still awaiting its checkout's money:
 * `pending` (an attempt open, or a Pending Payment set's event with none) and
 * `failed` (every attempt so far failed or its link expired, a retry still possible).
 */
export const OPEN_CHECKOUT_STATUSES = ['pending', 'failed'] as const;

/** The due-checkout predicate over a `billing_events` alias, by the database's UTC clock. */
export function dueCheckoutEventSql(alias = 'be'): string {
  const q = (xs: readonly string[]) => xs.map((x) => `'${x}'`).join(', ');
  return `${alias}.expires_at IS NOT NULL AND ${alias}.expires_at <= UTC_TIMESTAMP()
        AND ${alias}.cancelled_at IS NULL
        AND ${alias}.event_type IN (${q(CHECKOUT_EVENT_TYPES)})
        AND ${alias}.status IN (${q(OPEN_CHECKOUT_STATUSES)})`;
}
