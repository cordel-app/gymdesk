import { providerResponseOf } from '../domain/providerResponse';
import { confirmationStage } from '../infra/cartConfirmation';
import { touchProcessedProviderResponse } from './payment-transaction-updated-at';
import { methodForNewEvent } from './billing-event-method-default';
import { ensurePaidEventDocuments } from './paid-event-documents';
import type { logger } from '../lib/logger';
import { SYSTEM_ACTOR } from '../domain/auditActor';
import { CARD_UPDATE_SOURCE, isApprovedCardVerification } from '../domain/storedCards';
import { classifyProviderStatus, normaliseProviderStatus } from '../domain/providerPaymentStatus';
import { PRODUCT_PURCHASE_SOURCE } from '../domain/memberProductPurchase';
import { recordedPayer } from '../domain/payerResolution';
import { hasRecurringCredentials } from '../domain/checkoutTokenisation';
import { loadStoredCredentials } from './checkout-tokenisation';
import { storeCardCredentials } from './payment-token';
import { db, type Tx } from '../infra/db';
import { getPaymentProvider } from '../payments';
import type { WebhookPayload } from '../payments/types';
import { PENDING_PAYMENT_STATUS, commitAssignment } from './assignment-commit';
import { activeProductSetIdForMember, productSetIdForAssignment } from './product-set-bridge';
import { activateWithEvents } from './product-set-configuration';
import { productSetCarriedAssignmentsSql } from '../domain/planAssignments';
import { closeAsPaid } from './billing-event-pay-now';
import { cancelProductPurchase, completeProductPurchase } from './me-products';
import { billingAuditState, recordBillingEventCreatedAudit, recordPaymentOutcomeAudit } from './billing-event-audit';

/**
 * #2087: the one place a provider's answer about a payment becomes our rows.
 *
 * Three callers hand it the provider's own payload and nothing else:
 *
 *  - `POST /webhooks/payment` — MONEI's signed callback (`via: 'webhook'`);
 *  - `POST /payment-page/payments/:paymentId/confirm` — the hosted page, once
 *    `confirmPayment()` resolves, asks the API to read the payment back from
 *    MONEI (`via: 'confirm'`);
 *  - `POST /billing/cleanup` — before an opened request is written off
 *    (`via: 'cleanup'`).
 *
 * The browser's own status never reaches this function: the confirmation is a
 * prompt to ask MONEI, and MONEI's answer is what settles.
 *
 * Whichever caller arrives first settles; the others find the row `completed`
 * and change nothing. The row is read `FOR UPDATE` inside the transaction that
 * settles it, so a webhook and a confirmation landing together cannot both pass
 * the `settleable` check (they could while the read was unlocked and outside the
 * transaction, and the branch that writes a missing Billing Event would have
 * written two).
 */

export type SettleVia = 'webhook' | 'confirm' | 'cleanup' | 'refresh';

/**
 * #4122: a staff member's *Refresh payment status* is a person acting, so its
 * audit entries name that person (`currentRequestActor()`), never a system source.
 */
function auditSource(via: SettleVia): Exclude<SettleVia, 'refresh'> | null {
  return via === 'refresh' ? null : via;
}

export type SettleOutcome =
  /** No `payment_requests` row carries this order id. */
  | { kind: 'no_request' }
  /** The row was already terminal and this payload may not reopen it. */
  | { kind: 'already_processed'; status: string }
  /** The row now holds this outcome. */
  | { kind: 'settled'; status: 'completed' | 'failed' | 'expired' }
  /** The provider has no outcome yet; nothing was written. */
  | { kind: 'intermediate' };

type Log = Pick<typeof logger, 'info' | 'warn' | 'error'>;

interface RequestRow {
  id: number;
  gym_id: string;
  user_membership_id: number | null;
  member_id: number;
  payer_member_id: number | null;
  charge_type_id: number | null;
  amount: string;
  status: string;
  source: string;
  billing_event_id: number | null;
}

/**
 * A Billing Event is paid once, so when one attempt on it completes, every other
 * attempt still `pending` on that event is closed as `expired`. Each Pay now
 * raises a new attempt on the same initial event, and until this the ones a
 * member opened and abandoned stayed `pending` after the event was paid: My
 * Products kept showing "You have a pending payment" with a Pay now that would
 * have charged a paid cycle again. An expired attempt still accepts a
 * `completed` payload (#789 — the provider is the source of truth about money),
 * so closing one can never lose a payment that was in fact made.
 */
async function closeSiblingAttempts(
  tx: Tx,
  gymId: string,
  billingEventId: number | null,
  completedRequestId: number,
  via: SettleVia,
): Promise<void> {
  if (billingEventId == null) return;
  // #3571: each sibling closed is its own outcome entry.
  const { rows: siblings } = await tx.query<{ id: number }>(
    `SELECT id FROM payment_requests
      WHERE gym_id = ? AND billing_event_id = ? AND id <> ? AND status = 'pending' FOR UPDATE`,
    [gymId, billingEventId, completedRequestId]);
  const before = await Promise.all(siblings.map((r) => billingAuditState(tx, Number(r.id))));
  await tx.query(
    `UPDATE payment_requests
     SET status = 'expired', page_token = NULL, modified_at = UTC_TIMESTAMP(), modified_by = ?
     WHERE gym_id = ? AND billing_event_id = ? AND id <> ? AND status = 'pending'`,
    [SYSTEM_ACTOR, gymId, billingEventId, completedRequestId],
  );
  for (let i = 0; i < siblings.length; i += 1) {
    await recordPaymentOutcomeAudit(tx, Number(siblings[i].id), before[i], auditSource(via));
  }
}

/** #2123: the card belongs to whoever pays — the Family Owner for a family obligation. */
async function storeCard(tx: Tx, pr: RequestRow, payload: WebhookPayload, log: Log): Promise<boolean> {
  const payer = recordedPayer(pr);
  // #4860: with no usable encryption key the card is not saved; the payment is recorded all the same.
  const card = await storeCardCredentials(tx, { gymId: pr.gym_id, memberId: Number(payer) },
    { paymentToken: payload.paymentToken!, sequenceId: payload.sequenceId! }, log);
  if (!card) return false;
  await tx.query(
    `INSERT INTO payment_methods
       (gym_id, member_id, provider, payment_token, sequence_id, token_key_version, card_last4, card_brand, updated_at)
     VALUES (?, ?, 'monei', ?, ?, ?, ?, ?, UTC_TIMESTAMP())
     ON DUPLICATE KEY UPDATE
       payment_token = VALUES(payment_token),
       sequence_id   = VALUES(sequence_id),
       token_key_version = VALUES(token_key_version),
       card_last4    = VALUES(card_last4),
       card_brand    = VALUES(card_brand),
       updated_at    = UTC_TIMESTAMP()`,
    [pr.gym_id, payer, card.payment_token, card.sequence_id, card.token_key_version, payload.cardLast4, payload.cardBrand],
  );
  return true;
}

async function isEventCancelled(tx: Tx, gymId: string, billingEventId: number | null): Promise<boolean> {
  if (billingEventId == null) return false;
  const { rows } = await tx.query<{ cancelled: number }>(
    'SELECT (cancelled_at IS NOT NULL) AS cancelled FROM billing_events WHERE id = ? AND gym_id = ?',
    [billingEventId, gymId]);
  return Number(rows[0]?.cancelled ?? 0) === 1;
}

/**
 * #4471 stage 6 — the assignments a completed payment request pays for: the one it names
 * (`payment_requests.anchor_plan_snapshot_id`), or, when it names none and was raised on a Billing
 * Event, every plan the event's own Product Set carries (`productSetCarriedAssignmentsSql()`) — an
 * event of a set carrying several plans is the whole set's, with no plan of it standing for the rest.
 * Ordered by assignment id so two settlements lock the plans in the same order.
 */
async function assignmentsPaidBy(
  tx: Tx, pr: { gym_id: string; user_membership_id: number | null; billing_event_id: number | null },
): Promise<number[]> {
  if (pr.user_membership_id != null) return [Number(pr.user_membership_id)];
  if (pr.billing_event_id == null) return [];
  const { rows } = await tx.query<{ id: number }>(
    `SELECT DISTINCT pa.anchor_plan_snapshot_id AS id
       FROM billing_events be JOIN product_sets ps ON ps.id = be.product_set_id AND ps.gym_id = be.gym_id
       JOIN plan_snapshots pa ON pa.gym_id = be.gym_id AND pa.id = pa.anchor_plan_snapshot_id
        AND pa.anchor_plan_snapshot_id IN ${productSetCarriedAssignmentsSql('ps')}
      WHERE be.id = ? AND be.gym_id = ?
      ORDER BY id`,
    [pr.billing_event_id, pr.gym_id],
  );
  return rows.map((r) => Number(r.id));
}

export async function settlePaymentRequest(
  payload: WebhookPayload,
  opts: { via: SettleVia; log: Log },
): Promise<SettleOutcome> {
  const outcome = await settleInTransaction(payload, opts);
  if (outcome.kind === 'settled' && outcome.status === 'completed') {
    // #2567 stage 3 / #3511: the event is paid now — its receipt number and
    // simplified invoice (with the paid representation). Best-effort and
    // logged: the money is already recorded, and the nightly reconciliation
    // retries whatever fails here.
    try {
      const { rows } = await db.query<{ gym_id: string; billing_event_id: number | null }>(
        'SELECT gym_id, billing_event_id FROM payment_requests WHERE provider_order = ?', [payload.orderId]);
      if (rows[0]?.billing_event_id) await ensurePaidEventDocuments(rows[0].gym_id, rows[0].billing_event_id, opts.log);
    } catch (err) {
      opts.log.warn({ orderId: payload.orderId, err: String((err as any)?.message ?? err) }, 'Paid event documents failed');
    }
  }
  return outcome;
}

async function settleInTransaction(
  payload: WebhookPayload,
  opts: { via: SettleVia; log: Log },
): Promise<SettleOutcome> {
  const { via, log } = opts;
  const ctx = { via, orderId: payload.orderId };

  return confirmationStage('settle_payment', () => db.transaction(async (tx): Promise<SettleOutcome> => {
    const { rows } = await tx.query<RequestRow>(
      `SELECT id, gym_id, anchor_plan_snapshot_id AS user_membership_id, member_id, payer_member_id, charge_type_id, amount, status, source, billing_event_id
         FROM payment_requests WHERE provider_order = ? FOR UPDATE`,
      [payload.orderId],
    );

    if (!rows[0]) {
      log.warn(ctx, 'Payment settlement: no matching payment_request');
      return { kind: 'no_request' };
    }

    const pr = rows[0];

    // A card verification MONEI approved reads `AUTHORIZED` (nothing is
    // captured), which every other path treats as in flight: here it is the
    // verification's final answer, so it completes the request and stores the
    // token. A payment with an amount is untouched.
    if (pr.source === CARD_UPDATE_SOURCE && payload.status === 'pending'
        && isApprovedCardVerification(payload.providerStatus)) {
      payload = { ...payload, status: 'completed' };
    }

    // #789 — the provider is the source of truth about money. A `pending` row
    // is the normal case, but an `expired` one still accepts a `completed`
    // payload: cleanup can expire a request whose page was opened, and MONEI
    // can retry a webhook after a transient 5xx on our side, yet neither is
    // worth losing a charge over. Deliberately narrow: only `completed` may
    // revive a terminal row, a `failed`/`expired` payload on a terminal row
    // changes nothing, and an already-`completed` row is always skipped — which
    // is what keeps every caller idempotent.
    const settleable =
      pr.status === 'pending'
      // #3309: a member-cancelled attempt is recorded too if the money was captured after all; its
      // event is `cancelled_at`, so the payment activates nothing (#2533 stage 2) and is refundable.
      // #3864: an attempt the 24-hour checkout expiry closed (`expired_24h`) is recorded the same way.
      || ((pr.status === 'expired' || pr.status === 'expired_24h' || pr.status === 'cancelled') && payload.status === 'completed');

    if (!settleable) {
      // #4437: a payment settled from a read-back that carried no token (the confirm route can win
      // the race with the webhook) still has its card stored from the later delivery that does —
      // but only while the payer holds no complete credentials, so a replayed old delivery never
      // overwrites a card stored since. A card verification keeps its own path (#788).
      if (pr.status === 'completed' && payload.status === 'completed' && pr.source !== CARD_UPDATE_SOURCE
          && payload.paymentToken && payload.sequenceId) {
        const payerId = recordedPayer(pr);
        if (payerId != null && !hasRecurringCredentials(await loadStoredCredentials(tx, pr.gym_id, payerId))) {
          if (await storeCard(tx, pr, payload, log)) {
            log.info({ ...ctx, paymentRequestId: pr.id }, 'Payment settlement: card stored from a later delivery');
          }
        }
      }
      log.info({ ...ctx, status: pr.status }, 'Payment settlement: already processed, skipping');
      return { kind: 'already_processed', status: pr.status };
    }

    // #2533 stage 2: a Billing Event staff cancelled is an administrative
    // terminal state. The payment result is still recorded on its attempt (the
    // provider is the source of truth about money, and the raw and normalized
    // statuses are kept), but nothing is activated or completed from it: the
    // event stays `cancelled` and the money is left for staff to review and
    // refund.
    const eventCancelled = await isEventCancelled(tx, pr.gym_id, pr.billing_event_id);

    // #3571: the outcome is audited in this transaction, only on a branch that
    // settles — a payload delivered again returned above and records nothing.
    const auditBefore = await billingAuditState(tx, pr.id);
    // #4694: a definitive answer brings its own code and message, on success as
    // on failure. They replace the pair as a whole, so the diagnosis of an
    // earlier call that threw never reads as this answer's.
    const response = providerResponseOf(payload);
    const settled = async (status: 'completed' | 'failed' | 'expired'): Promise<SettleOutcome> => {
      await recordPaymentOutcomeAudit(tx, pr.id, auditBefore, auditSource(via));
      return { kind: 'settled', status };
    };

    if (payload.status === 'completed' && pr.source === CARD_UPDATE_SOURCE) {
      // #788: a card replacement is a zero-amount verification, not a payment.
      // It settles no cycle, so it writes no Billing Event and clears none of
      // #785's dunning counters — the rejection that started the member
      // replacing their card is still owed. All it does is store the new token.
      await tx.query(
        `UPDATE payment_requests
         SET status = 'completed', provider_ref = ?, failure_code = ?, failure_message = ?, completed_at = UTC_TIMESTAMP(),
             modified_at = UTC_TIMESTAMP(), modified_by = ?
         WHERE id = ?`,
        [payload.providerRef, response.code, response.message, SYSTEM_ACTOR, pr.id],
      );

      if (payload.paymentToken && payload.sequenceId) {
        await storeCard(tx, pr, payload, log);
      } else {
        // Nothing reusable to store, so the old card still stands. Logged
        // rather than failed: asking again cannot conjure a token.
        log.warn(ctx, 'Payment settlement: card update completed without a token');
      }

      log.info({ ...ctx, paymentRequestId: pr.id }, 'Payment settlement: card updated');
      return settled('completed');
    }

    if (payload.status === 'completed' && pr.source === PRODUCT_PURCHASE_SOURCE) {
      // #1121 stage 2: a Product the member bought settles no membership
      // cycle — it stamps no billing date and clears no dunning counter.
      // #4437: it stores the payer's card only when the payment opened their
      // recurring sequence (a Members App first payment, `startRecurringSequence`):
      // MONEI returns a `sequenceId` for nothing else.
      await tx.query(
        `UPDATE payment_requests
         SET status = 'completed', provider_ref = ?, provider_status = COALESCE(?, provider_status),
             failure_code = ?, failure_message = ?, completed_at = UTC_TIMESTAMP(),
             modified_at = UTC_TIMESTAMP(), modified_by = ?
         WHERE id = ?`,
        [payload.providerRef, normaliseProviderStatus(payload.providerStatus ?? null), response.code, response.message, SYSTEM_ACTOR, pr.id],
      );

      if (payload.paymentToken && payload.sequenceId) {
        await storeCard(tx, pr, payload, log);
      }

      // The purchase's `product_purchase` Billing Event was written with the
      // request (#1325 PR 2); a request that predates that gets one here so
      // the ledger still records the money that arrived.
      if (pr.billing_event_id == null) {
        const { insertId: billingEventId } = await tx.query(
          `INSERT INTO billing_events
             (gym_id, member_id, payer_member_id, payment_method, event_type, amount, charge_type_id, source, created_by)
           VALUES (?, ?, ?, ?, 'product_purchase', ?, ?, 'provider', ?)`,
          [pr.gym_id, pr.member_id, recordedPayer(pr), await methodForNewEvent(tx, pr.gym_id, recordedPayer(pr)), pr.amount, pr.charge_type_id, SYSTEM_ACTOR],
        );
        await tx.query(
          `UPDATE payment_requests SET billing_event_id = ?, modified_at = UTC_TIMESTAMP(), modified_by = ? WHERE id = ?`,
          [billingEventId, SYSTEM_ACTOR, pr.id],
        );
        await recordBillingEventCreatedAudit(tx, pr.gym_id, Number(billingEventId), auditSource(via));
      }

      await closeSiblingAttempts(tx, pr.gym_id, pr.billing_event_id, pr.id, via);
      if (eventCancelled) {
        log.warn({ ...ctx, paymentRequestId: pr.id, billingEventId: pr.billing_event_id },
          'Payment settlement: payment collected on a cancelled billing event; purchase not completed, review for refund');
        return settled('completed');
      }
      const completed = await completeProductPurchase(tx, pr.gym_id, pr.id);
      if (completed === 0) {
        log.warn(
          { ...ctx, paymentRequestId: pr.id },
          'Payment settlement: product purchase payment with no pending purchase to complete',
        );
      }

      log.info({ ...ctx, paymentRequestId: pr.id }, 'Payment settlement: product purchase completed');
      return settled('completed');
    }

    if (payload.status === 'completed') {
      if (pr.status === 'expired' || pr.status === 'expired_24h' || pr.status === 'cancelled') {
        log.warn({ ...ctx, paymentRequestId: pr.id }, 'Payment settlement: completing a request cleanup had already expired');
      }

      await tx.query(
        `UPDATE payment_requests
         SET status = 'completed', provider_ref = ?, provider_status = COALESCE(?, provider_status),
             failure_code = ?, failure_message = ?, completed_at = UTC_TIMESTAMP(),
             modified_at = UTC_TIMESTAMP(), modified_by = ?
         WHERE id = ?`,
        [payload.providerRef, normaliseProviderStatus(payload.providerStatus ?? null), response.code, response.message, SYSTEM_ACTOR, pr.id],
      );
      await closeSiblingAttempts(tx, pr.gym_id, pr.billing_event_id, pr.id, via);

      if (payload.paymentToken && payload.sequenceId) {
        await storeCard(tx, pr, payload, log);
      }

      if (eventCancelled) {
        log.warn({ ...ctx, paymentRequestId: pr.id, billingEventId: pr.billing_event_id },
          'Payment settlement: payment collected on a cancelled billing event; nothing activated, review for refund');
        return settled('completed');
      }

      // #1108 stage 2: a first payment on a Pending Payment row activates it,
      // with the replacement confirmed at Save & Pay taken as given (a paid-up
      // member must not be left planless). A row in any other status is
      // untouched, so a renewal paid through a checkout link changes nothing.
      // #4471 stage 6: a request raised on the Billing Event of a set carrying
      // several plans names none of them (`eventAssignmentSql()`), so each plan
      // that set carries is committed on its own.
      for (const userMembershipId of await assignmentsPaidBy(tx, pr)) {
        const committed = await commitAssignment(tx, {
          gymId: pr.gym_id, userMembershipId,
          fromStatuses: [PENDING_PAYMENT_STATUS], resolution: null,
          source: 'provider', actorUserId: null, actor: SYSTEM_ACTOR,
        });
        if (committed.kind !== 'committed' && committed.kind !== 'not_committable') {
          log.error(
            { ...ctx, userMembershipId, outcome: committed },
            'Payment settlement: a paid membership pending payment could not be activated',
          );
        }
      }

      if (pr.billing_event_id == null) {
        // A request raised with no event (none since #1325 PR 3b) still records
        // the money, against the ProductSet the assignment or the member holds.
        const setId = pr.user_membership_id != null
          ? await productSetIdForAssignment(tx, pr.gym_id, pr.user_membership_id)
          : null;
        const ownerSetId = setId ?? (pr.member_id != null ? await activeProductSetIdForMember(tx, pr.gym_id, pr.member_id) : null);
        if (ownerSetId == null) {
          // The request stays completed (the money is the provider's fact); the
          // missing ledger row is an error to reconcile, never a reason to fail.
          log.error({ ...ctx, paymentRequestId: pr.id }, 'Payment settlement: completed payment with no ProductSet to record it against');
        } else {
          const { insertId: billingEventId } = await tx.query(
            `INSERT INTO billing_events
               (gym_id, product_set_id, member_id, payer_member_id, payment_method, event_type, amount, charge_type_id, source, created_by)
             VALUES (?, ?, ?, ?, ?, 'payment_recorded', ?, ?, 'provider', ?)`,
            [pr.gym_id, ownerSetId, pr.member_id, recordedPayer(pr), await methodForNewEvent(tx, pr.gym_id, recordedPayer(pr)), pr.amount, pr.charge_type_id, SYSTEM_ACTOR],
          );
          await tx.query(
            `UPDATE payment_requests SET billing_event_id = ?, modified_at = UTC_TIMESTAMP(), modified_by = ? WHERE id = ?`,
            [billingEventId, SYSTEM_ACTOR, pr.id],
          );
          await recordBillingEventCreatedAudit(tx, pr.gym_id, Number(billingEventId), auditSource(via));
        }
      }

      // #1325 PR 2d: a first payment whose Billing Event belongs to a
      // ProductSet activates that version — the provider's confirmation, never
      // a status the browser sent. Idempotent: a repeat finds the set active.
      if (pr.billing_event_id != null) {
        // #3442: a scheduled obligation or a failed charge paid through a hosted
        // checkout (staff Pay now) leaves the schedule, so the nightly run finds
        // nothing left to collect. A checkout's initial event is untouched.
        await closeAsPaid(tx, pr.gym_id, pr.billing_event_id, SYSTEM_ACTOR);
        const { rows: owner } = await tx.query<{ product_set_id: number | null }>(
          'SELECT product_set_id FROM billing_events WHERE id = ? AND gym_id = ?',
          [pr.billing_event_id, pr.gym_id],
        );
        if (owner[0]?.product_set_id != null) {
          const activated = await activateWithEvents(tx, {
            gymId: pr.gym_id, productSetId: Number(owner[0].product_set_id),
            today: new Date().toISOString().slice(0, 10), actor: SYSTEM_ACTOR,
          });
          if (activated.kind !== 'ok') {
            log.error(
              { ...ctx, productSetId: owner[0].product_set_id, outcome: activated.kind },
              'Payment settlement: a paid ProductSet could not be activated',
            );
          }
        }
      }

      log.info({ ...ctx, paymentRequestId: pr.id }, 'Payment settlement: completed');
      return settled('completed');
    }

    if (payload.status === 'failed' || payload.status === 'expired') {
      await tx.query(
        `UPDATE payment_requests
            SET status = ?, provider_ref = ?, provider_status = COALESCE(?, provider_status),
                failure_code = ?, failure_message = ?, modified_at = UTC_TIMESTAMP(), modified_by = ?
          WHERE id = ?`,
        [payload.status, payload.providerRef, normaliseProviderStatus(payload.providerStatus ?? null),
          response.code, response.message, SYSTEM_ACTOR, pr.id],
      );
      // #1121 stage 2: a purchase nobody paid for is `cancelled`, which frees
      // the pending key so the member can try again.
      if (pr.source === PRODUCT_PURCHASE_SOURCE) {
        await cancelProductPurchase(tx, pr.gym_id, pr.id);
      }
      log.info({ ...ctx, status: payload.status }, 'Payment settlement: terminal non-success status');
      return settled(payload.status);
    }

    // 'pending' is intermediate (MONEI's AUTHORIZED/PENDING/PROCESSING). The
    // row stays eligible for the real outcome; flipping it now would strand it.
    log.info({ ...ctx, status: payload.status }, 'Payment settlement: intermediate status, no update');
    return { kind: 'intermediate' };
  }), { orderId: payload.orderId });
}

/**
 * #2087: settles from a payment the API **read back** from the provider (the
 * confirmation and the cleanup), never from a delivery. The read is judged by
 * the provider's raw status through `classifyProviderStatus()` rather than the
 * adapter's four-value map, which defaults an unrecognised status — and
 * `PENDING_PROCESSING` — to `failed`: asking MONEI a moment after the card was
 * submitted is exactly when an in-flight status is likely, and recording it as
 * a failure would turn a payment still settling into one that failed. Only a
 * definitive answer moves the row: `settled` completes it, `unsuccessful`
 * fails (or expires) it, and everything else — in flight, refunded, unknown —
 * writes nothing and is reported as `intermediate`.
 */
export async function settleFromProviderLookup(
  payload: WebhookPayload,
  opts: { via: Exclude<SettleVia, 'webhook'>; log: Log },
): Promise<SettleOutcome> {
  const outcome = await settleLookupAnswer(payload, opts);
  // #4123: the provider's answer was received and processed, so the
  // transaction's Last Updated advances even when nothing above changed it.
  await touchProcessedProviderResponse(payload.orderId);
  return outcome;
}

async function settleLookupAnswer(
  payload: WebhookPayload,
  opts: { via: Exclude<SettleVia, 'webhook'>; log: Log },
): Promise<SettleOutcome> {
  const cls = classifyProviderStatus(payload.providerStatus ?? null);
  if (cls === 'settled') return settlePaymentRequest({ ...payload, status: 'completed' }, opts);
  // An `AUTHORIZED` read-back may be a card verification's final answer: the
  // settling transaction decides it from the request's own source, and writes
  // nothing for a payment with an amount (it stays intermediate).
  if (normaliseProviderStatus(payload.providerStatus) === 'AUTHORIZED') {
    return settlePaymentRequest({ ...payload, status: 'pending' }, opts);
  }
  if (cls === 'unsuccessful') {
    const status = normaliseProviderStatus(payload.providerStatus) === 'EXPIRED' ? 'expired' : 'failed';
    return settlePaymentRequest({ ...payload, status }, opts);
  }
  opts.log.info({ via: opts.via, orderId: payload.orderId, providerStatus: payload.providerStatus }, 'Payment settlement: provider reports no final outcome, nothing written');
  return { kind: 'intermediate' };
}

/** At most this many abandoned requests are looked up per cleanup run. */
export const RECONCILE_BATCH_SIZE = 200;

export interface ReconcileResult {
  /** Requests the provider's answer settled (completed, failed or expired). */
  reconciled: number;
  /** Requests the provider still reports with no outcome: cleanup expires them as before. */
  writeOff: number[];
}

/**
 * #2087: before `POST /billing/cleanup` writes off an opened request that sat
 * `pending` past the abandonment window, it asks the provider what happened.
 * A request the provider reports as settled is settled from that answer
 * (`via: 'cleanup'`) instead of being expired — the member who paid while the
 * webhook was lost is not turned into a member who did not pay. A request the
 * provider still reports pending (or answers for another order) is returned in
 * `writeOff`, so cleanup expires it exactly as before. A request the provider
 * could not be asked about is in neither list and stays `pending` for the next
 * run, as does anything past the batch.
 */
/** #3808 stage 7: one opened request the reconcile step considers. */
export interface AbandonedRequestRow { id: number; gym_id: string; member_id: number | null; amount: string | number | null; provider_ref: string; provider_order: string }

/**
 * The opened requests past the abandonment window that the provider can be asked about — the
 * reconcile step's own selection, also read by the Sandbox (#3808 stage 7), optionally limited to
 * one gym (the gym scope narrows the selection, never the report).
 */
export async function selectAbandonedForReconcile(abandonedAfterHours: number, gymId: string | null = null): Promise<AbandonedRequestRow[]> {
  const { rows } = await db.query<AbandonedRequestRow>(
    `SELECT id, gym_id, member_id, amount, provider_ref, provider_order
       FROM payment_requests
      WHERE status = 'pending'
        AND page_token IS NULL
        AND provider_ref IS NOT NULL
        AND page_token_expires < DATE_SUB(UTC_TIMESTAMP(), INTERVAL ? HOUR)${gymId ? ' AND gym_id = ?' : ''}
      ORDER BY id
      LIMIT ${RECONCILE_BATCH_SIZE}`,
    gymId ? [abandonedAfterHours, gymId] : [abandonedAfterHours],
  );
  return rows;
}

/** #3808 stage 7: what the reconcile step did with one request, for a Debug report. */
export type AbandonedRequestOutcome =
  | { result: 'settled'; providerStatus: string | null }
  | { result: 'write_off'; providerStatus: string | null; reason: 'no_outcome' | 'order_mismatch' }
  | { result: 'kept'; providerStatus: string | null; error?: string };

export async function reconcileAbandonedRequests(
  abandonedAfterHours: number,
  log: Log,
  opts: { gymId?: string | null; onOutcome?: (row: AbandonedRequestRow, outcome: AbandonedRequestOutcome) => void | Promise<void> } = {},
): Promise<ReconcileResult> {
  const rows = await selectAbandonedForReconcile(abandonedAfterHours, opts.gymId ?? null);
  const note = async (row: AbandonedRequestRow, outcome: AbandonedRequestOutcome) => { if (opts.onOutcome) await opts.onOutcome(row, outcome); };

  const result: ReconcileResult = { reconciled: 0, writeOff: [] };
  if (rows.length === 0) return result;

  let provider;
  try {
    provider = getPaymentProvider();
  } catch (err) {
    log.error({ err: (err as Error).message }, 'Payment reconcile: no payment provider configured');
    for (const row of rows) await note(row, { result: 'kept', providerStatus: null, error: 'No payment provider configured' });
    return result;
  }

  for (const row of rows) {
    let payload: WebhookPayload;
    try {
      payload = await provider.getPaymentStatus(row.provider_ref);
    } catch (err) {
      log.warn({ paymentRequestId: row.id, err: (err as Error).message }, 'Payment reconcile: provider lookup failed, retried next run');
      await note(row, { result: 'kept', providerStatus: null, error: (err as Error).message });
      continue;
    }
    const providerStatus = payload.providerStatus ?? null;
    if (payload.orderId !== row.provider_order) {
      log.error({ paymentRequestId: row.id }, 'Payment reconcile: provider order id does not match the payment request');
      result.writeOff.push(row.id);
      await note(row, { result: 'write_off', providerStatus, reason: 'order_mismatch' });
      continue;
    }
    const outcome = await settleFromProviderLookup(payload, { via: 'cleanup', log });
    if (outcome.kind === 'settled') {
      result.reconciled += 1;
      await note(row, { result: 'settled', providerStatus });
    } else if (outcome.kind === 'intermediate') {
      result.writeOff.push(row.id);
      await note(row, { result: 'write_off', providerStatus, reason: 'no_outcome' });
    } else {
      await note(row, { result: 'kept', providerStatus });
    }
  }
  return result;
}
