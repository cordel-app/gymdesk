import { chargeGuard, type EarlierAttempt } from './chargeGuard';
import { chargesAutomatically } from './memberDefaultPaymentMethod';
import { isBillingRunSelectable } from './billingEventPersistedStatus';

/**
 * #3808 stage 9: what the nightly billing run does with one due Billing Event,
 * decided once for the real run (under the event's row lock) and for a Sandbox
 * (over the same rows read without a lock). Pure: it reads the event as it stands,
 * its earlier attempts and the payer's card and Default Payment Method, and says
 * which branch `executeDueScheduledEvents()` takes. The order is the run's own:
 * still due → charge guard → Overdue (#3566) → one attempt per day → at most
 * `maxFailedDays` failed days (#785) → a zero amount is waived → no stored card
 * marks Failed (#3597) → a card that cannot be decrypted is an error that changes
 * nothing (#4688) → charge.
 */

export interface DecisionEvent {
  /** The persisted Billing Event status, as it stands. */
  status: string | null;
  event_type: string;
  amount: number;
  overdue_at: Date | string | null;
}

export interface DecisionAttempt extends EarlierAttempt {
  attempt_day: string;
  /** Whether the attempt was made today (UTC). */
  today: boolean;
}

export interface DecisionPayer {
  /** Both credentials of a card are stored. */
  has_card: boolean;
  /** #4688: whether they can be decrypted. */
  card_readable: boolean;
  /** The method chosen for the event (#4896), else the payer's Default Payment Method. */
  default_payment_method: string | null;
}

export type BillingRunSkipReason =
  | 'not_due'
  | 'charge_guard'
  | 'already_overdue'
  | 'attempted_today'
  | 'max_failed_days'
  | 'already_failed_no_card';

export type BillingRunDecision =
  | { kind: 'skip'; reason: BillingRunSkipReason; detail?: string; attemptIds?: number[] }
  | { kind: 'overdue' }
  | { kind: 'waive' }
  | { kind: 'no_token' }
  | { kind: 'token_unreadable' }
  | { kind: 'charge' };

export function decideDueEvent(
  ev: DecisionEvent | null,
  attempts: readonly DecisionAttempt[],
  payer: DecisionPayer,
  maxFailedDays: number,
): BillingRunDecision {
  if (!ev || !isBillingRunSelectable(ev.status)) return { kind: 'skip', reason: 'not_due' };
  const guard = chargeGuard(attempts.map((a) => ({
    id: a.id, method: a.method, providerStatus: a.providerStatus, providerRef: a.providerRef, status: a.status,
  })));
  if (!guard.allowed) return { kind: 'skip', reason: 'charge_guard', detail: guard.reason, attemptIds: guard.attemptIds };
  if (ev.amount !== 0 && !chargesAutomatically(payer.default_payment_method)) {
    return ev.overdue_at != null ? { kind: 'skip', reason: 'already_overdue' } : { kind: 'overdue' };
  }
  if (attempts.some((a) => a.today)) return { kind: 'skip', reason: 'attempted_today' };
  const failedDays = new Set(attempts.filter((a) => a.method === 'provider').map((a) => a.attempt_day));
  if (failedDays.size >= maxFailedDays) return { kind: 'skip', reason: 'max_failed_days' };
  if (ev.amount === 0) return { kind: 'waive' };
  if (!payer.has_card) {
    return ev.event_type === 'failed_billing' ? { kind: 'skip', reason: 'already_failed_no_card' } : { kind: 'no_token' };
  }
  if (!payer.card_readable) return { kind: 'token_unreadable' };
  return { kind: 'charge' };
}

const SKIP_MESSAGES: Record<BillingRunSkipReason, string> = {
  not_due: 'Skipped: the Billing Event is no longer due',
  charge_guard: 'Skipped: an earlier attempt is settled, in flight, unknown or refunded (needs reconciliation)',
  already_overdue: 'Skipped: already Overdue (the payer is not on Automated payment)',
  attempted_today: 'Skipped: already attempted today',
  max_failed_days: 'Skipped: the charge already failed on the maximum number of days',
  already_failed_no_card: 'Skipped: already Failed, the payer still has no stored card',
};

/** The report's internal message for a skipped event. */
export function skipMessage(d: Extract<BillingRunDecision, { kind: 'skip' }>): string {
  return d.detail ? `${SKIP_MESSAGES[d.reason]} [${d.detail}]` : SKIP_MESSAGES[d.reason];
}
