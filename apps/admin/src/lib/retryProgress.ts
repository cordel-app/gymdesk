/**
 * #4906: the Attempts value of a Billing Event, as the API counts it: `1/6` is the first of the
 * six automatic retries, and the initial payment attempt is never one of them (`0/6` before any
 * retry). `—` on an event the billing run never retries (a checkout, a purchase).
 */
export interface RetryProgress {
  retry_count?: number | null;
  max_retries?: number | null;
}

export function retryProgressLabel(row: RetryProgress): string {
  return row.max_retries == null ? '—' : `${row.retry_count ?? 0}/${row.max_retries}`;
}
