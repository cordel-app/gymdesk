/**
 * #4761 — which Billing Events still await a payment, as the Member card's Payments
 * tab and Home's payment alerts classify them. The one place the zero-amount rule
 * is decided, in TypeScript and in SQL. It classifies only: the event keeps its
 * stored status and amount, and still reads *Failed* wherever it is listed.
 *
 * **A failed payment of 0 owes nothing** (a rejected card verification, a free or
 * fully discounted charge), so it is not unresolved. The exclusion is exactly
 * `failed` with amount 0: an unknown amount (`NULL`) is not zero, and every other
 * status keeps its rule whatever the amount.
 */

/** The statuses of an event that still awaits a settlement; every other one is resolved. */
export const UNRESOLVED_BILLING_EVENT_STATUSES = ['scheduled', 'failed', 'overdue', 'pending'] as const;

export function isZeroAmountFailure(
  status: string | null | undefined,
  amount: number | string | null | undefined,
): boolean {
  return status === 'failed' && amount != null && Number(amount) === 0;
}

export function isUnresolvedBillingEvent(
  status: string | null | undefined,
  amount: number | string | null | undefined,
): boolean {
  return status != null
    && (UNRESOLVED_BILLING_EVENT_STATUSES as readonly string[]).includes(status)
    && !isZeroAmountFailure(status, amount);
}

/** `!isZeroAmountFailure()` in SQL, over a `billing_events` alias with a persisted status. */
export function notZeroAmountFailureSql(alias: string): string {
  return `(${alias}.status <> 'failed' OR ${alias}.amount IS NULL OR ${alias}.amount <> 0)`;
}
