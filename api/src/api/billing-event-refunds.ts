import { providerResponseOf } from '../domain/providerResponse';
import { persistedStatusOf } from '../domain/billingEventPersistedStatus';
import { db, type Tx } from '../infra/db';
import { recordPaymentAttempt } from './payment-attempt';
import { issueRefundReceipt } from './refund-receipts';
import { issueRefundRectificationSafely } from './billing-invoices';
import { getPaymentProvider } from '../payments';
import { canCancelPending } from '../domain/productSet';
import {
  BillingEventStatus, canCancelBillingEvent,
} from '../domain/billingEventStatus';
import {
  LineState, RefundBalance, RefundMethod, RefundRequestInput, RefundState,
  completedRefundCents, decideRefund, fromCents, isManualRefundMethod, refundBalance, refundMethodFor,
  refundOutcomeFromProvider, refundState, toCents, allocateProviderRefunds,
} from '../domain/billingEventRefund';
import { SYSTEM_ACTOR } from '../domain/auditActor';
import type { logger } from '../lib/logger';
import { withBillingEventAudit } from './billing-event-audit';

/**
 * #2480 — Cancel a pending Billing Event and Refund a collected one. The pure
 * rules are `domain/billingEventRefund.ts`; this is the one writer of a refund
 * Payment Transaction (`payment_requests.transaction_type = 'refund'`) and of
 * `billing_events.cancelled_at`.
 *
 * A refund row names the payment attempt it returns money from
 * (`refund_of_payment_request_id`) and carries **no** `billing_event_id`, so
 * the event's derived status, its attempt counter (`recordPaymentAttempt()`
 * only counts a row with an event) and the charge guard never read it as an
 * attempt to settle the event.
 */

type Exec = Pick<Tx, 'query'>;

export interface ActionFailure { status: number; error: string }

/** The completed payment attempt a refund returns money from: the latest one that moved money. */
async function loadOriginalPayment(exec: Exec, gymId: string, billingEventId: number) {
  const { rows } = await exec.query<any>(
    `SELECT id, amount, method, provider, provider_ref, member_id, payer_member_id,
            anchor_plan_snapshot_id, charge_type_id, currency, payment_method_name
       FROM payment_requests
      WHERE billing_event_id = ? AND gym_id = ? AND transaction_type = 'payment'
        AND status = 'completed' AND method IN ('provider', 'cash', 'card_terminal') AND amount > 0
      ORDER BY created_at DESC, id DESC LIMIT 1`,
    [billingEventId, gymId],
  );
  return rows[0] ?? null;
}

async function loadRefunds(exec: Exec, paymentRequestId: number) {
  const { rows } = await exec.query<any>(
    `SELECT id, amount, status FROM payment_requests
      WHERE refund_of_payment_request_id = ? AND transaction_type = 'refund'`,
    [paymentRequestId],
  );
  return rows as { id: number; amount: string; status: string }[];
}

async function loadLines(exec: Exec, gymId: string, billingEventId: number): Promise<(LineState & { item_name: string; kind: string; quantity: number })[]> {
  const { rows } = await exec.query<any>(
    `SELECT bel.id, bel.kind, bel.item_name, bel.quantity, bel.amount,
            COALESCE((SELECT SUM(prl.amount) FROM payment_refund_lines prl
                        JOIN payment_requests r ON r.id = prl.payment_request_id
                       WHERE prl.billing_event_line_id = bel.id AND r.status IN ('completed', 'pending')), 0) AS refunded
       FROM billing_event_lines bel
      WHERE bel.billing_event_id = ? AND bel.gym_id = ?
      ORDER BY bel.id`,
    [billingEventId, gymId],
  );
  return rows.map((r: any) => ({
    id: Number(r.id), kind: r.kind, item_name: r.item_name, quantity: Number(r.quantity),
    amount: r.amount, refundedCents: toCents(r.refunded),
  }));
}

export interface RefundOptions {
  billing_event_id: number;
  collected_amount: string;
  refunded_amount: string;
  refundable_amount: string;
  refund_state: RefundState;
  /**
   * #2797 — the original payment's method, which the refund goes back through.
   * Read-only: there is nothing to choose. `manual` means no provider is
   * called and the gym returns the money itself.
   */
  method: { code: RefundMethod; name: string; manual: boolean };
  lines: { id: number; kind: string; item_name: string; quantity: number; amount: string; refunded_amount: string; refundable_amount: string }[];
}

const METHOD_CATALOGUE_CODE: Record<RefundMethod, string> = { cash: 'cash', card_terminal: 'card', provider: 'monei' };

const NO_ORIGINAL_METHOD: ActionFailure = {
  status: 409,
  error: 'The original payment method of this billing event cannot be determined (a provider payment with no provider reference), so it cannot be refunded.',
};

/**
 * The name the original payment was recorded under: the attempt's own snapshot
 * (#2451), and the catalogue's English name only for an attempt written before
 * the snapshot existed.
 */
async function originalMethodName(exec: Exec, original: any, method: RefundMethod): Promise<string> {
  if (original.payment_method_name) return String(original.payment_method_name);
  const code = METHOD_CATALOGUE_CODE[method];
  const { rows } = await exec.query<any>(
    `SELECT COALESCE((SELECT t.name FROM base_payment_method_translations t
                       WHERE t.base_payment_method_id = m.id AND t.locale = 'en'), m.code) AS name
       FROM base_payment_methods m WHERE m.deleted_at IS NULL AND m.code = ?`,
    [code],
  );
  return String(rows[0]?.name ?? code);
}

/** GET …/:id/refund-options — what the Refund modal shows. 404 when the event does not exist; 409 when nothing was collected. */
export async function loadRefundOptions(gymId: string, billingEventId: number): Promise<{ failure: ActionFailure } | { result: RefundOptions }> {
  const { rows: ev } = await db.query<any>('SELECT id FROM billing_events WHERE id = ? AND gym_id = ?', [billingEventId, gymId]);
  if (!ev[0]) return { failure: { status: 404, error: 'Billing event not found' } };
  const original = await loadOriginalPayment(db, gymId, billingEventId);
  if (!original) return { failure: { status: 409, error: 'This billing event has no collected payment to refund.' } };
  const refunds = await loadRefunds(db, original.id);
  const balance = refundBalance(toCents(original.amount), refunds);
  const lines = await loadLines(db, gymId, billingEventId);
  const method = refundMethodFor({ method: original.method, providerRef: original.provider_ref });
  if (!method) return { failure: NO_ORIGINAL_METHOD };
  return {
    result: {
      billing_event_id: billingEventId,
      collected_amount: fromCents(balance.collectedCents),
      refunded_amount: fromCents(balance.refundedCents),
      refundable_amount: fromCents(balance.refundableCents),
      refund_state: refundState(balance.collectedCents, completedRefundCents(refunds)),
      method: { code: method, name: await originalMethodName(db, original, method), manual: isManualRefundMethod(method) },
      lines: lines.map((l) => ({
        id: l.id, kind: l.kind, item_name: l.item_name, quantity: l.quantity,
        amount: fromCents(toCents(l.amount)),
        refunded_amount: fromCents(l.refundedCents),
        refundable_amount: fromCents(Math.max(0, toCents(l.amount) - l.refundedCents)),
      })),
    },
  };
}

export interface RefundSummary {
  refunded_amount: string;
  refundable_amount: string;
  refund_state: RefundState;
}

/** One query for a page of events: what each has refunded and may still refund. */
export async function loadRefundSummaries(gymId: string, billingEventIds: number[]): Promise<Map<number, RefundSummary>> {
  const out = new Map<number, RefundSummary>();
  if (billingEventIds.length === 0) return out;
  const { rows } = await db.query<any>(
    `SELECT o.billing_event_id, o.id, o.amount,
            COALESCE(SUM(CASE WHEN r.status IN ('completed', 'pending') THEN r.amount END), 0) AS reserved,
            COALESCE(SUM(CASE WHEN r.status = 'completed' THEN r.amount END), 0) AS completed
       FROM payment_requests o
       LEFT JOIN payment_requests r ON r.refund_of_payment_request_id = o.id AND r.transaction_type = 'refund'
      WHERE o.gym_id = ? AND o.billing_event_id IN (${billingEventIds.map(() => '?').join(',')})
        AND o.transaction_type = 'payment' AND o.status = 'completed'
        AND o.method IN ('provider', 'cash', 'card_terminal') AND o.amount > 0
      GROUP BY o.billing_event_id, o.id, o.amount, o.created_at
      ORDER BY o.created_at DESC, o.id DESC`,
    [gymId, ...billingEventIds],
  );
  for (const r of rows) {
    const id = Number(r.billing_event_id);
    if (out.has(id)) continue; // the latest collected attempt is the one refunded
    const collected = toCents(r.amount);
    out.set(id, {
      refunded_amount: fromCents(toCents(r.completed)),
      refundable_amount: fromCents(Math.max(0, collected - toCents(r.reserved))),
      refund_state: refundState(collected, toCents(r.completed)),
    });
  }
  return out;
}

// ── Cancel ────────────────────────────────────────────────────────────────────

export interface CancelResult {
  billing_event_id: number;
  previous_status: BillingEventStatus;
  new_status: 'cancelled';
  expired_attempts: number;
}

/**
 * Cancels a Billing Event administratively (#2480; #4188: in every status that
 * is not already closed — `canCancelBillingEvent()` — paid and waived included).
 * The event is stamped `cancelled_at` (never deleted), which takes it out of the
 * billing run, Retry and Pay now. The provider is never called: an attempt that
 * was submitted and whose outcome is not known (`canCancelPending()`, #1325's
 * rule) stays `pending` so its provider lifecycle and webhook reconciliation run
 * as usual (#2533 stage 2 records its outcome and activates nothing); only the
 * open attempts nothing was submitted for are expired, so their checkout link can
 * no longer be paid. Every page token is cleared. No refund is made for a paid
 * event. Taken under the event's row lock, so a second request finds the event
 * cancelled and answers 409.
 */
export async function cancelBillingEvent(gymId: string, billingEventId: number, actor: string | null): Promise<{ failure: ActionFailure } | { result: CancelResult }> {
  return db.transaction(async (tx) => {
    const { rows } = await tx.query<any>(
      `SELECT id, event_type, status, cancelled_at FROM billing_events WHERE id = ? AND gym_id = ? FOR UPDATE`,
      [billingEventId, gymId],
    );
    const ev = rows[0];
    if (!ev) return { failure: { status: 404, error: 'Billing event not found' } };
    if (ev.cancelled_at != null) return { failure: { status: 409, error: 'This billing event is already cancelled.' } };

    // #3816 stage 5: Cancel reads the persisted status (`billing_events.status`).
    const status: BillingEventStatus | null = persistedStatusOf(ev.status);
    if (!canCancelBillingEvent(status)) {
      return { failure: { status: 409, error: `This billing event cannot be cancelled (its status is '${status ?? 'without a payment status'}').` } };
    }
    const { rows: pending } = await tx.query<any>(
      `SELECT id, status, provider_ref, provider_status FROM payment_requests
        WHERE billing_event_id = ? AND transaction_type = 'payment' AND status = 'pending'`,
      [billingEventId],
    );
    const expirable = pending
      .filter((a: any) => canCancelPending([{ providerRef: a.provider_ref ?? null, providerStatus: a.provider_status ?? null, status: a.status }]))
      .map((a: any) => Number(a.id));

    // #3571: the cancellation and every attempt it expires are audited in this transaction.
    const expiredCount = await withBillingEventAudit(tx, gymId, [billingEventId], 'cancelled', async () => {
      await tx.query(
        `UPDATE billing_events SET cancelled_at = UTC_TIMESTAMP(), cancelled_by = ?,
                modified_at = UTC_TIMESTAMP(), modified_by = ?
          WHERE id = ? AND gym_id = ?`,
        [actor, actor, billingEventId, gymId],
      );
      let count = 0;
      if (expirable.length > 0) {
        const expired = await tx.query(
          `UPDATE payment_requests SET status = 'expired', page_token = NULL, modified_at = UTC_TIMESTAMP(), modified_by = ?
            WHERE billing_event_id = ? AND transaction_type = 'payment' AND status = 'pending'
              AND id IN (${expirable.map(() => '?').join(',')})`,
          [actor, billingEventId, ...expirable],
        );
        count = Number(expired.rowCount ?? 0);
      }
      // An attempt left in flight keeps its provider lifecycle; only a new submission is closed off.
      await tx.query(
        `UPDATE payment_requests SET page_token = NULL, modified_at = UTC_TIMESTAMP(), modified_by = ?
          WHERE billing_event_id = ? AND transaction_type = 'payment' AND status = 'pending' AND page_token IS NOT NULL`,
        [actor, billingEventId],
      );
      return count;
    });
    return { result: { billing_event_id: billingEventId, previous_status: status, new_status: 'cancelled' as const, expired_attempts: expiredCount } };
  });
}

// ── Refund ────────────────────────────────────────────────────────────────────

export interface RefundResult {
  billing_event_id: number;
  refund_payment_request_id: number;
  kind: string;
  method: RefundMethod;
  amount: string;
  /** `completed`, or `pending` when the provider has not confirmed it yet. */
  status: 'completed' | 'pending';
  provider_status: string | null;
  provider_refund_ref: string | null;
  balance: { collected_amount: string; refunded_amount: string; refundable_amount: string; refund_state: RefundState };
}

const ATTEMPT_METHOD: Record<RefundMethod, string> = { cash: 'cash', card_terminal: 'card_terminal', provider: 'provider' };

/**
 * Refunds a collected Billing Event. Two transactions around the provider call,
 * never one, so the provider is never called while the event's row lock is
 * held, and so a crash or timeout leaves a **pending** refund that keeps its
 * amount reserved:
 *
 * The refund goes back through the original payment's own method (#2797): the
 * request chooses none, and one naming another is refused.
 *
 *  1. under the event's row lock: judge the request against the balance (which
 *     already counts every completed and pending refund), insert the refund
 *     Payment Transaction (`completed` for a manual method, `pending` for the
 *     provider) and its lines. A concurrent request waits on the lock and is
 *     judged against the reduced balance, so the refunds can never exceed what
 *     was collected.
 *  2. provider only: call MONEI, then record its answer on that row —
 *     `completed` once it says REFUNDED/PARTIALLY_REFUNDED, `failed` when it
 *     refuses (the amount is released), and left `pending` when it cannot be
 *     reached (an unknown outcome is never a failure, #785/#1325).
 *
 * The original attempt, the Billing Event's ledger row, its lines, any receipt
 * or invoice and every contracted item are left exactly as they were.
 */
export async function refundBillingEvent(
  gymId: string,
  billingEventId: number,
  input: RefundRequestInput,
  actor: string | null,
): Promise<{ failure: ActionFailure } | { result: RefundResult }> {
  const prepared = await db.transaction(async (tx) => {
    const { rows } = await tx.query<any>(
      'SELECT id, cancelled_at FROM billing_events WHERE id = ? AND gym_id = ? FOR UPDATE', [billingEventId, gymId]);
    if (!rows[0]) return { failure: { status: 404, error: 'Billing event not found' } as ActionFailure };
    const original = await loadOriginalPayment(tx, gymId, billingEventId);
    if (!original) return { failure: { status: 409, error: 'This billing event has no collected payment to refund.' } };

    const refunds = await loadRefunds(tx, original.id);
    const balance: RefundBalance = refundBalance(toCents(original.amount), refunds);
    const lines = await loadLines(tx, gymId, billingEventId);
    const originalMethod = refundMethodFor({ method: original.method, providerRef: original.provider_ref });
    if (!originalMethod) return { failure: NO_ORIGINAL_METHOD };
    const decision = decideRefund(input, balance, lines, originalMethod);
    if (!decision.ok) {
      const status = balance.refundableCents <= 0 ? 409 : 400;
      return { failure: { status, error: decision.error } };
    }
    const refund = decision.refund;
    const viaProvider = refund.method === 'provider';

    const { insertId } = await tx.query(
      `INSERT INTO payment_requests
         (gym_id, anchor_plan_snapshot_id, member_id, payer_member_id, amount, currency, charge_type_id,
          billing_event_id, status, provider, provider_order, provider_ref, source, attempt,
          created_by, notes, method, transaction_type, refund_of_payment_request_id,
          created_at, completed_at, modified_at, modified_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, NULL, NULL, 'manual', 1, ?, ?, ?, 'refund', ?,
               UTC_TIMESTAMP(), ?, UTC_TIMESTAMP(), ?)`,
      [
        gymId, original.anchor_plan_snapshot_id, original.member_id, original.payer_member_id,
        fromCents(refund.amountCents), original.currency ?? 'EUR', original.charge_type_id,
        viaProvider ? 'pending' : 'completed', viaProvider ? (original.provider ?? 'monei') : 'manual',
        actor, `Refund (${refund.kind}) of payment #${original.id}`, ATTEMPT_METHOD[refund.method], original.id,
        viaProvider ? null : new Date(), actor,
      ],
    );
    // The method snapshot; a refund has no event, so the attempt counter is untouched.
    await recordPaymentAttempt(tx, insertId);
    for (const l of refund.lines) {
      await tx.query(
        `INSERT INTO payment_refund_lines (gym_id, payment_request_id, billing_event_line_id, amount, created_by)
         VALUES (?, ?, ?, ?, ?)`,
        [gymId, insertId, l.id, fromCents(l.cents), actor],
      );
    }
    // #2935: a manual refund completes here, so its Refund Receipt is issued
    // in the same transaction (a failure rolls the refund back with it).
    if (!viaProvider) await issueRefundReceipt(tx, gymId, Number(insertId), actor);
    await tx.query(
      'UPDATE billing_events SET modified_at = UTC_TIMESTAMP(), modified_by = ? WHERE id = ? AND gym_id = ?',
      [actor, billingEventId, gymId],
    );
    return { prepared: { refundId: Number(insertId), refund, original } };
  });
  if ('failure' in prepared) return { failure: prepared.failure! };
  const { refundId, refund, original } = prepared.prepared!;
  // #3298 stage 3: a manual refund completed in that transaction; its fiscal
  // correction (when it fully refunds an invoiced payment) follows the commit.
  if (refund.method !== 'provider') await issueRefundRectificationSafely(gymId, refundId, actor);

  let status: 'completed' | 'pending' = 'completed';
  let providerStatus: string | null = null;
  let providerRefundRef: string | null = null;

  if (refund.method === 'provider') {
    status = 'pending';
    let answer;
    try {
      answer = await getPaymentProvider().refundPayment({ providerRef: original.provider_ref, amount: refund.amountCents });
    } catch (err: any) {
      // Unreachable or refused outright. A transport failure is an unknown
      // outcome: the refund stays pending and its amount stays reserved, so a
      // retry can never refund it twice. A refusal the provider answered (an
      // HTTP 4xx) is a definitive no and releases the amount.
      const message = String(err?.message ?? err);
      if (/Monei API error 4\d\d/.test(message)) {
        await db.query(
          `UPDATE payment_requests SET status = 'failed', failure_message = ?, modified_at = UTC_TIMESTAMP(), modified_by = ?
            WHERE id = ? AND status = 'pending'`,
          [message.slice(0, 500), actor, refundId],
        );
        return { failure: { status: 502, error: 'The payment provider refused the refund.' } };
      }
      return { failure: { status: 502, error: 'The payment provider could not be reached; the refund is recorded as pending and its amount stays reserved.' } };
    }
    providerStatus = answer.providerStatus;
    providerRefundRef = answer.providerRefundRef;
    const outcome = refundOutcomeFromProvider(answer.providerStatus);
    // #4694: kept for a confirmed refund as for a refused one, never for one still in flight.
    const response = outcome === 'pending' ? { code: null, message: null } : providerResponseOf(answer);
    await db.query(
      `UPDATE payment_requests
          SET status = ?, provider_status = ?, provider_refund_ref = ?, failure_code = ?, failure_message = ?,
              completed_at = IF(? = 'completed', UTC_TIMESTAMP(), NULL), modified_at = UTC_TIMESTAMP(), modified_by = ?
        WHERE id = ? AND status = 'pending'`,
      [outcome, providerStatus, providerRefundRef,
        response.code, response.message,
        outcome, actor, refundId],
    );
    if (outcome === 'failed') {
      return { failure: { status: 502, error: `The payment provider did not refund the payment${answer.errorMessage ? `: ${answer.errorMessage}` : '.'}` } };
    }
    status = outcome;
    if (outcome === 'completed') {
      // #2935: the provider confirmed the money went back. The refund itself is
      // already recorded and the money moved, so a failure here must not undo
      // or hide it: the failure is logged, as the nightly run does for a
      // receipt it cannot auto-issue (#787).
      try {
        await db.transaction((tx) => issueRefundReceipt(tx, gymId, refundId, actor));
      } catch (err) {
        console.error(`Refund receipt for refund #${refundId} could not be issued:`, err);
      }
      await issueRefundRectificationSafely(gymId, refundId, actor);
    }
  }

  const refunds = await loadRefunds(db, original.id);
  const balance = refundBalance(toCents(original.amount), refunds);
  return {
    result: {
      billing_event_id: billingEventId,
      refund_payment_request_id: refundId,
      kind: refund.kind,
      method: refund.method,
      amount: fromCents(refund.amountCents),
      status,
      provider_status: providerStatus,
      provider_refund_ref: providerRefundRef,
      balance: {
        collected_amount: fromCents(balance.collectedCents),
        refunded_amount: fromCents(completedRefundCents(refunds)),
        refundable_amount: fromCents(balance.refundableCents),
        refund_state: refundState(balance.collectedCents, completedRefundCents(refunds)),
      },
    },
  };
}

type Log = Pick<typeof logger, 'info' | 'warn' | 'error'>;

/** At most this many refunded payments are looked up per cleanup run. */
export const REFUND_RECONCILE_BATCH_SIZE = 100;
/** A refund younger than this may still be inside its own refund call. */
export const REFUND_RECONCILE_MIN_AGE_MINUTES = 10;

export interface RefundReconcileResult { completed: number; failed: number }

/**
 * #2480 follow-up — a provider refund the refund call left `pending` (MONEI answered a
 * status still in flight, or could not be reached) is settled here from the
 * provider's own record, from `POST /billing/cleanup`. For each payment with
 * such a refund, MONEI is asked how much of it has been refunded in total and
 * `allocateProviderRefunds()` decides which pending refunds that covers: those
 * are completed (and get their Refund Receipt, #2935), one still uncovered
 * after a day is failed (its amount is released), the rest stay pending. A
 * payment the provider could not be asked about is left for the next run.
 * The rows are written under the Billing Event's row lock, as the refund
 * writer's are, and only while still `pending`.
 */
/** #3808 stage 7: one refunded payment whose pending provider refund the reconcile step considers. */
export interface PendingRefundOriginal { id: number; gym_id: string; member_id: number | null; billing_event_id: number; provider_ref: string; pending_amount: string | number | null }

/**
 * The refunded payments with a provider refund still pending, past its own call — the reconcile
 * step's selection, also read by the Sandbox (#3808 stage 7), optionally limited to one gym.
 */
export async function selectPendingRefundOriginals(gymId: string | null = null): Promise<PendingRefundOriginal[]> {
  const { rows } = await db.query<PendingRefundOriginal>(
    `SELECT o.id, o.gym_id, o.member_id, o.billing_event_id, o.provider_ref, SUM(r.amount) AS pending_amount
       FROM payment_requests r
       JOIN payment_requests o ON o.id = r.refund_of_payment_request_id
      WHERE r.transaction_type = 'refund' AND r.status = 'pending' AND r.method = 'provider'
        AND o.provider_ref IS NOT NULL
        AND r.created_at < DATE_SUB(UTC_TIMESTAMP(), INTERVAL ${REFUND_RECONCILE_MIN_AGE_MINUTES} MINUTE)${gymId ? ' AND o.gym_id = ?' : ''}
      GROUP BY o.id, o.gym_id, o.member_id, o.billing_event_id, o.provider_ref
      ORDER BY o.id
      LIMIT ${REFUND_RECONCILE_BATCH_SIZE}`,
    gymId ? [gymId] : [],
  );
  return rows;
}

/** #3808 stage 7: what the refund reconcile did for one payment, for a Debug report. */
export interface PendingRefundOutcome { completed: number; failed: number; providerStatus: string | null; error?: string }

export async function reconcilePendingProviderRefunds(
  log: Log,
  opts: { gymId?: string | null; onOutcome?: (o: PendingRefundOriginal, outcome: PendingRefundOutcome) => void | Promise<void> } = {},
): Promise<RefundReconcileResult> {
  const result: RefundReconcileResult = { completed: 0, failed: 0 };
  const originals = await selectPendingRefundOriginals(opts.gymId ?? null);
  const note = async (o: PendingRefundOriginal, outcome: PendingRefundOutcome) => { if (opts.onOutcome) await opts.onOutcome(o, outcome); };
  if (originals.length === 0) return result;

  let provider;
  try {
    provider = getPaymentProvider();
  } catch (err) {
    log.error({ err: (err as Error).message }, 'Refund reconcile: no payment provider configured');
    for (const o of originals) await note(o, { completed: 0, failed: 0, providerStatus: null, error: 'No payment provider configured' });
    return result;
  }

  for (const o of originals) {
    let answer;
    try {
      answer = await provider.getRefundedAmount(o.provider_ref);
    } catch (err) {
      log.warn({ paymentRequestId: o.id, err: (err as Error).message }, 'Refund reconcile: provider lookup failed, retried next run');
      await note(o, { completed: 0, failed: 0, providerStatus: null, error: (err as Error).message });
      continue;
    }
    const settled = await applyProviderRefundAnswer(o, answer, log);
    result.completed += settled.completed.length;
    result.failed += settled.failed.length;
    await note(o, { completed: settled.completed.length, failed: settled.failed.length, providerStatus: answer.providerStatus ?? null });
  }
  return result;
}

/** #4525: what one provider answer did to a payment's pending refunds. */
export interface RefundAnswerOutcome {
  /** The pending provider refunds past their own call that the answer was applied to. */
  considered: number[];
  completed: number[];
  failed: number[];
}

/**
 * Applies MONEI's answer about one refunded payment to its pending provider refunds, under the
 * Billing Event's row lock, and issues each completed refund's receipt and rectification. Shared
 * by the cleanup's step above and the 30-minute reconciliation job (#4525,
 * `api/payment-transaction-reconcile.ts`), so there is one rule for when a refund is settled.
 */
export async function applyProviderRefundAnswer(
  o: Pick<PendingRefundOriginal, 'id' | 'gym_id' | 'billing_event_id' | 'provider_ref'>,
  answer: { providerStatus?: string | null; refundedAmount: number | null },
  log: Log,
): Promise<RefundAnswerOutcome> {
  const settled = await db.transaction(async (tx) => {
    await tx.query('SELECT id FROM billing_events WHERE id = ? AND gym_id = ? FOR UPDATE', [o.billing_event_id, o.gym_id]);
    const { rows } = await tx.query<any>(
      `SELECT id, amount, status, method, TIMESTAMPDIFF(MINUTE, created_at, UTC_TIMESTAMP()) AS age_minutes
         FROM payment_requests
        WHERE refund_of_payment_request_id = ? AND transaction_type = 'refund'`,
      [o.id],
    );
    const completedCents = rows.filter((r: any) => r.status === 'completed' && r.method === 'provider')
      .reduce((sum: number, r: any) => sum + toCents(r.amount), 0);
    const pending = rows.filter((r: any) => r.status === 'pending' && r.method === 'provider'
      && Number(r.age_minutes) >= REFUND_RECONCILE_MIN_AGE_MINUTES)
      .map((r: any) => ({ id: Number(r.id), cents: toCents(r.amount), ageMinutes: Number(r.age_minutes) }));
    const decision = allocateProviderRefunds(answer.refundedAmount, completedCents, pending);
    for (const id of decision.completed) {
      await tx.query(
        `UPDATE payment_requests
            SET status = 'completed', provider_status = ?, provider_refund_ref = COALESCE(provider_refund_ref, ?),
                completed_at = UTC_TIMESTAMP(), modified_at = UTC_TIMESTAMP(), modified_by = ?
          WHERE id = ? AND status = 'pending'`,
        [answer.providerStatus, o.provider_ref, SYSTEM_ACTOR, id],
      );
    }
    for (const id of decision.failed) {
      await tx.query(
        `UPDATE payment_requests
            SET status = 'failed', provider_status = ?, failure_message = ?,
                modified_at = UTC_TIMESTAMP(), modified_by = ?
          WHERE id = ? AND status = 'pending'`,
        [answer.providerStatus, 'The payment provider has no record of this refund.', SYSTEM_ACTOR, id],
      );
    }
    return { considered: pending.map((p: { id: number }) => p.id), completed: decision.completed, failed: decision.failed };
  });
  for (const id of settled.completed) {
    // As in the refund call: the money moved, so a receipt failure is logged, never undone.
    try {
      await db.transaction((tx) => issueRefundReceipt(tx, o.gym_id, id, SYSTEM_ACTOR));
    } catch (err) {
      log.error({ refundId: id, err: (err as Error).message }, 'Refund reconcile: refund receipt could not be issued');
    }
    await issueRefundRectificationSafely(o.gym_id, id, SYSTEM_ACTOR,
      (msg, err) => log.error({ refundId: id, err: (err as Error)?.message }, msg));
  }
  return settled;
}
