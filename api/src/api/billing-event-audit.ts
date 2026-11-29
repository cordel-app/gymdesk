import { type Tx } from '../infra/db';
import { currentRequestActor } from '../infra/requestChannel';
import { SYSTEM_ACTOR } from '../domain/auditActor';
import { deriveBillingEventStatus } from '../domain/billingEventStatus';
import { normalizePaymentStatus } from '../domain/providerPaymentStatus';
import { billingAuditEntry, type BillingAuditAction, type BillingAuditState, type BillingAuditSystemSource } from '../domain/billingEventAudit';

/**
 * #3571: the one writer of the Billing Event audit trail.
 *
 * Unlike `recordAudit()` (fire-and-forget, after the response), this writes the
 * `audit_logs` row **inside the caller's transaction**, so the entry commits —
 * or rolls back — with the mutation it describes. Its only statements are a read
 * of the payment request and its event and one `INSERT INTO audit_logs`; it never
 * writes a payment, a Billing Event or a status, so recording cannot change what
 * it records.
 *
 * Idempotency is the callers' guard, not a dedupe table: an attempt is audited by
 * `recordPaymentAttempt()`, which runs once per `INSERT INTO payment_requests`
 * (so each retry is its own entry, carrying its own request id), and an outcome
 * is audited only on the branch that actually moves the request's status — a
 * webhook or a read-back delivered again finds the row already terminal and
 * writes nothing at all, this entry included.
 *
 * The actor is the request's (`currentRequestActor()`, set by `tenantContext`);
 * outside a request — the nightly run, a webhook, the cleanup — it is `System`
 * with the job named in `system_source`.
 */

type Exec = Pick<Tx, 'query'>;

interface RequestRow {
  id: number;
  gym_id: string;
  billing_event_id: number | null;
  refund_of_payment_request_id: number | null;
  member_id: number | null;
  payer_member_id: number | null;
  amount: string;
  currency: string | null;
  status: string;
  provider_status: string | null;
  method: string | null;
  provider: string | null;
  provider_ref: string | null;
  payment_method_code: string | null;
  payment_method_name: string | null;
  attempt: number | null;
  transaction_type: string | null;
  source: string | null;
}

async function loadRequest(tx: Exec, paymentRequestId: number): Promise<RequestRow | null> {
  const { rows } = await tx.query<RequestRow>(
    `SELECT id, gym_id, billing_event_id, refund_of_payment_request_id, member_id, payer_member_id,
            amount, currency, status, provider_status, method, provider, provider_ref,
            payment_method_code, payment_method_name, attempt, transaction_type, source
       FROM payment_requests WHERE id = ?`,
    [paymentRequestId]);
  return rows[0] ?? null;
}

/** The Billing Event a request belongs to: its own, or (a refund) its original attempt's. */
async function eventIdOf(tx: Exec, pr: RequestRow): Promise<number | null> {
  if (pr.billing_event_id != null) return Number(pr.billing_event_id);
  if (pr.refund_of_payment_request_id == null) return null;
  const { rows } = await tx.query<{ billing_event_id: number | null }>(
    'SELECT billing_event_id FROM payment_requests WHERE id = ? AND gym_id = ?',
    [pr.refund_of_payment_request_id, pr.gym_id]);
  return rows[0]?.billing_event_id != null ? Number(rows[0].billing_event_id) : null;
}

async function eventStatus(tx: Exec, gymId: string, eventId: number): Promise<{ status: string | null; productSetId: number | null; eventType: string | null }> {
  const { rows } = await tx.query<{ event_type: string; cancelled: number; product_set_id: number | null; latest: string | null }>(
    `SELECT be.event_type, (be.cancelled_at IS NOT NULL) AS cancelled, be.product_set_id,
            (SELECT pr.status FROM payment_requests pr
              WHERE pr.billing_event_id = be.id ORDER BY pr.id DESC LIMIT 1) AS latest
       FROM billing_events be WHERE be.id = ? AND be.gym_id = ?`,
    [eventId, gymId]);
  const ev = rows[0];
  if (!ev) return { status: null, productSetId: null, eventType: null };
  return {
    status: deriveBillingEventStatus(ev.event_type, ev.latest, Number(ev.cancelled) === 1),
    productSetId: ev.product_set_id != null ? Number(ev.product_set_id) : null,
    eventType: ev.event_type,
  };
}

/**
 * The state an outcome entry compares against: read it **before** the write,
 * under the same transaction, and hand it to `recordPaymentOutcomeAudit()`.
 */
export async function billingAuditState(tx: Exec, paymentRequestId: number): Promise<BillingAuditState | null> {
  const pr = await loadRequest(tx, paymentRequestId);
  if (!pr) return null;
  const eventId = await eventIdOf(tx, pr);
  const ev = eventId != null ? await eventStatus(tx, pr.gym_id, eventId) : null;
  return {
    billing_event_status: ev?.status ?? null,
    payment_status: pr.status,
    provider_status: pr.provider_status,
    normalized_payment_status: normalizePaymentStatus(pr.provider_status),
  };
}

async function write(
  tx: Exec,
  paymentRequestId: number,
  action: BillingAuditAction,
  previous: BillingAuditState | null,
  systemSource: BillingAuditSystemSource | null,
): Promise<void> {
  const pr = await loadRequest(tx, paymentRequestId);
  if (!pr) return;
  const eventId = await eventIdOf(tx, pr);
  // A request with no Billing Event (a card replacement's verification) is not
  // part of a Billing Event's history.
  if (eventId == null) return;
  const ev = await eventStatus(tx, pr.gym_id, eventId);

  let priorAttemptId: number | null = null;
  if (action === 'payment_attempt_created' && pr.billing_event_id != null) {
    const { rows } = await tx.query<{ id: number }>(
      'SELECT id FROM payment_requests WHERE billing_event_id = ? AND id < ? ORDER BY id DESC LIMIT 1',
      [pr.billing_event_id, pr.id]);
    priorAttemptId = rows[0]?.id != null ? Number(rows[0].id) : null;
  }

  const actor = currentRequestActor();
  const entry = billingAuditEntry({
    action,
    request: {
      id: Number(pr.id),
      memberId: pr.member_id != null ? Number(pr.member_id) : null,
      payerMemberId: pr.payer_member_id != null ? Number(pr.payer_member_id) : null,
      amount: pr.amount,
      currency: pr.currency,
      status: pr.status,
      providerStatus: pr.provider_status,
      method: pr.method,
      provider: pr.provider,
      providerRef: pr.provider_ref,
      paymentMethodCode: pr.payment_method_code,
      paymentMethodName: pr.payment_method_name,
      attempt: pr.attempt != null ? Number(pr.attempt) : null,
      transactionType: pr.transaction_type,
      source: pr.source,
      refundOfPaymentRequestId: pr.refund_of_payment_request_id != null ? Number(pr.refund_of_payment_request_id) : null,
    },
    event: { id: eventId, productSetId: ev.productSetId, eventType: ev.eventType, status: ev.status },
    priorAttemptId,
    previous,
    systemSource: actor ? null : (systemSource ?? 'system'),
    normalized: normalizePaymentStatus(pr.provider_status),
  });

  // The name the registry composes for a `billing_event` (member — event type),
  // read in this transaction: taking a pool connection while holding this one
  // could wait on itself under load.
  const { rows: named } = await tx.query<{ member_name: string | null }>(
    'SELECT m.name AS member_name FROM billing_events be LEFT JOIN members m ON m.id = be.member_id WHERE be.id = ?',
    [eventId]);
  const memberName = named[0]?.member_name ?? null;
  const entityName = ev.eventType ? (memberName ? `${memberName} — ${ev.eventType}` : ev.eventType) : null;
  await tx.query(
    `INSERT INTO audit_logs
       (gym_id, actor_user_id, actor_name, action, entity_type, entity_id, entity_name,
        previous_values, new_values, source)
     VALUES (?, ?, ?, ?, 'billing_event', ?, ?, ?, ?, ?)`,
    [
      pr.gym_id, actor?.userId ?? null, actor ? actor.name : SYSTEM_ACTOR, entry.action, String(eventId), entityName ?? null,
      entry.previous != null ? JSON.stringify(entry.previous) : null,
      JSON.stringify(entry.next),
      actor ? actor.source : 'system',
    ]);
}

/** A Payment Transaction was just inserted for a Billing Event (every retry is its own entry). */
export async function recordPaymentAttemptAudit(
  tx: Exec, paymentRequestId: number, systemSource: BillingAuditSystemSource | null = null,
): Promise<void> {
  await write(tx, paymentRequestId, 'payment_attempt_created', null, systemSource);
}

/**
 * A Payment Transaction's outcome just changed. `previous` is
 * `billingAuditState()` read before the write; nothing is recorded when the
 * payment status did not move.
 */
export async function recordPaymentOutcomeAudit(
  tx: Exec, paymentRequestId: number, previous: BillingAuditState | null,
  systemSource: BillingAuditSystemSource | null = null,
): Promise<void> {
  if (previous) {
    const now = await loadRequest(tx, paymentRequestId);
    if (!now || (now.status === previous.payment_status && now.provider_status === previous.provider_status)) return;
  }
  await write(tx, paymentRequestId, 'payment_outcome_changed', previous, systemSource);
}
