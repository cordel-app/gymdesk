import { providerResponseOf } from './providerResponse';
import { resolveEventPayerFor } from '../api/payer-resolution';
import { recordPaymentAttempt } from '../api/payment-attempt';
import { PaymentTokenUnreadable, readPaymentToken } from '../api/payment-token';
import { SYSTEM_ACTOR } from './auditActor';
import { eventAssignmentSql, eventCarriedAssignmentsSql } from './billingEventOwnership';
import { ANCHOR_PLAN_SNAPSHOT_VALUE_SQL, assignmentOfAnchorSql, assignmentOfLegacyIdSql } from './planAssignments';
import { chargeGuard } from './chargeGuard';
import { classifyProviderStatus, normaliseProviderStatus } from './providerPaymentStatus';
import { billingAuditState, recordPaymentOutcomeAudit } from '../api/billing-event-audit';
import { recordProviderCallError } from '../api/provider-call-error';
import { AttemptMethod, ManualPaymentMethod } from './paymentAttemptMethod';
import crypto from 'crypto';
import { Tx, db } from '../infra/db';
import { logger } from '../lib/logger';
import { advanceBillingDate } from './billingDate';
import { recordStatusChange } from '../api/billing-events';
import { writeAssignmentLifecycle } from '../api/assignment-lifecycle-writer';
import { ASSIGNMENT_CADENCE } from '../api/assigned-plan-snapshot';
import { getPaymentProvider } from '../payments';
import type { ExecuteRecurringResult } from '../payments/types';
import { toMinorUnits } from '../payments/money';
import {
  BillingEventStatus,
  deriveBillingEventStatus,
  isPaymentActionable,
  isNonObligationEvent,
} from './billingEventStatus';
import { syncBillingEventStatuses } from '../api/billing-event-persisted-status';
import { isDueScheduledObligation, persistedStatusOf } from './billingEventPersistedStatus';

/**
 * #640: the two audited payment actions available on a failed/rejected Billing
 * Event, plus the read model behind the Details view.
 *
 * Both actions follow §3's rule — *never* append a second Billing Event. A
 * Billing Event is the charge; a Payment Transaction (`payment_requests`) is
 * an attempt to settle it, and an event carries 0..N of them. Retrying or
 * recording a front-desk payment therefore only adds transactions against the
 * existing `billing_event_id`, which flips the event's derived status without
 * rewriting the append-only ledger row.
 *
 * The audit trail itself (§5) lives in `audit_logs` — the routes call
 * `recordAudit` with the before/after snapshots these helpers return.
 */

/** Shared with the routes so they can answer with the right HTTP status. */
export interface ActionFailure {
  status: number;
  error: string;
}

export interface PaymentAttempt {
  payment_request_id: number;
  attempt: number;
  /** `pending`: in flight, or an unknown outcome the webhook or the read-back settles. */
  status: 'completed' | 'failed' | 'pending';
  provider_ref: string | null;
  failure_code: string | null;
  failure_message: string | null;
}

export interface RetryResult {
  billing_event_id: number;
  previous_status: BillingEventStatus | null;
  new_status: BillingEventStatus;
  attempts: PaymentAttempt[];
  /** True when both attempts failed and the assigned plan was paused. */
  membership_paused: boolean;
}

export interface ManualPaymentResult {
  method: ManualPaymentMethod;
  billing_event_id: number;
  previous_status: BillingEventStatus | null;
  new_status: BillingEventStatus;
  payment_request_id: number;
  amount: string;
  notes: string | null;
}

/** Q3 (#640): a Retry fires the charge and, only if the provider definitively refuses it, once more. */
const MAX_RETRY_ATTEMPTS = 2;

interface EventContext {
  id: number;
  gym_id: string;
  member_id: number | null;
  /** #4645 stage 2: the payer recorded on the event (NULL = resolved now). */
  payer_member_id: number | null;
  user_membership_id: number | null;
  /** #1325: the ProductSet version that owns the obligation, when one does. */
  product_set_id: number | null;
  billing_date: Date | string | null;
  event_type: string;
  amount: string | null;
  /** #3727: the event's name, sent as the provider's payment description. */
  name: string | null;
  charge_type_id: number | null;
  latest_tx_status: string | null;
  has_completed_tx: number;
  membership_status: string | null;
  last_attempt: number | null;
  /** #2480: the event was cancelled. */
  cancelled: number;
  /** #3816 stage 5: `billing_events.status`, what the guards and the reported previous status read. */
  persisted_status: string | null;
}

/**
 * Loads everything both actions need to decide whether they may run. The
 * `latest_tx_status` subquery is the same one the list endpoint uses — see
 * `deriveBillingEventStatus`.
 */
async function loadEventContext(
  gymId: string,
  billingEventId: number,
  exec: Pick<Tx, 'query'> = db,
): Promise<EventContext | null> {
  const { rows } = await exec.query<EventContext>(
    `SELECT be.id, be.gym_id, be.member_id, be.payer_member_id, ${eventAssignmentSql()} AS user_membership_id, be.event_type,
            be.product_set_id, be.billing_date,
            be.amount, be.name, be.charge_type_id, (be.cancelled_at IS NOT NULL) AS cancelled,
            be.status AS persisted_status,
            (SELECT pr.status FROM payment_requests pr
              WHERE pr.billing_event_id = be.id
              ORDER BY pr.created_at DESC, pr.id DESC LIMIT 1) AS latest_tx_status,
            (SELECT COUNT(*) FROM payment_requests pr
              WHERE pr.billing_event_id = be.id AND pr.status = 'completed') AS has_completed_tx,
            (SELECT MAX(pr.attempt) FROM payment_requests pr
              WHERE pr.billing_event_id = be.id) AS last_attempt,
            pa.status AS membership_status
       FROM billing_events be
       -- #2125 M6b-16: the assignment's status is its current plan snapshot's.
       LEFT JOIN plan_snapshots pa
         ON pa.gym_id = be.gym_id AND ${assignmentOfLegacyIdSql(eventAssignmentSql())}
      WHERE be.id = ? AND be.gym_id = ?`,
    [billingEventId, gymId],
  );
  return rows[0] ?? null;
}

/**
 * Shared guards: the event must exist, be in a failed/rejected state, not
 * already be settled, and hang off a membership (a `payment_requests` row
 * cannot exist without one).
 */
function guardActionable(ev: EventContext | null, opts: { waive?: boolean } = {}): ActionFailure | null {
  if (!ev) return { status: 404, error: 'Billing event not found' };
  if (Number(ev.has_completed_tx) > 0) {
    return { status: 409, error: 'This billing event has already been paid.' };
  }
  if (isNonObligationEvent(ev.event_type)) {
    return { status: 400, error: 'Payment actions are not available for a one-off purchase or a card verification.' };
  }
  if (Number(ev.cancelled) === 1) {
    return { status: 409, error: 'This billing event has been cancelled.' };
  }
  // #3816 stage 5: the persisted status decides. #1325: a ProductSet's obligation
  // that is due and nothing has collected — a member with no stored card is the
  // usual case — is payable by staff exactly like a failed one.
  const status = persistedStatusOf(ev.persisted_status);
  const scheduledAndDue = isDueScheduledObligation(ev.persisted_status, ev.billing_date);
  // #4170: a waiver also takes a Scheduled obligation not yet due (`paymentActionsFor()`).
  const scheduledWaivable = opts.waive === true && status === 'scheduled';
  if (!isPaymentActionable(status) && !scheduledAndDue && !scheduledWaivable) {
    return { status: 400, error: `Payment actions are only available for failed billing events (this one is '${status}').` };
  }
  if (!ev.product_set_id) {
    return { status: 400, error: 'This billing event is not linked to a ProductSet.' };
  }
  const amount = ev.amount != null ? parseFloat(ev.amount) : NaN;
  if (!(amount > 0)) {
    return { status: 400, error: 'This billing event has no amount to charge.' };
  }
  return null;
}

/**
 * #1325: the event of a ProductSet leaves the scheduled state once somebody has
 * dealt with it, and its type says how it ended. Idempotent and a no-op for a
 * legacy event (the type is already settled). #3816 stage 6: retyping is what
 * takes it off its schedule (`onScheduleSql()`); there is no flag to clear.
 */
async function closeScheduledEvent(tx: Tx, ev: EventContext, outcome: 'paid' | 'failed', actor: string | null): Promise<void> {
  if (!ev.product_set_id) return;
  await tx.query(
    `UPDATE billing_events SET event_type = ?,
            modified_at = UTC_TIMESTAMP(), modified_by = ?
      WHERE id = ? AND gym_id = ? AND event_type IN ('charge_created', 'failed_billing')`,
    [outcome === 'paid' ? 'recurring_payment' : 'failed_billing', actor, ev.id, ev.gym_id],
  );
  await syncBillingEventStatuses(tx, [ev.id]);
}

/**
 * The charge type a *charge* names. Nullable since migration 195 (a #788 card
 * verification bills nothing and carries NULL), so the fallback is no longer the
 * schema's requirement but the invariant these two paths keep: a row that moves
 * money always says what for.
 */
async function resolveChargeTypeId(ev: EventContext): Promise<number | null> {
  if (ev.charge_type_id) return ev.charge_type_id;
  const { rows } = await db.query<{ id: number }>(
    "SELECT id FROM charge_types WHERE code = 'membership_fee' LIMIT 1",
  );
  return rows[0]?.id ?? null;
}


/** Stamps §2's Modified At / Modified By on the parent Billing Event. */
async function stampEventModified(gymId: string, billingEventId: number, actor: string | null): Promise<void> {
  await db.query(
    'UPDATE billing_events SET modified_at = UTC_TIMESTAMP(), modified_by = ? WHERE id = ? AND gym_id = ?',
    [actor, billingEventId, gymId],
  );
}

async function insertTransaction(params: {
  ev: EventContext;
  chargeTypeId: number;
  amount: number;
  status: 'completed' | 'failed' | 'pending';
  source: 'retry' | 'manual';
  /** #1459: how the attempt was made; defaults from `source` (manual → cash, retry → provider). */
  method?: AttemptMethod;
  /** Runs inside the caller's transaction when given. */
  exec?: Pick<Tx, 'query'>;
  attempt: number;
  provider: string;
  providerOrder: string | null;
  providerRef: string | null;
  /** The provider's response code and message (#4694), or the diagnosis of a call that threw. */
  responseCode: string | null;
  responseMessage: string | null;
  notes: string | null;
  /** #1182: plain-text actor snapshot written as `created_by` / `modified_by`. */
  actor: string | null;
  /** #1325: the provider's own status, verbatim (a manual payment has none). */
  providerStatus?: string | null;
  /** #2123: who pays; NULL = the beneficiary (manual settlement). */
  payerMemberId?: number | null;
}): Promise<number> {
  const { insertId } = await (params.exec ?? db).query(
    `INSERT INTO payment_requests
       (gym_id, anchor_plan_snapshot_id, member_id, payer_member_id, amount, currency, charge_type_id,
        billing_event_id, status, provider, provider_order, provider_ref,
        source, attempt, created_by, failure_code, failure_message, notes,
        method, provider_status,
        created_at, completed_at, modified_at, modified_by)
     VALUES (?, ${ANCHOR_PLAN_SNAPSHOT_VALUE_SQL}, ?, ?, ?, 'EUR', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
             UTC_TIMESTAMP(), ?, UTC_TIMESTAMP(), ?)`,
    [
      params.ev.gym_id, params.ev.user_membership_id, params.ev.gym_id, params.ev.member_id, params.payerMemberId ?? null,
      params.amount.toFixed(2), params.chargeTypeId, params.ev.id,
      params.status, params.provider, params.providerOrder, params.providerRef,
      params.source, params.attempt, params.actor,
      params.responseCode, params.responseMessage, params.notes,
      params.method ?? (params.source === 'manual' ? 'cash' : 'provider'), params.providerStatus ?? null,
      params.status === 'completed' ? new Date() : null,
      params.actor,
    ],
  );
  await recordPaymentAttempt(params.exec ?? db, insertId);
  return insertId;
}

/**
 * Retry Payment (§3, Q3 option B): create a **new** Payment Transaction
 * against the **same** Billing Event and re-run the provider charge. A
 * rejection is retried once more; if that also fails the assigned plan is
 * paused, which in turn flips every covered member's payment status (derived
 * from their latest transaction — see `members.ts`).
 *
 * Each attempt is staged like Pay now's (`payNowAutomated()`): the eligibility, `chargeGuard()` and
 * the `pending` row under the event's row lock, then the provider outside any transaction, then its
 * answer. An answer that is not a definitive refusal (in flight, unknown, or a call that threw) may
 * have collected the money: the attempt stays `pending` for the webhook, nothing else is charged and
 * nothing is paused.
 */
export async function retryBillingEventPayment(
  gymId: string,
  billingEventId: number,
  actorUserId: string | null,
  actorSource: string,
  /** #1182: the plain-text actor snapshot, written as `modified_by` of a plan the rejections pause. */
  actorArg?: string | null,
): Promise<{ failure: ActionFailure } | { result: RetryResult }> {
  const actor = actorArg === undefined ? (actorUserId ? null : SYSTEM_ACTOR) : actorArg;
  const ev = await loadEventContext(gymId, billingEventId);
  const guard = guardActionable(ev);
  if (guard) return { failure: guard };
  const event = ev!;

  const chargeTypeId = await resolveChargeTypeId(event);
  if (!chargeTypeId) return { failure: { status: 500, error: 'charge_type membership_fee not configured' } };

  // #2123: the card is the payer's — the Family Owner's for a family obligation.
  const payer = event.member_id != null
    ? await resolveEventPayerFor(db, gymId, { member_id: event.member_id, payer_member_id: event.payer_member_id })
    : { payerMemberId: null as number | null };
  const { rows: pmRows } = await db.query<{ payment_token: string | null; sequence_id: string | null; provider: string }>(
    'SELECT payment_token, sequence_id, provider FROM payment_methods WHERE member_id = ? AND gym_id = ? LIMIT 1',
    [payer.payerMemberId, gymId],
  );
  const pm = pmRows[0];
  if (!pm?.payment_token || !pm?.sequence_id) {
    return {
      failure: {
        status: 400,
        error: 'This member has no stored payment method, so the charge cannot be retried. Record a manual payment instead.',
      },
    };
  }

  // #4688: an unreadable token is not a rejection — nothing is attempted, so nothing is paused.
  let paymentToken: string;
  try {
    paymentToken = readPaymentToken({ gymId, memberId: payer.payerMemberId! }, pm.payment_token, 'retry payment');
  } catch (err) {
    if (err instanceof PaymentTokenUnreadable) return { failure: { status: err.status, error: err.message } };
    throw err;
  }

  const previousStatus = persistedStatusOf(event.persisted_status);
  const amount = parseFloat(event.amount!);
  const attempts: PaymentAttempt[] = [];

  while (attempts.length < MAX_RETRY_ATTEMPTS && attempts.every((a) => a.status === 'failed')) {
    const orderId = `RETRY-${gymId.slice(0, 8)}-${event.id}-${crypto.randomUUID().slice(0, 8)}`;

    const staged = await db.transaction(async (tx): Promise<{ failure: ActionFailure } | { id: number; attempt: number }> => {
      await tx.query('SELECT id FROM billing_events WHERE id = ? AND gym_id = ? FOR UPDATE', [event.id, gymId]);
      const now = await loadEventContext(gymId, event.id, tx);
      const refused = guardActionable(now);
      if (refused) return { failure: refused };
      // #1325: the duplicate-charge rule, over the raw status of every earlier
      // attempt — a settled, in-flight, unknown or refunded one refuses the retry.
      const guarded = chargeGuard(await loadEarlierAttempts(tx, event.id));
      if (!guarded.allowed) {
        return { failure: { status: 409, error: `This charge cannot be retried (${guarded.reason}); reconcile the earlier attempt first.` } };
      }
      const attempt = Number(now!.last_attempt ?? 0) + 1;
      const id = await insertTransaction({
        ev: event, chargeTypeId, amount, status: 'pending', source: 'retry', attempt,
        provider: pm.provider, providerOrder: orderId, providerRef: null,
        responseCode: null, responseMessage: null, notes: null, actor,
        payerMemberId: payer.payerMemberId, exec: tx,
      });
      return { id: Number(id), attempt };
    });
    if ('failure' in staged) {
      // Somebody else dealt with the event after the first refusal: this retry ends there.
      if (attempts.length > 0) break;
      return staged;
    }

    let answer: ExecuteRecurringResult;
    try {
      answer = await getPaymentProvider().executeRecurring({
        orderId,
        amount: toMinorUnits(amount),
        currency: 'EUR',
        paymentToken,
        sequenceId: pm.sequence_id,
        // #3727: a retry carries its Billing Event's name as MONEI's description.
        ...(event.name ? { description: event.name } : {}),
      });
    } catch (err) {
      const failure = await recordProviderCallError({
        gymId, paymentRequestId: staged.id, billingEventId: event.id, orderId, err,
        secrets: [paymentToken, pm.sequence_id], actor, context: 'retry payment',
      });
      attempts.push({
        payment_request_id: staged.id, attempt: staged.attempt, status: 'pending', provider_ref: null,
        failure_code: failure.code, failure_message: failure.message,
      });
      break;
    }

    const status = await recordRetryAnswer(event, staged.id, answer, actor);
    const response = providerResponseOf(answer);
    attempts.push({
      payment_request_id: staged.id, attempt: staged.attempt, status,
      provider_ref: answer.providerRef ?? null,
      failure_code: status === 'failed' ? response.code : null, failure_message: status === 'failed' ? response.message : null,
    });
  }

  const last = attempts[attempts.length - 1].status;
  let membershipPaused = false;
  if (attempts.length === MAX_RETRY_ATTEMPTS && last === 'failed') {
    // Q3: two consecutive rejections pause the assigned plans. The status flip
    // goes through the same append-only ledger row every other transition
    // writes (`recordStatusChange`), so the pause is explicable from the ledger.
    // #4471 stage 6: the event is the money of every plan its set carries
    // (`eventCarriedAssignmentsSql()`), so each of them that is `active` is
    // paused, as the nightly run's pause after failed days does (stage 4) — not
    // only one plan the event happened to name.
    await db.transaction(async (tx) => {
      // #2125 M6b-47: each assignment's status is read off its current snapshot
      // (`assignmentOfAnchorSql()`), never from `user_memberships`; the pause is written on the
      // anchor (`writeAssignmentLifecycle()`), guarded on `active`, which serialises two pauses.
      const { rows: current } = await tx.query<{ id: number; member_id: number; status: string }>(
        `SELECT pa.anchor_plan_snapshot_id AS id, pa.member_id, pa.status
           FROM billing_events be JOIN plan_snapshots pa ON pa.gym_id = be.gym_id
            AND pa.anchor_plan_snapshot_id IN ${eventCarriedAssignmentsSql('be')}
            AND ${assignmentOfAnchorSql('pa.anchor_plan_snapshot_id', 'pa')}
          WHERE be.id = ? AND be.gym_id = ?
          ORDER BY pa.anchor_plan_snapshot_id`,
        [event.id, gymId],
      );
      for (const um of current) {
        if (um.status !== 'active') continue;
        const rowCount = await writeAssignmentLifecycle(tx, gymId, Number(um.id), {
          status: 'paused', from: 'active', actor,
        });
        if (rowCount === 0) continue;
        await recordStatusChange(tx, {
          gymId, userMembershipId: Number(um.id), memberId: Number(um.member_id),
          previousStatus: um.status, newStatus: 'paused',
          source: actorSource, actorUserId,
        });
        membershipPaused = true;
      }
    });
  }

  await stampEventModified(gymId, event.id, actor);

  // Stopped after one refusal because the event moved on meanwhile: its own status is the answer.
  const stopped = last === 'failed' && attempts.length < MAX_RETRY_ATTEMPTS
    ? persistedStatusOf((await loadEventContext(gymId, event.id))?.persisted_status ?? null) : null;

  return {
    result: {
      billing_event_id: event.id,
      previous_status: previousStatus,
      new_status: stopped ?? (last === 'completed' ? 'paid' : last),
      attempts,
      membership_paused: membershipPaused,
    },
  };
}

/**
 * Writes the provider's answer onto a Retry's staged attempt and closes its event with it, answering
 * the status the attempt was left in. Only a definitive refusal is `failed`; an answer the webhook got
 * to first stands. A write that fails leaves the attempt `pending`, which `chargeGuard()` keeps unresolved.
 */
async function recordRetryAnswer(
  ev: EventContext, paymentRequestId: number, answer: ExecuteRecurringResult, actor: string | null,
): Promise<PaymentAttempt['status']> {
  // #3289: only the provider's own status is stored; an answer with none is decided by its success flag.
  const raw = normaliseProviderStatus(answer.providerStatus ?? null);
  const cls = classifyProviderStatus(raw ?? (answer.success ? 'SUCCEEDED' : 'FAILED'));
  const status = answer.success && cls === 'settled' ? 'completed' : cls === 'unsuccessful' ? 'failed' : 'pending';
  const response = providerResponseOf(answer);
  try {
    return await db.transaction(async (tx) => {
      await tx.query('SELECT id FROM billing_events WHERE id = ? AND gym_id = ? FOR UPDATE', [ev.id, ev.gym_id]);
      const before = await billingAuditState(tx, paymentRequestId);
      const { rowCount } = await tx.query(
        `UPDATE payment_requests SET status = ?, provider_ref = ?, provider_status = ?, failure_code = ?, failure_message = ?,
                completed_at = ${status === 'completed' ? 'UTC_TIMESTAMP()' : 'NULL'},
                modified_at = UTC_TIMESTAMP(), modified_by = ?
          WHERE id = ? AND gym_id = ? AND status = 'pending'`,
        [status, answer.providerRef ?? null, raw, response.code, response.message, actor, paymentRequestId, ev.gym_id]);
      if (!rowCount) {
        const { rows } = await tx.query<{ status: string }>(
          'SELECT status FROM payment_requests WHERE id = ? AND gym_id = ?', [paymentRequestId, ev.gym_id]);
        return rows[0]?.status === 'completed' ? 'completed' : rows[0]?.status === 'pending' ? 'pending' : 'failed';
      }
      // #2480: cancelled meanwhile, so the money is recorded and the event stays as staff left it.
      const { rows: cancelled } = await tx.query(
        'SELECT id FROM billing_events WHERE id = ? AND gym_id = ? AND cancelled_at IS NOT NULL', [ev.id, ev.gym_id]);
      if (status !== 'pending' && !cancelled[0]) {
        await closeScheduledEvent(tx, ev, status === 'completed' ? 'paid' : 'failed', actor);
      }
      await recordPaymentOutcomeAudit(tx, paymentRequestId, before);
      return status;
    });
  } catch (err) {
    logger.error({ gymId: ev.gym_id, paymentRequestId, billingEventId: ev.id, err: (err as Error).message },
      'retry payment: recording the provider answer failed');
    return 'pending';
  }
}

/**
 * Manual payment (§4, formerly "Flag as Paid"): records a front-desk payment
 * as a completed Payment Transaction on the same Billing Event. No provider
 * call, no new ledger row — the event simply reads as paid because its latest
 * transaction is completed.
 */
export async function recordManualPayment(
  gymId: string,
  billingEventId: number,
  actorUserId: string | null,
  input: { amount?: unknown; notes?: unknown },
  /** #1182: the plain-text actor snapshot (`resolveRequestActor()`); omitted with no user = System. */
  actorArg?: string | null,
  /** #1459: `cash` (default) or `card_terminal`; neither calls the online provider. */
  method: ManualPaymentMethod = 'cash',
): Promise<{ failure: ActionFailure } | { result: ManualPaymentResult }> {
  const actor = actorArg === undefined ? (actorUserId ? null : SYSTEM_ACTOR) : actorArg;

  // #1459: the event's row lock is what makes a duplicate settlement
  // impossible, not the button: two concurrent requests serialise here and the
  // second one reads the first one's completed attempt and answers 409.
  return db.transaction(async (tx) => {
    await tx.query('SELECT id FROM billing_events WHERE id = ? AND gym_id = ? FOR UPDATE', [billingEventId, gymId]);
    const ev = await loadEventContext(gymId, billingEventId, tx);
    const guard = guardActionable(ev);
    if (guard) return { failure: guard };
    const event = ev!;

    const earlier = await loadEarlierAttempts(tx, event.id);
    const guarded = chargeGuard(earlier);
    if (!guarded.allowed) {
      return { failure: { status: 409, error: `This payment cannot be recorded (${guarded.reason}); reconcile the earlier attempt first.` } };
    }

    const chargeTypeId = await resolveChargeTypeId(event);
    if (!chargeTypeId) return { failure: { status: 500, error: 'charge_type membership_fee not configured' } };

    // Defaults to the event's own amount; an explicit amount (a partial or
    // renegotiated settlement) is accepted but must be a positive number. The
    // confirmation modal never sends one (#1459: the full outstanding amount).
    let amount = parseFloat(event.amount!);
    if (input.amount != null && input.amount !== '') {
      const parsed = parseFloat(String(input.amount));
      if (isNaN(parsed) || parsed <= 0) {
        return { failure: { status: 400, error: 'amount must be greater than 0' } };
      }
      amount = parsed;
    }

    const notes = typeof input.notes === 'string' && input.notes.trim()
      ? input.notes.trim().slice(0, 500)
      : null;

    const previousStatus = persistedStatusOf(event.persisted_status);

    const paymentRequestId = await insertTransaction({
      ev: event, chargeTypeId, amount, status: 'completed', source: 'manual', method,
      attempt: Number(event.last_attempt ?? 0) + 1,
      provider: 'manual', providerOrder: null, providerRef: null,
      responseCode: null, responseMessage: null, notes, actor, exec: tx,
    });

    await closeScheduledEvent(tx, event, 'paid', actor);
    await tx.query(
      'UPDATE billing_events SET modified_at = UTC_TIMESTAMP(), modified_by = ? WHERE id = ? AND gym_id = ?',
      [actor, event.id, gymId],
    );

    return {
      result: {
        method,
        billing_event_id: event.id,
        previous_status: previousStatus,
        new_status: 'paid' as BillingEventStatus,
        payment_request_id: paymentRequestId,
        amount: amount.toFixed(2),
        notes,
      },
    };
  });
}

export interface WaiveResult {
  billing_event_id: number;
  previous_status: BillingEventStatus | null;
  /** The amount the gym gave up; the attempt itself carries 0.00 so no total counts it as money. */
  waived_amount: string;
  reason: string;
  payment_request_id: number;
}

/**
 * #1459 — **Waive**: staff give up an outstanding amount. A `waive` attempt
 * (amount 0.00, like the nightly run's own waiver, so nothing summing
 * collected money can count it) is written on the **same** event, which
 * becomes `waived_billing` — a type no receipt is ever issued for. No provider
 * call, no new ledger row, and it is never a received payment. Eligibility is
 * the manual payment's exactly (`guardActionable` + `chargeGuard`, under the
 * event's row lock); a reason is required and goes on the attempt's notes and
 * the audit row. It does not reactivate or pause anything: reactivation stays
 * explicit.
 */
export async function waiveBillingEvent(
  gymId: string,
  billingEventId: number,
  actorUserId: string | null,
  input: { reason?: unknown },
  actorArg?: string | null,
): Promise<{ failure: ActionFailure } | { result: WaiveResult }> {
  const actor = actorArg === undefined ? (actorUserId ? null : SYSTEM_ACTOR) : actorArg;
  const reason = typeof input.reason === 'string' ? input.reason.trim().slice(0, 500) : '';
  if (!reason) return { failure: { status: 400, error: 'A reason is required to waive an amount.' } };

  return db.transaction(async (tx) => {
    await tx.query('SELECT id FROM billing_events WHERE id = ? AND gym_id = ? FOR UPDATE', [billingEventId, gymId]);
    const ev = await loadEventContext(gymId, billingEventId, tx);
    const guard = guardActionable(ev, { waive: true });
    if (guard) return { failure: guard };
    const event = ev!;

    const guarded = chargeGuard(await loadEarlierAttempts(tx, event.id));
    if (!guarded.allowed) {
      return { failure: { status: 409, error: `This amount cannot be waived (${guarded.reason}); reconcile the earlier attempt first.` } };
    }
    const chargeTypeId = await resolveChargeTypeId(event);
    if (!chargeTypeId) return { failure: { status: 500, error: 'charge_type membership_fee not configured' } };

    const previousStatus = persistedStatusOf(event.persisted_status);
    const waived = parseFloat(event.amount!);

    const paymentRequestId = await insertTransaction({
      ev: event, chargeTypeId, amount: 0, status: 'completed', source: 'manual', method: 'waive',
      attempt: Number(event.last_attempt ?? 0) + 1,
      provider: 'manual', providerOrder: null, providerRef: null,
      responseCode: null, responseMessage: null, notes: reason, actor, exec: tx,
    });
    await tx.query(
      `UPDATE billing_events SET event_type = 'waived_billing',
              modified_at = UTC_TIMESTAMP(), modified_by = ?
        WHERE id = ? AND gym_id = ?`,
      [actor, event.id, gymId],
    );
    await syncBillingEventStatuses(tx, [event.id]);

    return {
      result: {
        billing_event_id: event.id,
        previous_status: previousStatus,
        waived_amount: waived.toFixed(2),
        reason,
        payment_request_id: paymentRequestId,
      },
    };
  });
}

/** Every earlier attempt of the event, in the shape `chargeGuard()` reads. */
async function loadEarlierAttempts(exec: Pick<Tx, 'query'>, billingEventId: number) {
  const { rows } = await exec.query<any>(
    'SELECT id, method, provider_status, provider_ref, status FROM payment_requests WHERE billing_event_id = ?',
    [billingEventId],
  );
  return rows.map((a: any) => ({
    id: Number(a.id), method: (a.method ?? 'provider') as AttemptMethod,
    providerStatus: a.provider_status ?? null, providerRef: a.provider_ref ?? null, status: String(a.status),
  }));
}
