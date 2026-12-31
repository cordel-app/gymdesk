/**
 * #4906 — the automatic retry schedule of a failed Billing Event, in one place.
 *
 * The billing run makes one **initial attempt** and, while the provider keeps
 * rejecting it, up to `MAX_AUTOMATIC_RETRIES` **retries**. The initial attempt is
 * never counted as a retry. Each retry waits its interval, in UTC calendar days,
 * from the attempt before it: the first one waits nothing and is made in the same
 * run that saw the rejection.
 *
 * Only the run's own provider attempts count (`source = 'billing_run'`): a staff
 * Retry, a Pay now or a payment link neither uses up a retry nor moves the schedule.
 * The count is read off the attempt rows, never stored a second time.
 *
 * Pure. Whether an attempt may be made at all (pending, in flight, unknown, already
 * settled) is `chargeGuard()`'s question, asked first.
 */

/** Days between each retry and the attempt before it: retry 1 is `[0]`, retry 6 is `[5]`. */
export const RETRY_INTERVAL_DAYS = [0, 1, 1, 1, 4, 7] as const;

export const MAX_AUTOMATIC_RETRIES = RETRY_INTERVAL_DAYS.length;

/** The Billing Event types the run collects, before and after it settles them. */
const RUN_EVENT_TYPES = ['charge_created', 'failed_billing', 'recurring_payment', 'waived_billing'];

/** The run's own provider attempts on the event aliased `alias`, as a scalar subquery. */
export function runAttemptCountSql(alias = 'be'): string {
  return `(SELECT COUNT(*) FROM payment_requests pr_r
            WHERE pr_r.billing_event_id = ${alias}.id AND pr_r.source = 'billing_run' AND pr_r.method = 'provider')`;
}

/** How many retries `runAttempts` attempts of the run amount to: the initial one is not a retry. */
export function retriesMade(runAttempts: number): number {
  return Math.min(Math.max(runAttempts - 1, 0), MAX_AUTOMATIC_RETRIES);
}

export type NextAttempt =
  | { kind: 'initial' }
  | { kind: 'retry'; retry: number }
  | { kind: 'not_due'; retry: number; inDays: number }
  | { kind: 'exhausted' };

/**
 * The run's next attempt on an event it has attempted `runAttempts` times, the last
 * one `daysSinceLast` UTC days ago.
 */
export function nextAutomaticAttempt(runAttempts: number, daysSinceLast: number): NextAttempt {
  if (runAttempts <= 0) return { kind: 'initial' };
  if (runAttempts > MAX_AUTOMATIC_RETRIES) return { kind: 'exhausted' };
  const inDays = RETRY_INTERVAL_DAYS[runAttempts - 1] - daysSinceLast;
  return inDays > 0 ? { kind: 'not_due', retry: runAttempts, inDays } : { kind: 'retry', retry: runAttempts };
}

export interface RetryProgress {
  /** Automatic retries made so far, 0 to 6. */
  retry_count: number;
  /** 6 on an event the billing run collects; null on one it never retries (a checkout, a purchase). */
  max_retries: number | null;
}

/** What every Attempts display reads: `retry_count/max_retries`. */
export function retryProgress(eventType: string, runAttempts: number | string | null | undefined): RetryProgress {
  const n = Number(runAttempts ?? 0);
  return {
    retry_count: retriesMade(n),
    max_retries: n > 0 || RUN_EVENT_TYPES.includes(eventType) ? MAX_AUTOMATIC_RETRIES : null,
  };
}

/**
 * Which automatic retry each of the run's own attempts was, by attempt id: 0 is the
 * initial attempt. Any other transaction (staff, a payment link, a refund) is absent.
 */
export function runAttemptPositions(
  rows: readonly { id: number | string; source: string | null; method: string | null; transaction_type?: string | null }[],
): Map<number, number> {
  const own = rows
    .filter((r) => r.source === 'billing_run' && r.method === 'provider' && r.transaction_type !== 'refund')
    .map((r) => Number(r.id))
    .sort((a, b) => a - b);
  return new Map(own.map((id, i) => [id, i]));
}
