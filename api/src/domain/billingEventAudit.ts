/**
 * #3571: what one Billing Event audit entry says — pure, no DB.
 *
 * Every entry is keyed to the Billing Event (`entity_type = 'billing_event'`) so
 * the Audit Log's entity filter shows an event's whole history, and carries the
 * Payment Transaction it is about (`payment_request_id`) so attempts and
 * transactions trace back to the event and to each other (`prior_attempt_id`,
 * `refund_of_payment_request_id`).
 *
 * Three statuses are kept apart and reported verbatim: the Billing Event's
 * derived status, the request's own `status` (the payment status) and the
 * provider's raw `provider_status` with its normalized reading. A null provider
 * status stays null — nothing here infers one. No card data, token, secret or
 * provider order id is ever part of an entry: only what the request row itself
 * reports about the method (its snapshot name and code) and the provider's
 * payment reference.
 */

export type BillingAuditAction = 'payment_attempt_created' | 'payment_outcome_changed';

/** The job or delivery that acted when no person did. */
export type BillingAuditSystemSource =
  | 'system' | 'billing_run' | 'webhook' | 'confirm' | 'cleanup' | 'pending_expiry';

export interface BillingAuditState {
  billing_event_status: string | null;
  payment_status: string | null;
  provider_status: string | null;
  normalized_payment_status: string | null;
}

export interface BillingAuditRequest {
  id: number;
  memberId: number | null;
  payerMemberId: number | null;
  amount: string | number | null;
  currency: string | null;
  status: string | null;
  providerStatus: string | null;
  method: string | null;
  provider: string | null;
  providerRef: string | null;
  paymentMethodCode: string | null;
  paymentMethodName: string | null;
  attempt: number | null;
  transactionType: string | null;
  source: string | null;
  refundOfPaymentRequestId: number | null;
}

export interface BillingAuditInput {
  action: BillingAuditAction;
  request: BillingAuditRequest;
  event: { id: number; productSetId: number | null; eventType: string | null; status: string | null };
  priorAttemptId: number | null;
  previous: BillingAuditState | null;
  systemSource: BillingAuditSystemSource | null;
  /** The provider status's normalized reading (`normalizePaymentStatus()`), null when it is null. */
  normalized: string | null;
  /**
   * #4193: who started the Payment Transaction (`transactionInitiator()`), null
   * for a job's or an unnamed one. Recorded beside the processor, so an entry a
   * webhook writes keeps the member (or staff) who initiated the payment.
   */
  initiatedBy?: string | null;
}

export interface BillingAuditEntry {
  action: BillingAuditAction | 'refund_created' | 'refund_outcome_changed';
  previous: BillingAuditState | null;
  next: Record<string, unknown>;
}

function money(v: string | number | null): number | null {
  if (v == null) return null;
  const n = Number(v);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : null;
}

export function billingAuditEntry(input: BillingAuditInput): BillingAuditEntry {
  const r = input.request;
  const isRefund = r.transactionType === 'refund';
  const action = isRefund
    ? (input.action === 'payment_attempt_created' ? 'refund_created' : 'refund_outcome_changed')
    : input.action;
  const next: Record<string, unknown> = {
    billing_event_id: input.event.id,
    product_set_id: input.event.productSetId,
    event_type: input.event.eventType,
    member_id: r.memberId,
    payer_member_id: r.payerMemberId,
    payment_request_id: r.id,
    attempt: r.attempt,
    prior_attempt_id: input.priorAttemptId,
    refund_of_payment_request_id: r.refundOfPaymentRequestId,
    transaction_type: r.transactionType,
    request_source: r.source,
    amount: money(r.amount),
    currency: r.currency,
    method: r.method,
    provider: r.method === 'provider' ? r.provider : null,
    provider_ref: r.providerRef,
    payment_method_code: r.paymentMethodCode,
    payment_method_name: r.paymentMethodName,
    billing_event_status: input.event.status,
    payment_status: r.status,
    provider_status: r.providerStatus,
    normalized_payment_status: input.normalized,
    system_source: input.systemSource,
    initiated_by: input.initiatedBy ?? null,
  };
  return { action, previous: input.previous, next };
}

// ── Stage 2: the Billing Event's own lifecycle ──────────────────────────────

/** What a Billing Event's own entries are about (its creation, a change of its status). */
export type BillingEventAuditAction = 'billing_event_created' | 'billing_event_status_changed';

/** Why a Billing Event's status moved, when the writer says so. */
export type BillingEventChangeReason =
  | 'cancelled' | 'expired' | 'checkout_cancelled' | 'overdue_marked' | 'attempt_started' | 'waived'
  /** #3597: an Automated payer holding no stored card; the due event is marked Failed. */
  | 'no_payment_token'
  /** #4904: the due event holds no payment method, so nothing can be attempted; it is marked Failed. */
  | 'no_payment_method';

/**
 * A Billing Event's own state: its persisted status (`billing_events.status`,
 * #3816), the Overdue mark (#3566) and its type. Kept apart from every payment
 * status. (#3816 stage 6 dropped the `is_scheduled` flag it also carried: the
 * persisted status already says whether the obligation is scheduled.)
 */
export interface BillingEventAuditState {
  billing_event_status: string | null;
  overdue: boolean;
  event_type: string | null;
}

export interface BillingEventFacts {
  id: number;
  productSetId: number | null;
  memberId: number | null;
  payerMemberId: number | null;
  eventType: string | null;
  name: string | null;
  amount: string | number | null;
  source: string | null;
  billingDate: string | null;
  periodStart: string | null;
  periodEnd: string | null;
  scheduleId: number | null;
  purchaseId: number | null;
}

/** True when anything an entry reports about the event moved. */
export function billingEventStateChanged(a: BillingEventAuditState, b: BillingEventAuditState): boolean {
  return a.billing_event_status !== b.billing_event_status || a.overdue !== b.overdue
    || a.event_type !== b.event_type;
}

export function billingEventAuditEntry(input: {
  action: BillingEventAuditAction;
  event: BillingEventFacts;
  previous: BillingEventAuditState | null;
  next: BillingEventAuditState;
  reason: BillingEventChangeReason | null;
  systemSource: BillingAuditSystemSource | null;
}): { action: BillingEventAuditAction; previous: BillingEventAuditState | null; next: Record<string, unknown> } {
  const e = input.event;
  return {
    action: input.action,
    previous: input.previous,
    next: {
      billing_event_id: e.id,
      product_set_id: e.productSetId,
      purchase_id: e.purchaseId,
      member_id: e.memberId,
      payer_member_id: e.payerMemberId,
      event_type: input.next.event_type,
      name: e.name,
      amount: money(e.amount),
      currency: 'EUR',
      event_source: e.source,
      billing_date: e.billingDate,
      period_start: e.periodStart,
      period_end: e.periodEnd,
      schedule_id: e.scheduleId,
      billing_event_status: input.next.billing_event_status,
      overdue: input.next.overdue,
      reason: input.reason,
      system_source: input.systemSource,
    },
  };
}
