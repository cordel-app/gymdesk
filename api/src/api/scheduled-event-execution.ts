import { providerResponseOf } from '../domain/providerResponse';
import { isRunningAssignmentStatus } from '../domain/assignmentStatus';
import { SYSTEM_ACTOR } from '../domain/auditActor';
import { assignmentOfAnchorSql, productSetCarriedAssignmentsSql } from '../domain/planAssignments';
import { recordPaymentAttempt } from './payment-attempt';
import { billingAuditState, recordPaymentOutcomeAudit, withBillingEventAudit } from './billing-event-audit';
import crypto from 'crypto';
import { db, Tx } from '../infra/db';
import { getPaymentProvider } from '../payments';
import { toMinorUnits } from '../payments/money';
import { classifyProviderStatus, normaliseProviderStatus } from '../domain/providerPaymentStatus';
import { recordProviderCallError } from './provider-call-error';
import { logUnreadablePaymentToken, tryReadCardCredentials } from './payment-token';
import type { TokenReading } from '../domain/paymentTokenEncryption';
import { issueReceiptNumber } from '../domain/receiptNumbers';
import { recordStatusChange } from './billing-events';
import { eventPayerSql } from './payer-resolution';
import { writeAssignmentLifecycle } from './assignment-lifecycle-writer';
import {
  BILLING_RUN_OBLIGATION_TYPES, BILLING_RUN_SELECTABLE_STATUSES, billingRunSelectionSql, persistedBillingEventStatusSql,
} from '../domain/billingEventPersistedStatus';
import { decideDueEvent, type BillingRunDecision, type DecisionAttempt, type DecisionPayer } from '../domain/billingRunDecision';
import { eventPaymentMethodPreference } from '../domain/billingEventPaymentMethod';
import { syncBillingEventStatuses, syncDueObligationStatuses } from './billing-event-persisted-status';

/**
 * #1325 PR 2c — executing a ProductSet's persisted Billing Events.
 *
 * The Billing Event is the authoritative source of the charge: its own amount,
 * its own due date, its own attempts. Nothing here reads
 * `user_memberships.next_billing_date`, and nothing re-prices — the amount was
 * persisted by `materialiseScheduledEvents()` from the engine, and a ProductSet
 * edit replaces it before it is due, never after.
 *
 * Since #1325 PR 3 it is the **whole** of `POST /billing/run`: the assignment
 * pass that priced the cycle `next_billing_date` named is gone, and every
 * committed assignment is a ProductSet version whose obligations are here.
 *
 * #3816 stage 2: the run selects by the persisted Billing Event status
 * (`billing_events.status`, `billingRunSelectionSql()`): a `scheduled`, `failed`
 * or `overdue` obligation (`charge_created` / `failed_billing`) due on or before
 * today — whatever the lifecycle of the Product Set that created it, so a due
 * obligation of a superseded set (a plan changed or cancelled after the date) is
 * still collected. Before selecting, the scope's stored statuses are re-derived
 * (`syncDueObligationStatuses()`), and each event's again under its row lock, so
 * a drifted row is never charged on a stale status. Every transition the run
 * makes writes the status it moves the event to (`pending` when an attempt
 * starts, `paid`, `failed`, `waived`, `overdue`); an in-flight or unknown
 * outcome leaves it `pending`, which the run never selects.
 *
 * Per event, in order, under the event's row lock:
 *   1. `chargeGuard()` over the raw status of *every* earlier attempt — a
 *      settled, in-flight, unknown or refunded one refuses the charge (logged
 *      for reconciliation, never retried);
 *   2. one attempt per UTC day, and at most `MAX_FAILED_DAYS` failed days
 *      (#785's cadence: the retry is the next run day, never the same loop) —
 *      reaching that count **pauses** the assignment the set projects
 *      (`recordStatusChange`, `active → paused`, `source = 'system'`), which is
 *      #785's escalation on the event's own attempts rather than on a stored
 *      counter; reactivating is explicit, as it always was;
 *   3. a zero amount is **waived**: a `payment_requests` row of method `waive`,
 *      no provider call;
 *   4. an event whose method (#4896: the one chosen for it, else its payer's
 *      Default Payment Method) is not Automated (#3566) gets no
 *      attempt, and the event is marked **Overdue** (`overdue_at`), with no
 *      payment row; an Automated payer with no stored card (#3597) gets no
 *      attempt either, and the event is marked **Failed** (`failed_billing`),
 *      with no payment row (it never counts towards a pause, #785);
 *
 * #3597: every status transition counts as updated and only an event left as it
 * was (refused by the guard, already Overdue, already Failed with no card, already
 * attempted today, past its failed days) counts as `skipped`, so
 * `processed = skipped + overdue + waived + succeeded + failed` always holds.
 *   5. otherwise the attempt row is written **before** the provider is called,
 *      so a crash or timeout leaves an attempt with no provider status — an
 *      unknown outcome the guard and the editing lock both treat as unresolved —
 *      and is closed with the raw provider status afterwards.
 */

export const MAX_FAILED_DAYS = 2;

export interface ExecutionSummary {
  processed: number;
  succeeded: number;
  failed: number;
  waived: number;
  skipped: number;
  /** Assignments paused after `MAX_FAILED_DAYS` failed days on one event (#785). */
  paused: number;
  receiptsIssued: number;
  /**
   * #3566: due events left Overdue because their payer's Default Payment Method is
   * not Automated — nothing attempted, no payment row, `billing_events.overdue_at` set.
   */
  overdue: number;
  /**
   * #3597: of `failed`, the due events marked Failed because their Automated payer
   * holds no stored card — nothing attempted, no payment row.
   */
  noToken: number;
  /**
   * #4688: of `failed`, the due events whose payer's stored card could not be decrypted —
   * nothing attempted and the event left as it was, so a later run charges it.
   */
  tokenUnreadable: number;
}

export interface DueEvent {
  id: number;
  gym_id: string;
  product_set_id: number;
  member_id: number | null;
  /** #2123: whose card is charged — the beneficiary's Family Owner, else the beneficiary. */
  payer_member_id: number | null;
  amount: string | number;
  /** #3727: the event's name, sent as the provider's payment description. */
  name: string | null;
  /** As stored, encrypted: `readEventCard()` gives the credentials to charge. */
  payment_token: string | null;
  sequence_id: string | null;
  provider: string | null;
  /** #3497: the payer's stored Default Payment Method (NULL = Automated), read when the attempt is decided. */
  payer_default_payment_method: string | null;
  /** #3808 stage 9: names the diagnostic report rows carry. */
  gym_name: string | null;
  member_name: string | null;
}

/**
 * #3808 stage 9: what the run did with one due Billing Event, handed to a Debug run's
 * report. `skip` carries the decision's reason; a provider answer carries its raw status
 * and message.
 */
export type ExecutedEventOutcome =
  | { kind: 'skip'; decision: Extract<BillingRunDecision, { kind: 'skip' }> }
  | { kind: 'overdue' | 'waived' | 'no_token' | 'token_unreadable' }
  | {
    kind: 'succeeded' | 'failed' | 'unknown';
    providerStatus: string | null;
    providerMessage: string | null;
    paused: boolean;
  };

/**
 * The due events' columns, over a `WHERE` the caller supplies (the run's persisted
 * selection, or a Sandbox's derived one) and an optional gym scope applied in the query.
 * An event whose payer is a soft-deleted member is never loaded (#4342).
 */
async function loadDueEvents(where: string, params: unknown[], gymId: string | null): Promise<DueEvent[]> {
  const { rows } = await db.query<DueEvent>(
    `SELECT be.id, be.gym_id, be.product_set_id, be.member_id, ${eventPayerSql('be')} AS payer_member_id, be.amount, be.name, pm.payment_token, pm.sequence_id, pm.provider,
            (SELECT pay.default_payment_method FROM members pay
              WHERE pay.id = ${eventPayerSql('be')} AND pay.gym_id = be.gym_id) AS payer_default_payment_method,
            (SELECT g.name FROM gyms g WHERE g.id = be.gym_id) AS gym_name,
            (SELECT m.name FROM members m WHERE m.id = be.member_id) AS member_name
       FROM billing_events be
       LEFT JOIN payment_methods pm ON pm.member_id = ${eventPayerSql('be')} AND pm.gym_id = be.gym_id
      WHERE ${where} ${gymId ? 'AND be.gym_id = ?' : ''}
        -- #4342: a deleted member (staff delete or their own account deletion)
        -- is never charged: an obligation whose payer is deleted is not selected.
        AND NOT EXISTS (SELECT 1 FROM members dm
                         WHERE dm.id = ${eventPayerSql('be')}
                           AND dm.deleted_at IS NOT NULL)
      ORDER BY be.billing_date ASC, be.id ASC`,
    gymId ? [...params, gymId] : params,
  );
  return rows;
}

/**
 * #4688: the payer's credentials, or why they cannot be read; null with no stored card. Read when
 * the event's turn comes, not with the selection: the gym's key may be rotated during the run (#4860).
 */
async function readEventCard(event: DueEvent): Promise<TokenReading | null> {
  if (!event.payment_token || !event.sequence_id) return null;
  return tryReadCardCredentials(db, { gymId: event.gym_id, memberId: Number(event.payer_member_id) });
}

/** #4896: `chosen` is the method chosen for this event, which comes before the payer's default. */
function decisionPayer(event: DueEvent, reading: TokenReading | null, chosen: string | null): DecisionPayer {
  return {
    has_card: reading != null, card_readable: reading?.ok ?? false,
    default_payment_method: eventPaymentMethodPreference(chosen, event.payer_default_payment_method),
  };
}

type Outcome = 'succeeded' | 'failed' | 'waived' | 'skipped' | 'unknown';

function toDecisionAttempt(a: any): DecisionAttempt {
  return {
    id: Number(a.id), method: a.method, providerStatus: a.provider_status, providerRef: a.provider_ref,
    status: a.status, attempt_day: String(a.attempt_day), today: Number(a.today) === 1,
  };
}

async function loadAttempts(tx: Tx, eventId: number) {
  const { rows } = await tx.query<any>(
    `SELECT id, method, provider_status, provider_ref, status, attempt,
            DATE(created_at) AS attempt_day, (DATE(created_at) = UTC_DATE()) AS today
       FROM payment_requests WHERE billing_event_id = ? ORDER BY attempt ASC, id ASC FOR UPDATE`,
    [eventId],
  );
  return rows;
}

/**
 * #785's escalation, on the event's own attempts: once this event has failed on
 * `MAX_FAILED_DAYS` distinct UTC days, the assignments the set carries are paused
 * — inside the transaction that closes the attempt, so the failure and the pause
 * land together. Decided from the rows under the lock, never from a stored
 * counter. Only an `active` assignment is ours to pause; the audit row is how
 * it is explicable afterwards, and reactivating stays explicit.
 *
 * #4471 stage 4: the event is the set's money, so every plan the set carries is
 * paused, not only its first one (`productSetCarriedAssignmentsSql()`). `true`
 * when at least one assignment was paused.
 */
async function pauseAfterFailedDays(tx: Tx, event: DueEvent): Promise<boolean> {
  const { rows: days } = await tx.query<{ n: number | string }>(
    `SELECT COUNT(DISTINCT DATE(created_at)) AS n FROM payment_requests
      WHERE billing_event_id = ? AND method = 'provider' AND status = 'failed'`,
    [event.id],
  );
  if (Number(days[0]?.n ?? 0) < MAX_FAILED_DAYS) return false;

  // #2125 M6b-47: each assignment is read off its anchor (`assignmentOfAnchorSql()`), never from
  // `user_memberships`; the pause is written on the anchor (`writeAssignmentLifecycle()`), guarded on
  // `active`, which serialises two pauses.
  const { rows } = await tx.query<{ id: number; member_id: number; status: string }>(
    `SELECT pa.anchor_plan_snapshot_id AS id, pa.member_id, pa.status
       FROM product_sets ps JOIN plan_snapshots pa ON pa.gym_id = ps.gym_id
        AND pa.anchor_plan_snapshot_id IN ${productSetCarriedAssignmentsSql('ps')}
        AND ${assignmentOfAnchorSql('pa.anchor_plan_snapshot_id', 'pa')}
      WHERE ps.id = ? AND ps.gym_id = ?
      ORDER BY pa.anchor_plan_snapshot_id`,
    [event.product_set_id, event.gym_id],
  );
  let paused = false;
  for (const um of rows) {
    if (um.id == null || !isRunningAssignmentStatus(um.status)) continue;
    // A pause the nightly run decided is the system's act (#1182).
    const rowCount = await writeAssignmentLifecycle(tx, event.gym_id, Number(um.id), {
      status: 'paused', from: 'active', actor: SYSTEM_ACTOR,
    });
    if (rowCount === 0) continue;
    await recordStatusChange(tx, {
      gymId: event.gym_id, userMembershipId: Number(um.id), memberId: Number(um.member_id),
      previousStatus: um.status, newStatus: 'paused', source: 'system', actorUserId: null,
    });
    paused = true;
  }
  return paused;
}

async function chargeTypeId(): Promise<number | null> {
  const { rows } = await db.query<{ id: number }>(
    "SELECT id FROM charge_types WHERE code = 'membership_fee' LIMIT 1");
  return rows[0]?.id ?? null;
}

export async function executeDueScheduledEvents(opts: {
  today: string;
  /** #3808 stage 9: a Debug run's gym scope, applied in the selection. */
  gymId?: string | null;
  /** #3808 stage 9: told what the run did with each due event (a Debug run's report). */
  onEvent?: (event: DueEvent, amount: number, outcome: ExecutedEventOutcome) => Promise<void>;
  log?: { info: (o: object, m: string) => void; warn: (o: object, m: string) => void; error: (o: object, m: string) => void };
}): Promise<ExecutionSummary> {
  const summary: ExecutionSummary = {
    processed: 0, succeeded: 0, failed: 0, waived: 0, skipped: 0, paused: 0, receiptsIssued: 0, overdue: 0, noToken: 0, tokenUnreadable: 0,
  };
  const log = opts.log;
  const feeTypeId = await chargeTypeId();

  // #3816 stage 2: first attempts (`scheduled`), retries (`failed`) and Overdue
  // obligations, by persisted status, whatever their Product Set's status. A
  // `pending`, `paid`, `waived` or `cancelled` event is never selected; a pending
  // attempt is also refused by the charge guard below.
  await syncDueObligationStatuses(db, opts.today);
  const due = await loadDueEvents(billingRunSelectionSql('be'), [opts.today], opts.gymId ?? null);

  for (const event of due) {
    summary.processed += 1;
    let outcome: Outcome;
    let attemptId = 0;
    let orderId = '';
    let amount = Number(event.amount);
    const reading = await readEventCard(event);

    // Phase 1 — decide (`decideDueEvent()`, the one rule a Sandbox asks too), and
    // write the attempt row before any provider call.
    let skipDecision: Extract<BillingRunDecision, { kind: 'skip' }> | null = null;
    const decided = await db.transaction(async (tx): Promise<'go' | 'waived' | 'skip' | 'overdue' | 'no_token' | 'token_unreadable'> => {
      await tx.query('SELECT id FROM billing_events WHERE id = ? FOR UPDATE', [event.id]);
      // #3816 stage 2: decided on the status as it stands under the lock.
      await syncBillingEventStatuses(tx, [event.id]);
      const { rows: locked } = await tx.query<{ status: string | null; event_type: string; amount: string; overdue_at: Date | null; payment_method: string | null }>(
        'SELECT status, event_type, amount, overdue_at, payment_method FROM billing_events WHERE id = ?', [event.id]);
      const ev = locked[0];
      if (ev) amount = Number(ev.amount);
      const attempts = ev ? await loadAttempts(tx, event.id) : [];
      const decision = decideDueEvent(
        ev ? { status: ev.status, event_type: ev.event_type, amount, overdue_at: ev.overdue_at } : null,
        attempts.map(toDecisionAttempt),
        decisionPayer(event, reading, ev?.payment_method ?? null),
        MAX_FAILED_DAYS,
      );
      if (decision.kind === 'skip') {
        skipDecision = decision;
        if (decision.reason === 'charge_guard') {
          log?.warn({ eventId: event.id, reason: decision.detail, attemptIds: decision.attemptIds },
            'scheduled events: charge refused by the guard — needs reconciliation');
        }
        return 'skip';
      }
      // #4688: an error of this charge, not a decline and not a missing card: no attempt is
      // written and the event keeps its status, so it is charged once the key is right again.
      if (decision.kind === 'token_unreadable') return 'token_unreadable';
      // #3566: a payer whose Default Payment Method is not Automated (#3497) is
      // collected by staff or a payment link: the due event is marked Overdue and
      // nothing is attempted — no payment row, so both payment status fields stay
      // NULL. Decided after the guard, so an event with a pending or unknown attempt
      // is left alone, and before the per-day cadence, since marking is not an attempt.
      if (decision.kind === 'overdue') {
        await withBillingEventAudit(tx, event.gym_id, [event.id], 'overdue_marked', () => tx.query(
          `UPDATE billing_events SET status = 'overdue', modified_at = UTC_TIMESTAMP(), modified_by = ?, overdue_at = UTC_TIMESTAMP()
            WHERE id = ? AND overdue_at IS NULL`,
          [SYSTEM_ACTOR, event.id]), 'billing_run');
        return 'overdue';
      }

      const nextAttempt = attempts.reduce((m: number, a: any) => Math.max(m, Number(a.attempt)), 0) + 1;
      orderId = `EVT-${String(event.gym_id).slice(0, 8)}-${event.id}-${crypto.randomUUID().slice(0, 8)}`;

      if (decision.kind === 'waive') {
        // #3816 stage 5: the audit's previous state is read before the attempt,
        // which moves the persisted status as soon as it exists.
        await withBillingEventAudit(tx, event.gym_id, [event.id], 'waived', async () => {
        const { insertId } = await tx.query(
          `INSERT INTO payment_requests
             (gym_id, member_id, payer_member_id, amount, currency, charge_type_id, billing_event_id, status, provider,
              provider_order, source, attempt, method, created_by, created_at, completed_at)
           VALUES (?, ?, ?, 0, 'EUR', ?, ?, 'completed', 'monei', ?, 'billing_run', ?, 'waive', ?,
                   UTC_TIMESTAMP(), UTC_TIMESTAMP())`,
          [event.gym_id, event.member_id, event.payer_member_id, feeTypeId, event.id, orderId, nextAttempt, SYSTEM_ACTOR],
        );
        attemptId = insertId;
        await recordPaymentAttempt(tx, insertId, 'billing_run');
        await tx.query(
          `UPDATE billing_events SET status = 'waived', event_type = 'waived_billing', payer_member_id = ?, overdue_at = NULL,
                modified_at = UTC_TIMESTAMP(), modified_by = ? WHERE id = ?`, [event.payer_member_id, SYSTEM_ACTOR, event.id]);
        }, 'billing_run');
        return 'waived';
      }

      // #3497: only a payer whose Default Payment Method is Automated reaches here
      // (#3566 marked any other one Overdue above).
      if (decision.kind === 'no_token') {
        // #3597: an Automated payer with no stored card cannot be charged. The due
        // event becomes Failed (`failed_billing`) with no payment row, so both payment
        // status fields stay NULL and no pause is counted (#785: only a provider
        // rejection counts). One already Failed is unchanged — skipped.
        await withBillingEventAudit(tx, event.gym_id, [event.id], 'no_payment_token', () => tx.query(
          `UPDATE billing_events SET status = IF(overdue_at IS NULL, 'failed', 'overdue'),
                  event_type = 'failed_billing', payer_member_id = ?, modified_at = UTC_TIMESTAMP(), modified_by = ? WHERE id = ?`,
          [event.payer_member_id, SYSTEM_ACTOR, event.id]), 'billing_run');
        return 'no_token';
      }

      // #3816 stage 5: one audited change from the state before the attempt existed.
      await withBillingEventAudit(tx, event.gym_id, [event.id], 'attempt_started', async () => {
      const { insertId } = await tx.query(
        `INSERT INTO payment_requests
           (gym_id, member_id, payer_member_id, amount, currency, charge_type_id, billing_event_id, status, provider,
            provider_order, source, attempt, method, created_by, created_at)
         VALUES (?, ?, ?, ?, 'EUR', ?, ?, 'pending', ?, ?, 'billing_run', ?, 'provider', ?, UTC_TIMESTAMP())`,
        [event.gym_id, event.member_id, event.payer_member_id, amount, feeTypeId, event.id, event.provider ?? 'monei', orderId, nextAttempt, SYSTEM_ACTOR],
      );
      attemptId = insertId;
      await recordPaymentAttempt(tx, insertId, 'billing_run');
      // The event leaves `scheduled` for `pending` the moment an attempt exists.
      // The type and the final status are settled below.
      await tx.query(
        "UPDATE billing_events SET status = 'pending', payer_member_id = ?, overdue_at = NULL, modified_at = UTC_TIMESTAMP(), modified_by = ? WHERE id = ?",
        [event.payer_member_id, SYSTEM_ACTOR, event.id]);
      // Re-derived here as well as by the wrapper, so the persisted-status gate sees it.
      await syncBillingEventStatuses(tx, [event.id]);
      }, 'billing_run');
      return 'go';
    });

    if (decided === 'skip') {
      summary.skipped += 1;
      if (skipDecision) await opts.onEvent?.(event, amount, { kind: 'skip', decision: skipDecision });
      continue;
    }
    if (decided === 'overdue') { summary.overdue += 1; await opts.onEvent?.(event, amount, { kind: 'overdue' }); continue; }
    if (decided === 'waived') { summary.waived += 1; await opts.onEvent?.(event, amount, { kind: 'waived' }); continue; }
    if (decided === 'no_token') {
      summary.failed += 1; summary.noToken += 1;
      await opts.onEvent?.(event, amount, { kind: 'no_token' });
      continue;
    }

    if (decided === 'token_unreadable' || !reading?.ok) {
      summary.failed += 1; summary.tokenUnreadable += 1;
      logUnreadablePaymentToken({ gymId: event.gym_id, memberId: Number(event.payer_member_id) },
        reading && !reading.ok ? reading.reason : 'decrypt_failed', `scheduled events: event ${event.id}`, log);
      await opts.onEvent?.(event, amount, { kind: 'token_unreadable' });
      continue;
    }
    const { paymentToken, sequenceId } = reading;

    let providerStatus: string | null = null;
    let providerMessage: string | null = null;
    let paused = false;

    // Phase 2 — the provider, outside any transaction.
    try {
      const result = await getPaymentProvider().executeRecurring({
        orderId,
        amount: toMinorUnits(amount),
        currency: 'EUR',
        paymentToken,
        sequenceId,
        // #3727: the charge carries its Billing Event's name as MONEI's description.
        ...(event.name ? { description: event.name } : {}),
      });
      // #3289: only the provider's own status is stored; the outcome of an answer
      // that carries none is still decided by its success flag, as before.
      const rawStatus = normaliseProviderStatus(result.providerStatus ?? null);
      const cls = classifyProviderStatus(rawStatus ?? (result.success ? 'SUCCEEDED' : 'FAILED'));
      const settled = result.success === true && cls === 'settled';
      // An in-flight status is neither success nor failure: leave the attempt
      // `pending` for the webhook to settle, and the event unresolved.
      const internal = settled ? 'completed' : cls === 'in_flight' ? 'pending' : 'failed';
      providerStatus = rawStatus;
      providerMessage = [result.errorCode, result.errorMessage].filter(Boolean).join(': ') || null;

      const response = providerResponseOf(result);
      await db.transaction(async (tx) => {
        const before = await billingAuditState(tx, attemptId);
        await tx.query(
          `UPDATE payment_requests
              SET status = ?, provider_ref = ?, provider_status = ?, failure_code = ?, failure_message = ?,
                  completed_at = ${internal === 'completed' ? 'UTC_TIMESTAMP()' : 'NULL'},
                  modified_at = UTC_TIMESTAMP(), modified_by = ?
            WHERE id = ?`,
          [internal, result.providerRef ?? null, rawStatus, response.code, response.message, SYSTEM_ACTOR, attemptId],
        );
        if (internal === 'completed') {
          await tx.query(`UPDATE billing_events SET status = 'paid', event_type = 'recurring_payment',
              modified_at = UTC_TIMESTAMP(), modified_by = ? WHERE id = ?`, [SYSTEM_ACTOR, event.id]);
        } else if (internal === 'failed') {
          await tx.query(`UPDATE billing_events SET status = 'failed', event_type = 'failed_billing',
              modified_at = UTC_TIMESTAMP(), modified_by = ? WHERE id = ?`, [SYSTEM_ACTOR, event.id]);
          if (await pauseAfterFailedDays(tx, event)) { summary.paused += 1; paused = true; }
        }
        // #3571: the provider's answer, audited with the write it caused.
        await recordPaymentOutcomeAudit(tx, attemptId, before, 'billing_run');
      });
      outcome = internal === 'completed' ? 'succeeded' : internal === 'failed' ? 'failed' : 'unknown';
    } catch (err) {
      // The provider threw or never answered: the attempt stays `pending` with no
      // provider status — an unknown outcome, never a definite failure.
      // #4140: the diagnosis, and the provider's own error status when it answered with one, are
      // recorded on the attempt as every other token charge does (#4126).
      const failure = await recordProviderCallError({
        gymId: event.gym_id, paymentRequestId: attemptId, billingEventId: event.id, orderId, err,
        secrets: [paymentToken, sequenceId], actor: SYSTEM_ACTOR, context: 'scheduled events',
        ...(log ? { log } : {}),
      });
      outcome = 'unknown';
      providerStatus = failure.providerStatus;
      providerMessage = failure.message;
    }

    if (outcome === 'succeeded') {
      summary.succeeded += 1;
      try {
        const issued = await db.transaction((tx) => issueReceiptNumber(tx, event.gym_id, event.id, SYSTEM_ACTOR));
        summary.receiptsIssued += issued.allocated ? 1 : 0;
      } catch (receiptErr) {
        log?.error({ eventId: event.id, err: (receiptErr as Error).message },
          'scheduled events: receipt number allocation failed (charge stands, issue on demand)');
      }
    } else if (outcome === 'failed' || outcome === 'unknown') {
      summary.failed += 1;
    }
    if (outcome === 'succeeded' || outcome === 'failed' || outcome === 'unknown') {
      await opts.onEvent?.(event, amount, { kind: outcome, providerStatus, providerMessage, paused });
    }
  }
  return summary;
}

/** #3808 stage 9: one due event as a Sandbox decides it. */
export interface SimulatedDueEvent {
  event: DueEvent;
  amount: number;
  decision: BillingRunDecision;
}

/**
 * #3808 stage 9: the billing run's Sandbox. The same selection, read through the
 * status rule rather than the stored column (re-deriving the stored status is a write),
 * and the same per-event decision (`decideDueEvent()`) over the same rows, read without a
 * lock. Nothing is written, no provider is called and no receipt is numbered.
 */
export async function simulateDueScheduledEvents(opts: {
  today: string; gymId?: string | null;
}): Promise<SimulatedDueEvent[]> {
  const q = (xs: readonly string[]) => xs.map((x) => `'${x}'`).join(', ');
  const derived = persistedBillingEventStatusSql('be');
  const due = await loadDueEvents(
    `(${derived}) IN (${q(BILLING_RUN_SELECTABLE_STATUSES)})
      AND be.event_type IN (${q(BILLING_RUN_OBLIGATION_TYPES)})
      AND be.billing_date <= ?`,
    [opts.today], opts.gymId ?? null);
  const out: SimulatedDueEvent[] = [];
  for (const event of due) {
    const { rows: evRows } = await db.query<{ status: string | null; event_type: string; amount: string; overdue_at: Date | null; payment_method: string | null }>(
      `SELECT ${derived} AS status, be.event_type, be.amount, be.overdue_at, be.payment_method FROM billing_events be WHERE be.id = ?`, [event.id]);
    const ev = evRows[0];
    const { rows: attempts } = await db.query<any>(
      `SELECT id, method, provider_status, provider_ref, status, attempt,
              DATE(created_at) AS attempt_day, (DATE(created_at) = UTC_DATE()) AS today
         FROM payment_requests WHERE billing_event_id = ? ORDER BY attempt ASC, id ASC`,
      [event.id],
    );
    const amount = Number(ev?.amount ?? event.amount);
    const decision = decideDueEvent(
      ev ? { status: ev.status, event_type: ev.event_type, amount, overdue_at: ev.overdue_at } : null,
      attempts.map(toDecisionAttempt),
      decisionPayer(event, await readEventCard(event), ev?.payment_method ?? null),
      MAX_FAILED_DAYS,
    );
    out.push({ event, amount, decision });
  }
  return out;
}
