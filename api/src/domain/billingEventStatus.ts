/**
 * #640: the status of a Billing Event.
 *
 * A Billing Event (`billing_events`) may have 0..N Payment Transactions
 * (`payment_requests` rows pointing at it through `billing_event_id`). Its
 * status is the status of the **latest** transaction — so a `failed_billing`
 * event whose retry succeeded reads as `paid` without the append-only ledger
 * row ever being rewritten.
 *
 * When an event has no transaction at all (a `status_changed` row, an
 * `adjustment`, or a `failed_billing` emitted because the member had no stored
 * payment method) the status falls back to what the event type itself says,
 * which is `null` (no payment status) for a type that records no payment (#3332).
 *
 * Pure on purpose: the list endpoint, the details endpoint and the admin UI
 * must not each re-derive this. Unit-tested in
 * `api/src/test/billing-event-status.test.ts`.
 */

/** `payment_requests.status` — the transaction-level vocabulary. */
/** `cancelled` (#3309): an attempt the member cancelled from the Members App; its event is `cancelled_at`. */
/** `expired_24h` (#3864): an attempt the 24-hour checkout expiry closed; a page-token or provider expiry stays `expired`. */
export type TransactionStatus = 'pending' | 'completed' | 'failed' | 'expired' | 'expired_24h' | 'cancelled';

/** The status vocabulary the Billing Events view filters and badges on. */
/**
 * #3332: there is no `recorded` fallback any more. An event whose type records
 * no payment (an `adjustment`, a retired `status_changed` row, a
 * `card_verification` with no attempt) has **no** payment status, which
 * `deriveBillingEventStatus()` answers as `null`; a `waived_billing` with no
 * attempt reads `waived`.
 */
export type BillingEventStatus =
  | 'paid' | 'failed' | 'pending' | 'scheduled' | 'waived' | 'cancelled'
  | 'refunded' | 'partially_refunded' | 'expired_24h' | 'overdue';

/**
 * #3566: `overdue` is a due obligation the billing run did not collect because its
 * payer does not pay automatically (`billing_events.overdue_at`). It is a ledger
 * status (`ledgerEventStatus()`), never `deriveBillingEventStatus()`'s answer, so the
 * money and action readers keep reading the event as scheduled or failed.
 */
export const BILLING_EVENT_STATUSES = [
  'paid', 'failed', 'pending', 'scheduled', 'waived', 'cancelled', 'refunded', 'partially_refunded', 'expired_24h',
  'overdue',
] as const;

/**
 * #2480 follow-up (Oscar, 2026-11-24): the status a Billing Event is *shown*
 * with. A paid event whose completed refunds cover part of what was collected
 * reads `partially_refunded`, all of it `refunded` (`refundState()` of
 * `domain/billingEventRefund.ts`; a pending or failed refund counts for
 * nothing). Every other status, `cancelled` included, is shown as derived.
 *
 * Display only: `deriveBillingEventStatus()` never answers these two, so every
 * reader that asks about money, actions or receipts keeps seeing `paid` and the
 * money stays counted as collected.
 */
export function displayBillingEventStatus(
  status: BillingEventStatus | null,
  refundState: string | null | undefined,
): BillingEventStatus | null {
  // #3864: a checkout the 24-hour expiry closed is no longer a display translation of
  // `cancelled`: it is persisted as `expired_24h` (`billing_events.status`) and passes through.
  if (status !== 'paid') return status;
  if (refundState === 'full') return 'refunded';
  if (refundState === 'partial') return 'partially_refunded';
  return status;
}

/**
 * Maps a transaction status onto the event status it implies. `expired` is a
 * payment that was offered and never completed, which for the purposes of the
 * payment actions is the same "rejected" state as `failed`.
 */
export function statusFromTransaction(txStatus: string | null | undefined): BillingEventStatus | null {
  switch (txStatus) {
    case 'completed': return 'paid';
    case 'failed':
    case 'expired':
    // #3864: its event is closed (`cancelled_at` + `expired_at`), which decides the event's status.
    case 'expired_24h': return 'failed';
    case 'pending':   return 'pending';
    // #3309: a member-cancelled attempt; its event is stamped `cancelled_at` too.
    case 'cancelled': return 'cancelled';
    default:          return null;
  }
}

/**
 * Fallback for an event with no transactions: read the event type itself.
 * #3332: a type that records no payment (`adjustment`, `status_changed`,
 * `card_verification`, anything unknown) has no payment status (`null`), and a
 * waiver written with no attempt reads `waived` — never `paid`, since no money
 * moved and the money readers (`isPaymentCollected()`) must not count it.
 */
export function statusFromEventType(eventType: string): BillingEventStatus | null {
  switch (eventType) {
    case 'recurring_payment':
    // #3082: a purchase whose Promotion waived it owes nothing and has no transaction.
    case 'product_purchase':
    case 'payment_recorded': return 'paid';
    case 'failed_billing':   return 'failed';
    case 'waived_billing':   return 'waived';
    default:                 return null;
  }
}

/**
 * The event's status: its latest transaction's status when it has one,
 * otherwise what the event type implies.
 *
 * #2533 stage 2 (reversing #2480's exception): a cancelled event
 * (`billing_events.cancelled_at`) reads `cancelled` **always**. Cancellation is
 * an administrative terminal state, and a payment result that arrives after it
 * never moves the event to `paid` or `failed`. The payment result is still
 * recorded on its attempt (the provider's raw status and the normalized one),
 * and the readers that ask about *money* ask `isPaymentCollected()` instead, so
 * a payment collected on a cancelled event stays receiptable and refundable.
 */
export function deriveBillingEventStatus(
  eventType: string,
  latestTransactionStatus: string | null | undefined,
  cancelled: boolean = false,
): BillingEventStatus | null {
  if (cancelled) return 'cancelled';
  return statusFromTransaction(latestTransactionStatus) ?? statusFromEventType(eventType);
}

/**
 * #2533 stage 2: whether the event's payment result says money was received,
 * whatever its administrative status. This is the question receipts and refunds
 * ask; it ignores `cancelled_at` on purpose (a cancelled event whose payment
 * completed afterwards collected money that must be receiptable and refundable).
 */
export function isPaymentCollected(
  eventType: string,
  latestTransactionStatus: string | null | undefined,
): boolean {
  return deriveBillingEventStatus(eventType, latestTransactionStatus, false) === 'paid';
}

/**
 * #4188 (reversing #4099's non-final-only rule): every persisted status but the
 * two that already closed the event administratively — `cancelled`, and
 * `expired_24h` (the 24-hour checkout expiry, which stamps `cancelled_at` too).
 * A paid or waived event is cancellable: the cancellation is administrative only,
 * returns no money (a refund stays its own action) and keeps every attempt. An
 * event with no payment status (an adjustment) offers no Cancel.
 */
export const CANCELLABLE_BILLING_EVENT_STATUSES = ['scheduled', 'pending', 'failed', 'overdue', 'paid', 'waived'] as const;
export type CancellableBillingEventStatus = typeof CANCELLABLE_BILLING_EVENT_STATUSES[number];

/**
 * #2480 / #4099 / #4188: **Cancel** is offered, and accepted, for every Billing
 * Event that is not already closed (`CANCELLABLE_BILLING_EVENT_STATUSES`),
 * whatever its payment attempts are doing. The one place the answer is decided:
 * the list and Details report it as `can_cancel` and `cancelBillingEvent()`
 * re-asks it under the event's row lock.
 */
export function canCancelBillingEvent(status: BillingEventStatus | null): status is CancellableBillingEventStatus {
  return status != null && (CANCELLABLE_BILLING_EVENT_STATUSES as readonly string[]).includes(status);
}

/**
 * Retry Payment and Manual payment are offered only for a failed/rejected
 * event (issue §1: "Do not show payment actions for events where they are not
 * applicable"). A paid, pending or purely informational event offers neither.
 *
 * #3816 stage 5: `status` is the persisted one (`billing_events.status`), where an
 * obligation the run marked Overdue reads `overdue` — a due obligation nothing
 * collected, actionable exactly as a failed one (before, the derived status of
 * such an event was `failed`, or the obligation was scheduled and due).
 */
export function isPaymentActionable(status: BillingEventStatus | null): boolean {
  return status === 'failed' || status === 'overdue';
}

/**
 * #1459: which payment actions the Billing Events view offers for one event.
 * The one place the answer is decided — the list and the Details view both ask
 * it and the frontend renders flags, so a button can never be offered for an
 * action the route would refuse. The routes still re-check under the event's
 * lock; this only decides what is *offered*.
 *
 * - `payCash` / `payCard`  record money received outside Gymdesk (manual
 *   settlement). Offered on an actionable event, and on a membership's first
 *   payment while it is `pending_payment`.
 * - `firstPayment`  the settlement goes through the membership's own
 *   `record-payment` (it activates the plan), not the failed-event route.
 * - `retry` / `waive`  only on an actionable event: a charge the provider
 *   rejected, or a persisted obligation that is due and uncollected.
 *
 * Closing a modal is not an action and appears nowhere here: there is no
 * "cancel" — an unresolved obligation simply stays unresolved.
 */
export interface PaymentActionInput {
  /** #3816 stage 5: the event's persisted status (`persistedStatusOf(billing_events.status)`). */
  status: BillingEventStatus | null;
  eventType: string;
  /** A `scheduled` obligation that is due today or earlier (`isDueScheduledObligation()`). */
  scheduledAndDue: boolean;
  /** The event hangs off a membership or a ProductSet (a transaction needs one). */
  linked: boolean;
  membershipStatus: string | null;
  hasMembership: boolean;
  amount: number;
}

export interface PaymentActions {
  retry: boolean;
  payCash: boolean;
  payCard: boolean;
  waive: boolean;
  firstPayment: boolean;
}

export function paymentActionsFor(i: PaymentActionInput): PaymentActions {
  // #2533 stage 2: a cancelled event is closed administratively; nothing is
  // collected on it any more, even when it is a due obligation.
  if (i.status === 'cancelled') {
    return { retry: false, waive: false, payCash: false, payCard: false, firstPayment: false };
  }
  const priced = i.amount > 0;
  const actionable = (isPaymentActionable(i.status) || i.scheduledAndDue)
    && i.linked && priced && !isNonObligationEvent(i.eventType);
  // #4170: a Scheduled obligation may be waived before its billing date too —
  // staff giving it up is not a collection, so the run's date is no reason to
  // wait. Retry and the manual payments keep the due-only rule.
  const waivable = actionable
    || (i.status === 'scheduled' && i.linked && priced && !isNonObligationEvent(i.eventType));
  const firstPayment = i.status === 'pending' && i.eventType === 'payment_recorded'
    && i.membershipStatus === 'pending_payment' && i.hasMembership && priced;
  return {
    retry: actionable,
    waive: waivable,
    payCash: actionable || firstPayment,
    payCard: actionable || firstPayment,
    firstPayment: firstPayment && !actionable,
  };
}

/**
 * #779: a Billing Event is **awaiting action** when its derived status is
 * `failed` — the charge was rejected (or expired) and neither a successful
 * Retry Payment nor a Manual payment has settled it since. Both resolutions
 * append a `completed` transaction to the same event, which makes it derive to
 * `paid` and drops it out of the count without the ledger row being touched.
 *
 * The staff's work queue is therefore exactly the Billing Events list filtered
 * by `status=failed`: the sidebar badge and the dashboard card count what that
 * list shows, never a second definition of it.
 */
export function isAwaitingAction(
  eventType: string,
  latestTransactionStatus: string | null | undefined,
  cancelled: boolean = false,
): boolean {
  if (cancelled) return false;
  // #1325 PR 2: a one-off purchase and a card verification are not
  // obligations. A failed purchase is the member's to retry from the catalogue
  // (a new request), never the staff's queue, and a verification owes nothing.
  if (isNonObligationEvent(eventType)) return false;
  return deriveBillingEventStatus(eventType, latestTransactionStatus) === 'failed';
}

/**
 * Event types that record money or a check that is not a membership/ProductSet
 * obligation: they are shown in the ledger but never counted as revenue
 * owed, never queued for staff and never offered Retry or Manual payment.
 */
export const NON_OBLIGATION_EVENT_TYPES = ['product_purchase', 'card_verification'] as const;

export function isNonObligationEvent(eventType: string): boolean {
  return (NON_OBLIGATION_EVENT_TYPES as readonly string[]).includes(eventType);
}

/**
 * #787: which Billing Events may carry a receipt ("factura simplificada").
 *
 * The rule is *money actually received*, not the shape of the ledger row. A
 * Billing Event is the charge; the `payment_requests` rows pointing at it are
 * the attempts to settle it, so the question "was this paid?" is already
 * answered by `deriveBillingEventStatus` and must not be re-derived here.
 *
 * That single predicate covers the three ways money arrives, without a special
 * case for any of them:
 *
 *  - `payment_recorded` — a front-desk cash payment (no transaction at all, so
 *    the event type itself answers) or a member's completed checkout, which is
 *    the only branch of the webhook that writes this row. Receipt-able since
 *    #114; unchanged.
 *  - `recurring_payment` — the nightly run's settled charge. Its success branch
 *    writes the event and a `completed` transaction in one transaction, so it
 *    always has one. This is what #787 adds.
 *  - `failed_billing` whose latest transaction is `completed` — a rejected
 *    charge later settled by the staff's Retry or Manual payment (#640). Those
 *    actions deliberately never append a second Billing Event, so the money is
 *    recorded against the failed row and there is nothing else to issue against.
 *    It falls out of the predicate rather than being special-cased, which is
 *    what the ticket asked us to confirm.
 *
 * Everything else is refused: a `waived_billing` (no money moved — a waived
 * cycle calls no provider and writes no transaction), an `adjustment`, a
 * `status_changed`, and any of the three above whose latest transaction says
 * the payment failed, expired or is still pending.
 */
export const RECEIPTABLE_EVENT_TYPES = ['payment_recorded', 'recurring_payment', 'failed_billing', 'product_purchase'] as const;

export function isReceiptableEvent(
  eventType: string,
  latestTransactionStatus: string | null | undefined,
): boolean {
  if (!RECEIPTABLE_EVENT_TYPES.includes(eventType as any)) return false;
  return isPaymentCollected(eventType, latestTransactionStatus);
}

/**
 * Why a receipt was refused, for the route's `400` body. Returns `null` when
 * the event is receipt-able, so a caller can use it as the whole check.
 *
 * Kept beside the predicate so the two can never disagree: a reason that says
 * "not paid" for an event the predicate accepted would be worse than no reason
 * at all.
 */
export function receiptRefusalReason(
  eventType: string,
  latestTransactionStatus: string | null | undefined,
): string | null {
  if (isReceiptableEvent(eventType, latestTransactionStatus)) return null;
  if (!RECEIPTABLE_EVENT_TYPES.includes(eventType as any)) {
    return `Receipts can only be issued for a payment that was received; `
      + `'${eventType}' events record no payment`;
  }
  const status = deriveBillingEventStatus(eventType, latestTransactionStatus);
  return `Receipts can only be issued for a payment that was received; `
    + `this event's payment is '${status}'`;
}
