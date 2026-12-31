import { chargeGuard, type EarlierAttempt } from './chargeGuard';
import { chargesAutomatically } from './memberDefaultPaymentMethod';
import { isBillingRunSelectable } from './billingEventPersistedStatus';

/**
 * #3808 stage 9: what the nightly billing run does with one due Billing Event,
 * decided once for the real run (under the event's row lock) and for a Sandbox
 * (over the same rows read without a lock). Pure: it reads the event as it stands,
 * its payment method, its earlier attempts and the payer's card, and says
 * which branch `executeDueScheduledEvents()` takes. The order is the run's own:
 * still due → charge guard → Overdue (#3566) → one attempt per day → at most
 * `maxFailedDays` failed days (#785) → a zero amount is waived → no stored card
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
}

export type BillingRunSkipReason =
  | 'not_due'
  | 'charge_guard'
  | 'already_overdue'
  | 'attempted_today'
  | 'max_failed_days'
  | 'already_failed_no_card'
  | 'already_failed_no_method';

export type BillingRunDecision =
  | { kind: 'skip'; reason: BillingRunSkipReason; detail?: string; attemptIds?: number[] }
  | { kind: 'overdue' }
  | { kind: 'waive' }
  | { kind: 'no_token' }
  | { kind: 'no_method' }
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
  if (ev.amount !== 0 && !ev.payment_method) {
    // Nothing says how to collect it, and no other method is put in its place: staff do.
    if (ev.overdue_at != null) return { kind: 'skip', reason: 'already_overdue' };
    return ev.event_type === 'failed_billing' ? { kind: 'skip', reason: 'already_failed_no_method' } : { kind: 'no_method' };
  }
  if (ev.amount !== 0 && !chargesAutomatically(ev.payment_method)) {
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
  already_overdue: 'Skipped: already Overdue (it is not collected automatically)',
  attempted_today: 'Skipped: already attempted today',
  max_failed_days: 'Skipped: the charge already failed on the maximum number of days',
  already_failed_no_card: 'Skipped: already Failed, the payer still has no stored card',
  already_failed_no_method: 'Skipped: already Failed, the Billing Event has no payment method',
};

/** The report's internal message for a skipped event. */
export function skipMessage(d: Extract<BillingRunDecision, { kind: 'skip' }>): string {
  return d.detail ? `${SKIP_MESSAGES[d.reason]} [${d.detail}]` : SKIP_MESSAGES[d.reason];
}
