import { chargeGuard, type EarlierAttempt } from './chargeGuard';
import { chargesAutomatically } from './memberDefaultPaymentMethod';
import { isBillingRunSelectable } from './billingEventPersistedStatus';
import { MAX_AUTOMATIC_RETRIES, nextAutomaticAttempt } from './billingRetryPolicy';

/**
 * #3808 stage 9: what the nightly billing run does with one due Billing Event,
 * decided once for the real run (under the event's row lock) and for a Sandbox
 * (over the same rows read without a lock). Pure: it reads the event as it stands,
 * its payment method, its earlier attempts and the payer's card, and says
 * which branch `executeDueScheduledEvents()` takes. The order is the run's own:
 * still due → charge guard → Overdue (#3566) → no attempt of anyone else's today →
 * the retry schedule (#4906, `billingRetryPolicy.ts`) → a zero amount is waived → no stored card
 * marks Failed (#3597), as does an event with no payment method (#4904) → a card that cannot be decrypted is an error that changes
 * nothing (#4688) → charge.
 */

export interface DecisionEvent {
  /** #4904: `billing_events.payment_method`, the only method the event is collected with; never the member's default. */
  payment_method: string | null;
  /** The persisted Billing Event status, as it stands. */
  status: string | null;
  event_type: string;
  amount: number;
  overdue_at: Date | string | null;
  /** #4906: the previous rule had given up on the event before the schedule existed (migration 620). */
  auto_retry_stopped_at?: Date | string | null;
}

export interface DecisionAttempt extends EarlierAttempt {
  /** Who made it (`payment_requests.source`): only `billing_run` attempts follow the retry schedule. */
  source: string | null;
  /** Whole UTC calendar days since the attempt was made: 0 is today. */
  days_ago: number;
}

export interface DecisionPayer {
  /** Both credentials of a card are stored. */
  has_card: boolean;
  /** #4688: whether they can be decrypted. */
  card_readable: boolean;
}

export type BillingRunSkipReason =
  | 'not_due'
  | 'charge_guard'
  | 'already_overdue'
  | 'attempted_today'
  | 'retry_not_due'
  | 'retries_exhausted'
  | 'already_failed_no_card'
  | 'already_failed_no_method';

export type BillingRunDecision =
  | { kind: 'skip'; reason: BillingRunSkipReason; detail?: string; attemptIds?: number[] }
  | { kind: 'overdue' }
  | { kind: 'waive' }
  | { kind: 'no_token' }
  | { kind: 'no_method' }
  | { kind: 'token_unreadable' }
  /** `retry` 0 is the initial attempt; 1 to 6 the automatic retry it is (#4906). */
  | { kind: 'charge'; retry: number };

export function decideDueEvent(
  ev: DecisionEvent | null,
  attempts: readonly DecisionAttempt[],
  payer: DecisionPayer,
): BillingRunDecision {
  if (!ev || !isBillingRunSelectable(ev.status)) return { kind: 'skip', reason: 'not_due' };
  const guard = chargeGuard(attempts.map((a) => ({
    id: a.id, method: a.method, providerStatus: a.providerStatus, providerRef: a.providerRef, status: a.status,
  })));
  if (!guard.allowed) return { kind: 'skip', reason: 'charge_guard', detail: guard.reason, attemptIds: guard.attemptIds };
  if (ev.amount !== 0 && !ev.payment_method) {
    // Nothing says how to collect it, and no other method is put in its place: staff do.
    if (ev.overdue_at != null) return { kind: 'skip', reason: 'already_overdue' };
    return ev.event_type === 'failed_billing' ? { kind: 'skip', reason: 'already_failed_no_method' } : { kind: 'no_method' };
  }
  if (ev.amount !== 0 && !chargesAutomatically(ev.payment_method)) {
    return ev.overdue_at != null ? { kind: 'skip', reason: 'already_overdue' } : { kind: 'overdue' };
  }
  // The run's own attempts follow the schedule; any other one (a staff Retry, a payment
  // link) keeps the run off the event for the rest of that day, and uses up no retry.
  const own = attempts.filter((a) => a.source === 'billing_run' && a.method === 'provider');
  if (attempts.some((a) => a.days_ago <= 0 && !own.includes(a))) return { kind: 'skip', reason: 'attempted_today' };
  if (ev.auto_retry_stopped_at != null) return { kind: 'skip', reason: 'retries_exhausted' };
  const next = nextAutomaticAttempt(own.length, Math.min(...own.map((a) => a.days_ago)));
  if (next.kind === 'exhausted') return { kind: 'skip', reason: 'retries_exhausted' };
  if (next.kind === 'not_due') {
    return { kind: 'skip', reason: 'retry_not_due', detail: `retry ${next.retry}/${MAX_AUTOMATIC_RETRIES} in ${next.inDays} day(s)` };
  }
  if (ev.amount === 0) return { kind: 'waive' };
  if (!payer.has_card) {
    return ev.event_type === 'failed_billing' ? { kind: 'skip', reason: 'already_failed_no_card' } : { kind: 'no_token' };
  }
  if (!payer.card_readable) return { kind: 'token_unreadable' };
  return { kind: 'charge', retry: next.kind === 'retry' ? next.retry : 0 };
}

const SKIP_MESSAGES: Record<BillingRunSkipReason, string> = {
  not_due: 'Skipped: the Billing Event is no longer due',
  charge_guard: 'Skipped: an earlier attempt is settled, in flight, unknown or refunded (needs reconciliation)',
  already_overdue: 'Skipped: already Overdue (it is not collected automatically)',
  attempted_today: 'Skipped: already attempted today',
  retry_not_due: 'Skipped: the next automatic retry is not due yet',
  retries_exhausted: 'Skipped: no automatic retries left',
  already_failed_no_card: 'Skipped: already Failed, the payer still has no stored card',
  already_failed_no_method: 'Skipped: already Failed, the Billing Event has no payment method',
};

/** The report's internal message for a skipped event. */
export function skipMessage(d: Extract<BillingRunDecision, { kind: 'skip' }>): string {
  return d.detail ? `${SKIP_MESSAGES[d.reason]} [${d.detail}]` : SKIP_MESSAGES[d.reason];
}
