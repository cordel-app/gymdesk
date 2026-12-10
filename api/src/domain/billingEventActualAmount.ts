/**
 * #4221: a Billing Event's **Actual Amount** — the money it has really
 * collected, net of what was given back. This is the one place it is spelled.
 *
 * It is read from the event's Payment Transactions and their final outcomes,
 * never from the event's own `amount` or `attempt_count`:
 *
 * - every `completed` payment attempt of the event counts once (a retry is its
 *   own row with its own outcome, so a failed, pending, expired or cancelled
 *   attempt adds nothing and a successful one is never counted twice);
 * - a waiver (`method = 'waive'`, a 0.00 attempt, #1459) is not money received;
 * - every `completed` refund of one of those attempts is subtracted (a refund
 *   carries no `billing_event_id`, #2480, so it is reached through the attempt
 *   it refunds); a pending or failed refund subtracts nothing;
 * - the result never reads below 0.
 *
 * `amount` stays the event's original, intended amount. Display only: nothing
 * prices, settles or decides an action from this figure.
 */
export function actualAmountSql(eventAlias: string): string {
  return `GREATEST(0,
    COALESCE((SELECT SUM(apr.amount) FROM payment_requests apr
               WHERE apr.billing_event_id = ${eventAlias}.id
                 AND apr.status = 'completed'
                 AND COALESCE(apr.transaction_type, 'payment') <> 'refund'
                 AND COALESCE(apr.method, 'provider') <> 'waive'), 0)
    - COALESCE((SELECT SUM(arf.amount) FROM payment_requests arf
                 JOIN payment_requests aor ON aor.id = arf.refund_of_payment_request_id
                WHERE aor.billing_event_id = ${eventAlias}.id
                  AND arf.transaction_type = 'refund'
                  AND arf.status = 'completed'), 0))`;
}

/** The SQL value as the list reports it: a two-decimal string, like `amount`. */
export function formatActualAmount(value: string | number | null | undefined): string {
  const n = Number(value ?? 0);
  return (Number.isFinite(n) ? Math.max(0, n) : 0).toFixed(2);
}
