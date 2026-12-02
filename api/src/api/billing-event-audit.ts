import { type Tx } from '../infra/db';
import { currentRequestActor } from '../infra/requestChannel';
import { SYSTEM_ACTOR } from '../domain/auditActor';
import { deriveBillingEventStatus } from '../domain/billingEventStatus';
import { normalizePaymentStatus } from '../domain/providerPaymentStatus';
import {
  billingAuditEntry, billingEventAuditEntry, billingEventStateChanged,
  type BillingAuditAction, type BillingAuditState, type BillingAuditSystemSource,
  type BillingEventAuditAction, type BillingEventAuditState, type BillingEventChangeReason, type BillingEventFacts,
} from '../domain/billingEventAudit';
import { ledgerEventStatus } from '../domain/memberPaymentView';
import { syncBillingEventStatuses, syncBillingEventStatusesForRequests } from './billing-event-persisted-status';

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
 * `recordPaymentAttempt()`, which runs once per inserted Payment Transaction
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
  // #3816 stage 1: the attempt's outcome moved, so its event's persisted status follows.
  await syncBillingEventStatusesForRequests(tx, [paymentRequestId]);
  if (previous) {
    const now = await loadRequest(tx, paymentRequestId);
    if (!now || (now.status === previous.payment_status && now.provider_status === previous.provider_status)) return;
  }
  await write(tx, paymentRequestId, 'payment_outcome_changed', previous, systemSource);
}

// ── Stage 2: the Billing Event's own lifecycle ──────────────────────────────

interface EventRow {
  id: number; gym_id: string; product_set_id: number | null; member_id: number | null;
  payer_member_id: number | null; event_type: string; name: string | null; amount: string;
  source: string | null; billing_date: Date | string | null; period_start: Date | string | null;
  period_end: Date | string | null; schedule_id: number | null; purchase_id: number | null;
  is_scheduled: number; cancelled: number; overdue: number; latest: string | null;
}

function day(v: Date | string | null): string | null {
  if (v == null) return null;
  return v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10);
}

async function loadEvents(tx: Exec, gymId: string, ids: number[]): Promise<Map<number, EventRow>> {
  const out = new Map<number, EventRow>();
  if (ids.length === 0) return out;
  const { rows } = await tx.query<EventRow>(
    `SELECT be.id, be.gym_id, be.product_set_id, be.member_id, be.payer_member_id, be.event_type, be.name,
            be.amount, be.source, be.billing_date, be.period_start, be.period_end, be.schedule_id, be.purchase_id,
            be.is_scheduled, (be.cancelled_at IS NOT NULL) AS cancelled, (be.overdue_at IS NOT NULL) AS overdue,
            (SELECT pr.status FROM payment_requests pr
              WHERE pr.billing_event_id = be.id AND pr.transaction_type = 'payment'
              ORDER BY pr.id DESC LIMIT 1) AS latest
       FROM billing_events be WHERE be.gym_id = ? AND be.id IN (${ids.map(() => '?').join(',')})`,
    [gymId, ...ids]);
  for (const r of rows) out.set(Number(r.id), r);
  return out;
}

function stateOf(r: EventRow): BillingEventAuditState {
  const cancelled = Number(r.cancelled) === 1;
  const scheduled = Number(r.is_scheduled) === 1;
  return {
    billing_event_status: ledgerEventStatus(r.event_type, r.latest, cancelled, scheduled, Number(r.overdue) === 1),
    overdue: Number(r.overdue) === 1,
    event_type: r.event_type,
    is_scheduled: scheduled,
  };
}

function factsOf(r: EventRow): BillingEventFacts {
  return {
    id: Number(r.id),
    productSetId: r.product_set_id != null ? Number(r.product_set_id) : null,
    memberId: r.member_id != null ? Number(r.member_id) : null,
    payerMemberId: r.payer_member_id != null ? Number(r.payer_member_id) : null,
    eventType: r.event_type, name: r.name, amount: r.amount, source: r.source,
    billingDate: day(r.billing_date), periodStart: day(r.period_start), periodEnd: day(r.period_end),
    scheduleId: r.schedule_id != null ? Number(r.schedule_id) : null,
    purchaseId: r.purchase_id != null ? Number(r.purchase_id) : null,
  };
}

async function writeEventEntry(
  tx: Exec, r: EventRow, action: BillingEventAuditAction, previous: BillingEventAuditState | null,
  reason: BillingEventChangeReason | null, systemSource: BillingAuditSystemSource | null,
): Promise<void> {
  const actor = currentRequestActor();
  const entry = billingEventAuditEntry({
    action, event: factsOf(r), previous, next: stateOf(r), reason,
    systemSource: actor ? null : (systemSource ?? 'system'),
  });
  const { rows: named } = await tx.query<{ member_name: string | null }>(
    'SELECT name AS member_name FROM members WHERE id = ?', [r.member_id]);
  const memberName = named[0]?.member_name ?? null;
  const entityName = memberName ? `${memberName} — ${r.event_type}` : r.event_type;
  await tx.query(
    `INSERT INTO audit_logs
       (gym_id, actor_user_id, actor_name, action, entity_type, entity_id, entity_name,
        previous_values, new_values, source)
     VALUES (?, ?, ?, ?, 'billing_event', ?, ?, ?, ?, ?)`,
    [
      r.gym_id, actor?.userId ?? null, actor ? actor.name : SYSTEM_ACTOR, entry.action, String(r.id), entityName,
      entry.previous != null ? JSON.stringify(entry.previous) : null,
      JSON.stringify(entry.next),
      actor ? actor.source : 'system',
    ]);
}

/**
 * A Billing Event was just inserted: one `billing_event_created` entry, in the
 * inserting transaction. Every insert of a Billing Event row calls this right
 * after it (`billing-event-creation-audit.unit.test.ts` is the gate).
 */
export async function recordBillingEventCreatedAudit(
  tx: Exec, gymId: string, billingEventId: number, systemSource: BillingAuditSystemSource | null = null,
): Promise<void> {
  // #3816 stage 1: a new Billing Event is written with its persisted status.
  await syncBillingEventStatuses(tx, [billingEventId]);
  const r = (await loadEvents(tx, gymId, [Number(billingEventId)])).get(Number(billingEventId));
  if (r) await writeEventEntry(tx, r, 'billing_event_created', null, null, systemSource);
}

/**
 * Runs `fn` — a write that may change these Billing Events' status and expire,
 * cancel or settle their attempts — and audits what it changed, in the same
 * transaction: one `billing_event_status_changed` per event whose status,
 * Overdue mark, type or scheduled flag moved, and one payment outcome entry per
 * attempt whose status moved. Nothing that did not move is recorded, so a
 * repeated call (a cancel that finds the event cancelled, an Overdue mark on an
 * event already marked) writes no entry.
 */
export async function withBillingEventAudit<T>(
  tx: Exec, gymId: string, billingEventIds: number[], reason: BillingEventChangeReason,
  fn: () => Promise<T>, systemSource: BillingAuditSystemSource | null = null,
): Promise<T> {
  const ids = [...new Set(billingEventIds.map(Number))];
  if (ids.length === 0) return fn();
  const before = await loadEvents(tx, gymId, ids);
  const { rows: reqs } = await tx.query<{ id: number }>(
    `SELECT id FROM payment_requests WHERE gym_id = ? AND billing_event_id IN (${ids.map(() => '?').join(',')})`,
    [gymId, ...ids]);
  const reqIds = reqs.map((x) => Number(x.id));
  const reqBefore = await Promise.all(reqIds.map((id) => billingAuditState(tx, id)));
  const result = await fn();
  // #3816 stage 1: whatever the write moved, the persisted status follows it.
  await syncBillingEventStatuses(tx, ids);
  for (let i = 0; i < reqIds.length; i += 1) {
    if (reqBefore[i]) await recordPaymentOutcomeAudit(tx, reqIds[i], reqBefore[i], systemSource);
  }
  const after = await loadEvents(tx, gymId, ids);
  for (const id of ids) {
    const b = before.get(id); const a = after.get(id);
    if (!b || !a) continue;
    const prev = stateOf(b);
    if (billingEventStateChanged(prev, stateOf(a))) {
      await writeEventEntry(tx, a, 'billing_event_status_changed', prev, reason, systemSource);
    }
  }
  return result;
}
