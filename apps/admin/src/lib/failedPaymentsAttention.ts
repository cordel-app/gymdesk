/**
 * #779: failed payments awaiting a staff decision.
 *
 * The API owns the definition (`GET /payments/billing-events/attention`, the
 * Billing Events whose derived status is `failed`); this file names the one place
 * the dashboard card sends the staff to. #3639 removed the sidebar badge.
 */

export interface FailedPaymentsAttention {
  count: number;
  oldest_created_at: string | null;
}

/**
 * The work queue: Billing Events filtered by `failed`, oldest first. The list
 * *is* the queue, so there is no page of its own.
 */
export function failedPaymentsQueueHref(locale: string): string {
  return `/${locale}/payments/billing-events?status=failed&order=asc`;
}
