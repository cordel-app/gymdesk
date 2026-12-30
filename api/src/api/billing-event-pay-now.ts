/**
 * #3442 — **Pay now** on a Billing Event: the I/O half over the pure
 * `domain/billingEventPayNow.ts`.
 *
 * Staff collect an existing Failed, Pending payment or Scheduled event now, with
 * a method chosen in the modal:
 *
 *   members_app   (#4168) a hand-off to the member's Members App: one pending
 *                 attempt on **this** event, no provider call, no link shown
 *                 to staff; the member's own Pay turns it into the hosted
 *                 checkout (`payNowHandOff()`, `payNowMembersApp()`); the
 *                 provider's webhook settles it, never this call.
 *   monei         (#4167) Automated: an immediate charge of the payer's stored
 *                 MONEI token and sequence id on this event. The attempt row is
 *                 written (and the event locked) before the provider is called,
 *                 so a second submission meets an unresolved attempt and is
 *                 refused; an in-flight answer stays pending for the webhook.
 *   cash / card   a staff-confirmed settlement on this event, no provider call:
 *                 a scheduled obligation leaves the schedule as paid, and the
 *                 initial event of a Pending Payment Product Set activates it in
 *                 the same transaction (what the webhook does on a paid checkout).
 *
 * Every decision is taken under the event's row lock, with `chargeGuard()` over
 * every earlier attempt, so a paid event is never charged again and concurrent
 * submissions settle once. No Billing Event is ever created here.
 */
import { providerResponseOf } from '../domain/providerResponse';
import { failureFields } from '../infra/cartConfirmation';
import crypto from 'crypto';
import { Tx, db } from '../infra/db';
import { getPaymentProvider } from '../payments';
import { toMinorUnits } from '../payments/money';
import { chargeGuard } from '../domain/chargeGuard';
import { AttemptMethod, ManualPaymentMethod } from '../domain/paymentAttemptMethod';
import { eventAssignmentSql } from '../domain/billingEventOwnership';
import { ANCHOR_PLAN_SNAPSHOT_VALUE_SQL } from '../domain/planAssignments';
import { persistedStatusOf } from '../domain/billingEventPersistedStatus';
import { BillingEventStatus } from '../domain/billingEventStatus';
import { purchaseCartExpiredSql } from '../domain/cartExpiry';
import {
  PayNowBlock, PendingAttempt, closableBeforeCollecting, handedOffAttempts, isHandedOffAttempt, payNowBlock, payNowOffered,
  reusableCheckout, unopenedPendingAttempts,
} from '../domain/billingEventPayNow';
import { recordPaymentAttempt } from './payment-attempt';
import { resolveEventPayerFor } from './payer-resolution';
import { payerCheckoutUrl } from './checkout-url';
import { paymentDescriptionForEvent } from './purchases';
import { activateWithEvents } from './product-set-configuration';
import { syncBillingEventStatuses, syncBillingEventStatusesForRequests } from './billing-event-persisted-status';
import { billingAuditState, recordPaymentOutcomeAudit } from './billing-event-audit';
import { recordProviderCallError } from './provider-call-error';
import { PaymentTokenUnreadable, readPaymentToken } from './payment-token';
import { classifyProviderStatus, normaliseProviderStatus } from '../domain/providerPaymentStatus';
import { payNowDefaultMethodCode } from '../domain/billingEventPayNow';
import type { ExecuteRecurringResult } from '../payments/types';
import { checkoutStartsRecurringSequence } from './checkout-tokenisation';

export interface PayNowFailure { status: number; error: string; message?: string }

interface PayNowContext {
  id: number;
  gym_id: string;
  member_id: number;
  /** #4645 stage 2: the payer recorded on the event (NULL = resolved now). */
  payer_member_id: number | null;
  user_membership_id: number | null;
  product_set_id: number | null;
  set_status: string | null;
  event_type: string;
  amount: string | null;
  charge_type_id: number | null;
  persisted_status: string | null;
  /** #3566: `billing_events.overdue_at` is set. */
  overdue: number;
  cancelled: number;
  expired: number;
  latest_tx_status: string | null;
  completed_attempts: number;
  cart_status: string | null;
  cart_clock_expired: number;
  member_email: string | null;
}

async function loadContext(exec: Pick<Tx, 'query'>, gymId: string, billingEventId: number): Promise<PayNowContext | null> {
  const { rows } = await exec.query<PayNowContext>(
    `SELECT be.id, be.gym_id, be.member_id, be.payer_member_id, ${eventAssignmentSql()} AS user_membership_id,
            be.product_set_id, ps.status AS set_status, be.event_type, be.amount, be.charge_type_id,
            be.status AS persisted_status, (be.overdue_at IS NOT NULL) AS overdue, (be.cancelled_at IS NOT NULL) AS cancelled, (be.expired_at IS NOT NULL) AS expired,
            (SELECT pr.status FROM payment_requests pr WHERE pr.billing_event_id = be.id
              ORDER BY pr.created_at DESC, pr.id DESC LIMIT 1) AS latest_tx_status,
            (SELECT COUNT(*) FROM payment_requests pr
              WHERE pr.billing_event_id = be.id AND pr.status = 'completed'
                AND COALESCE(pr.transaction_type, 'payment') <> 'refund') AS completed_attempts,
            pu.status AS cart_status,
            (pu.id IS NOT NULL AND ${purchaseCartExpiredSql('pu')}) AS cart_clock_expired,
            m.email AS member_email
       FROM billing_events be
       LEFT JOIN product_sets ps ON ps.id = be.product_set_id AND ps.gym_id = be.gym_id
       LEFT JOIN purchases pu ON pu.id = be.purchase_id AND pu.gym_id = be.gym_id
       LEFT JOIN members m ON m.id = be.member_id
      WHERE be.id = ? AND be.gym_id = ?`,
    [billingEventId, gymId],
  );
  return rows[0] ?? null;
}

/** #3816 stage 5: the event's persisted status (`billing_events.status`). */
function statusOf(ev: PayNowContext): BillingEventStatus | null {
  return persistedStatusOf(ev.persisted_status);
}

/** The eligibility a read reports, from a row the reader already holds. */
export function payNowFlags(row: {
  status: BillingEventStatus | null; eventType: string; cancelled: boolean; hasCompletedAttempt: boolean;
  linked: boolean; amount: number; cartStatus: string | null; eventExpired: boolean; cartClockExpired: boolean;
}): { can_pay_now: boolean; pay_now_block: PayNowBlock | null } {
  const offered = payNowOffered(row);
  return {
    can_pay_now: offered,
    pay_now_block: offered ? payNowBlock({
      status: row.status, cartStatus: row.cartStatus, eventExpired: row.eventExpired, cartClockExpired: row.cartClockExpired,
    }) : null,
  };
}

const BLOCK_MESSAGES: Record<PayNowBlock, string> = {
  cart_cancelled: 'The cart this payment belongs to was cancelled; it cannot be paid.',
  cart_expired: 'The cart this payment belongs to has expired; it cannot be paid.',
};

/** The shared refusal: not found, not eligible, or blocked by its cart. */
function refusal(ev: PayNowContext | null): PayNowFailure | null {
  if (!ev) return { status: 404, error: 'Billing event not found' };
  const status = statusOf(ev);
  if (Number(ev.completed_attempts) > 0) {
    return { status: 409, error: 'already_paid', message: 'This billing event has already been paid.' };
  }
  const flags = payNowFlags({
    status, eventType: ev.event_type, cancelled: Number(ev.cancelled) === 1, hasCompletedAttempt: false,
    linked: ev.product_set_id != null, amount: ev.amount != null ? parseFloat(ev.amount) : 0,
    cartStatus: ev.cart_status, eventExpired: Number(ev.expired) === 1, cartClockExpired: Number(ev.cart_clock_expired) === 1,
  });
  if (!flags.can_pay_now) {
    return { status: Number(ev.cancelled) === 1 ? 409 : 400, error: 'pay_now_not_available', message: `Pay now is not available for this billing event (${status ?? 'no status'}).` };
  }
  if (flags.pay_now_block) return { status: 409, error: flags.pay_now_block, message: BLOCK_MESSAGES[flags.pay_now_block] };
  return null;
}

async function loadAttempts(exec: Pick<Tx, 'query'>, billingEventId: number) {
  const { rows } = await exec.query<any>(
    `SELECT id, method, provider_status, provider_ref, provider_order, source, status, attempt, page_token, page_token_expires
       FROM payment_requests WHERE billing_event_id = ? FOR UPDATE`, [billingEventId]);
  return rows;
}

const pendingView = (rows: any[]): PendingAttempt[] => rows.map((a) => ({
  id: Number(a.id), status: String(a.status), pageToken: a.page_token ?? null,
  pageTokenExpiresAt: a.page_token_expires ? new Date(a.page_token_expires) : null,
  providerOrder: a.provider_order ?? null, providerRef: a.provider_ref ?? null,
  method: a.method ?? null, source: a.source ?? null,
}));

const guardView = (rows: any[], excluded: readonly number[]) => rows
  .filter((a) => !excluded.includes(Number(a.id)))
  .map((a) => ({
    id: Number(a.id), method: (a.method ?? 'provider') as AttemptMethod,
    providerStatus: a.provider_status ?? null, providerRef: a.provider_ref ?? null, status: String(a.status),
  }));

/**
 * Closes never-opened pending links, and (#4168) Members App hand-offs never
 * sent to the provider, as `expired` (#789: nothing can have been collected on them).
 */
async function expireAttempts(tx: Tx, ids: readonly number[], actor: string | null): Promise<void> {
  if (ids.length === 0) return;
  await tx.query(
    `UPDATE payment_requests SET status = 'expired', page_token = NULL, modified_at = UTC_TIMESTAMP(), modified_by = ?
      WHERE id IN (${ids.map(() => '?').join(',')}) AND status = 'pending'
        AND (page_token IS NOT NULL OR (provider_order IS NULL AND provider_ref IS NULL))`,
    [actor, ...ids],
  );
  await syncBillingEventStatusesForRequests(tx, ids);
}

async function chargeTypeIdFor(ev: PayNowContext): Promise<number | null> {
  if (ev.charge_type_id) return ev.charge_type_id;
  const { rows } = await db.query<{ id: number }>("SELECT id FROM charge_types WHERE code = 'membership_fee' LIMIT 1");
  return rows[0]?.id ?? null;
}

/** #4167: the payer's stored MONEI credentials (both halves), never returned to a client. The token is as stored (#4688). */
interface StoredCredentials { payment_token: string; sequence_id: string; provider: string | null }

async function loadPayerCredentials(exec: Pick<Tx, 'query'>, gymId: string, payerMemberId: number): Promise<StoredCredentials | null> {
  const { rows } = await exec.query<StoredCredentials>(
    `SELECT payment_token, sequence_id, provider FROM payment_methods
      WHERE gym_id = ? AND member_id = ? AND payment_token IS NOT NULL AND payment_token <> ''
        AND sequence_id IS NOT NULL AND sequence_id <> ''
      ORDER BY COALESCE(updated_at, created_at) DESC, id DESC LIMIT 1`, [gymId, payerMemberId]);
  return rows[0] ?? null;
}

export interface PayNowStateResult {
  ok: true;
  amount: string;
  status: BillingEventStatus | null;
  /** #4167: the payer holds both a MONEI token and a sequence id (Automated is available). */
  has_monei_token: boolean;
  /** #4167: the catalogue code of the payer's effective Default Payment Method. */
  default_method: string;
}

/** Read for the modal: the block (re-checked), the payer's default and whether Automated can run; the methods are the router's. */
export async function payNowState(gymId: string, billingEventId: number): Promise<PayNowFailure | PayNowStateResult> {
  const ev = await loadContext(db, gymId, billingEventId);
  const failure = refusal(ev);
  if (failure) return failure;
  const payer = await resolveEventPayerFor(db, gymId, ev!);
  const { rows } = await db.query<{ default_payment_method: string | null }>(
    'SELECT default_payment_method FROM members WHERE id = ? AND gym_id = ?', [payer.payerMemberId, gymId]);
  const credentials = await loadPayerCredentials(db, gymId, payer.payerMemberId);
  return {
    ok: true, amount: ev!.amount!, status: statusOf(ev!),
    has_monei_token: credentials != null,
    default_method: payNowDefaultMethodCode(rows[0]?.default_payment_method ?? null),
  };
}

export interface PayNowAutomatedResult {
  billing_event_id: number;
  payment_request_id: number;
  previous_status: BillingEventStatus | null;
  /** `paid`, `failed`, or `pending` (in flight, or an unknown outcome the webhook will settle). */
  outcome: 'paid' | 'failed' | 'pending';
  amount: string;
}

/**
 * #4167 — Automated: an immediate MONEI charge of the payer's stored token and
 * sequence id, as an attempt on **this** event.
 *
 * Phase 1 (event row lock): eligibility, the duplicate-charge guard, the
 * credentials, never-opened hosted links expired (they could otherwise collect
 * the same event again), and the `pending` attempt written. Phase 2: the
 * provider, outside any transaction. Phase 3: the answer recorded — a settled
 * charge closes the event as paid (or activates its Pending Payment set), a
 * rejection fails the attempt, an in-flight or unknown answer leaves it pending
 * for the webhook. A second submission meets the pending attempt in phase 1 and
 * is refused by `chargeGuard()`, so the payer is never charged twice.
 */
export async function payNowAutomated(
  gymId: string, billingEventId: number, actor: string | null,
  log?: { error: (obj: object, msg: string) => void },
): Promise<{ failure: PayNowFailure } | { result: PayNowAutomatedResult }> {
  const staged = await db.transaction(async (tx) => {
    await tx.query('SELECT id FROM billing_events WHERE id = ? AND gym_id = ? FOR UPDATE', [billingEventId, gymId]);
    const ev = await loadContext(tx, gymId, billingEventId);
    const failure = refusal(ev);
    if (failure) return { failure };
    const event = ev!;
    const payer = await resolveEventPayerFor(tx, gymId, event);
    const credentials = await loadPayerCredentials(tx, gymId, payer.payerMemberId);
    if (!credentials) {
      return { failure: { status: 409, error: 'monei_token_missing', message: 'The payer has no stored MONEI payment token and sequence id; choose another payment method.' } };
    }
    // #4688: before anything is written, so an unreadable token leaves the event as it was.
    let paymentToken: string;
    try {
      paymentToken = readPaymentToken({ gymId, memberId: payer.payerMemberId }, credentials.payment_token, 'pay now (automated)', log);
    } catch (err) {
      if (err instanceof PaymentTokenUnreadable) return { failure: { status: err.status, error: err.code, message: err.message } };
      throw err;
    }
    const attempts = await loadAttempts(tx, event.id);
    const unopened = closableBeforeCollecting(pendingView(attempts), new Date());
    const guard = chargeGuard(guardView(attempts, unopened));
    if (!guard.allowed) {
      return { failure: { status: 409, error: 'payment_unresolved', message: `This billing event cannot be charged now (${guard.reason}); reconcile the earlier attempt first.` } };
    }
    await expireAttempts(tx, unopened, actor);

    const amount = parseFloat(event.amount!);
    const orderId = `PAYNOW-${gymId.slice(0, 8)}-${event.id}-${crypto.randomUUID().slice(0, 8)}`;
    const attempt = attempts.reduce((n: number, a: any) => Math.max(n, Number(a.attempt ?? 0)), 0) + 1;
    const { insertId } = await tx.query(
      `INSERT INTO payment_requests
         (gym_id, anchor_plan_snapshot_id, member_id, payer_member_id, amount, currency, charge_type_id, billing_event_id,
          status, provider, provider_order, source, attempt, method, created_by, created_at)
       VALUES (?, ${ANCHOR_PLAN_SNAPSHOT_VALUE_SQL}, ?, ?, ?, 'EUR', ?, ?, 'pending', ?, ?, 'admin', ?, 'provider', ?, UTC_TIMESTAMP())`,
      [gymId, event.user_membership_id, gymId, event.member_id, payer.payerMemberId, amount.toFixed(2),
        await chargeTypeIdFor(event), event.id, credentials.provider ?? 'monei', orderId, attempt, actor],
    );
    await recordPaymentAttempt(tx, insertId, null, { methodCode: 'monei' });
    return {
      staged: {
        event, paymentToken, sequenceId: credentials.sequence_id, orderId, amount, attemptId: Number(insertId), previousStatus: statusOf(event),
      },
    };
  });
  if ('failure' in staged && staged.failure) return { failure: staged.failure };
  const { event, paymentToken, sequenceId, orderId, amount, attemptId, previousStatus } = (staged as any).staged as {
    event: PayNowContext; paymentToken: string; sequenceId: string; orderId: string; amount: number; attemptId: number;
    previousStatus: BillingEventStatus | null;
  };
  const base = { billing_event_id: event.id, payment_request_id: attemptId, previous_status: previousStatus, amount: amount.toFixed(2) };

  let answer: ExecuteRecurringResult | null = null;
  try {
    answer = await getPaymentProvider().executeRecurring({
      orderId, amount: toMinorUnits(amount), currency: 'EUR',
      paymentToken, sequenceId,
      description: await paymentDescriptionForEvent(db, gymId, event.id, 'Membership fee'),
    });
  } catch (err) {
    // The provider threw or never answered: the charge may have been taken, so
    // the attempt stays pending with no provider status (an unknown outcome).
    await recordProviderCallError({
      gymId, paymentRequestId: attemptId, billingEventId: event.id, orderId, err,
      secrets: [paymentToken, sequenceId], actor, context: 'pay now (automated)',
      ...(log ? { log } : {}),
    });
    return { result: { ...base, outcome: 'pending' } };
  }

  // #3289: only the provider's own status is stored; an answer with none is
  // decided by its success flag.
  const raw = normaliseProviderStatus(answer.providerStatus ?? null);
  const cls = classifyProviderStatus(raw ?? (answer.success ? 'SUCCEEDED' : 'FAILED'));
  const internal: 'completed' | 'pending' | 'failed' =
    answer.success === true && cls === 'settled' ? 'completed' : cls === 'in_flight' ? 'pending' : 'failed';
  const result = answer;
  const response = providerResponseOf(answer);
  try {
    await db.transaction(async (tx) => {
      await tx.query('SELECT id FROM billing_events WHERE id = ? AND gym_id = ? FOR UPDATE', [event.id, gymId]);
      const before = await billingAuditState(tx, attemptId);
      const { rowCount: affectedRows } = await tx.query(
        `UPDATE payment_requests SET status = ?, provider_ref = ?, provider_status = COALESCE(?, provider_status),
                failure_code = ?, failure_message = ?,
                completed_at = ${internal === 'completed' ? 'UTC_TIMESTAMP()' : 'NULL'},
                modified_at = UTC_TIMESTAMP(), modified_by = ?
          WHERE id = ? AND status = 'pending'`,
        [internal, result.providerRef ?? null, raw, response.code, response.message, actor, attemptId]);
      // The webhook settled it first: its answer stands.
      if (!affectedRows) return;
      if (internal === 'completed') {
        const { rows } = await tx.query<{ status: string | null; cancelled: number }>(
          `SELECT ps.status, (be.cancelled_at IS NOT NULL) AS cancelled FROM billing_events be
             LEFT JOIN product_sets ps ON ps.id = be.product_set_id AND ps.gym_id = be.gym_id
            WHERE be.id = ? AND be.gym_id = ?`, [event.id, gymId]);
        if (Number(rows[0]?.cancelled ?? 0) === 1) {
          // Cancelled meanwhile: the money is recorded and nothing is activated (#2533 stage 2).
        } else if (rows[0]?.status === 'pending_payment' && event.event_type === 'payment_recorded') {
          const a = await activateWithEvents(tx, {
            gymId, productSetId: Number(event.product_set_id), today: new Date().toISOString().slice(0, 10), actor,
          });
          if (a.kind !== 'ok') throw new Error(a.kind);
        } else {
          await closeAsPaid(tx, gymId, event.id, actor);
        }
      }
      await recordPaymentOutcomeAudit(tx, attemptId, before);
      await tx.query('UPDATE billing_events SET modified_at = UTC_TIMESTAMP(), modified_by = ? WHERE id = ? AND gym_id = ?',
        [actor, event.id, gymId]);
    });
  } catch (err) {
    // The provider answered but recording the answer failed: the attempt stays
    // pending — an unknown outcome the charge guard keeps unresolved. Never paid.
    log?.error({ gymId, ...failureFields(err, [paymentToken, sequenceId]), paymentRequestId: attemptId, billingEventId: event.id },
      'pay now (automated): recording the provider answer failed');
    return { result: { ...base, outcome: 'pending' } };
  }
  return { result: { ...base, outcome: internal === 'completed' ? 'paid' : internal === 'failed' ? 'failed' : 'pending' } };
}

export interface PayNowManualResult {
  billing_event_id: number;
  previous_status: BillingEventStatus | null;
  new_status: 'paid';
  method: ManualPaymentMethod;
  payment_request_id: number;
  amount: string;
  activated_product_set_id: number | null;
}

/** Cash or external card terminal: a completed attempt on this event, no provider call. */
export async function payNowManual(
  gymId: string, billingEventId: number, method: ManualPaymentMethod, actor: string | null,
): Promise<{ failure: PayNowFailure } | { result: PayNowManualResult }> {
  return db.transaction(async (tx) => {
    await tx.query('SELECT id FROM billing_events WHERE id = ? AND gym_id = ? FOR UPDATE', [billingEventId, gymId]);
    const ev = await loadContext(tx, gymId, billingEventId);
    const failure = refusal(ev);
    if (failure) return { failure };
    const event = ev!;

    const attempts = await loadAttempts(tx, event.id);
    const unopened = closableBeforeCollecting(pendingView(attempts), new Date());
    const guard = chargeGuard(guardView(attempts, unopened));
    if (!guard.allowed) {
      return { failure: { status: 409, error: 'payment_unresolved', message: `This payment cannot be recorded (${guard.reason}); reconcile the earlier attempt first.` } };
    }
    await expireAttempts(tx, unopened, actor);

    const chargeTypeId = await chargeTypeIdFor(event);
    const previousStatus = statusOf(event);
    const amount = parseFloat(event.amount!);
    const attempt = attempts.reduce((n: number, a: any) => Math.max(n, Number(a.attempt ?? 0)), 0) + 1;
    const { insertId } = await tx.query(
      `INSERT INTO payment_requests
         (gym_id, anchor_plan_snapshot_id, member_id, amount, currency, charge_type_id, billing_event_id,
          status, provider, source, attempt, method, created_by, created_at, completed_at, modified_at, modified_by)
       VALUES (?, ${ANCHOR_PLAN_SNAPSHOT_VALUE_SQL}, ?, ?, 'EUR', ?, ?, 'completed', 'manual', 'manual', ?, ?, ?,
               UTC_TIMESTAMP(), UTC_TIMESTAMP(), UTC_TIMESTAMP(), ?)`,
      [gymId, event.user_membership_id, gymId, event.member_id, amount.toFixed(2), chargeTypeId, event.id,
        attempt, method, actor, actor],
    );
    await recordPaymentAttempt(tx, insertId);

    let activated: number | null = null;
    if (event.set_status === 'pending_payment' && event.event_type === 'payment_recorded') {
      // The checkout's initial event: paying it is what the webhook's completion
      // does — the version activates in this same transaction.
      const a = await activateWithEvents(tx, {
        gymId, productSetId: Number(event.product_set_id), today: new Date().toISOString().slice(0, 10), actor,
      });
      if (a.kind !== 'ok') throw Object.assign(new Error(a.kind), { payNowFailure: { status: 409, error: a.kind } });
      activated = Number(event.product_set_id);
    } else {
      await closeAsPaid(tx, gymId, event.id, actor);
    }
    await tx.query('UPDATE billing_events SET modified_at = UTC_TIMESTAMP(), modified_by = ? WHERE id = ? AND gym_id = ?',
      [actor, event.id, gymId]);

    return {
      result: {
        billing_event_id: event.id, previous_status: previousStatus, new_status: 'paid' as const, method,
        payment_request_id: Number(insertId), amount: amount.toFixed(2), activated_product_set_id: activated,
      },
    };
  }).catch((err: any) => {
    if (err?.payNowFailure) return { failure: err.payNowFailure as PayNowFailure };
    throw err;
  });
}

/**
 * A scheduled obligation (or a failed charge) that has been paid leaves the
 * schedule: the nightly run selects a `scheduled` / `failed` obligation and
 * must find nothing left to collect (#1325's `closeScheduledEvent()`, which the
 * webhook now also applies to a paid Pay now checkout).
 */
export async function closeAsPaid(exec: Pick<Tx, 'query'>, gymId: string, billingEventId: number, actor: string | null): Promise<void> {
  await exec.query(
    `UPDATE billing_events SET event_type = 'recurring_payment',
            modified_at = UTC_TIMESTAMP(), modified_by = ?
      WHERE id = ? AND gym_id = ? AND product_set_id IS NOT NULL
        AND event_type IN ('charge_created', 'failed_billing')`,
    [actor, billingEventId, gymId],
  );
  await syncBillingEventStatuses(exec, [billingEventId]);
}

export interface PayNowHandOffResult {
  billing_event_id: number;
  payment_request_id: number;
  /** An earlier hand-off (or a still-valid link) on this event was kept rather than duplicated. */
  reused: boolean;
}

/**
 * #4168 — Pay now → *Members App*: hand the event to the member's Members App.
 * Staff see no link and nothing reaches the provider here: one pending attempt
 * is written on **this** event (no provider order, no page token — `isHandedOffAttempt()`),
 * which is what `eventPaymentSql()` lists on the member's cart card. The member's
 * Pay (`payNowMembersApp()`) turns that same attempt into the hosted checkout;
 * their Cancel closes it and the event reads what it read before. A repeated
 * hand-off reuses the open one, and an earlier attempt the provider may still
 * settle refuses (`chargeGuard()`), all under the event's row lock.
 *
 * An ignored hand-off ends with the pending-checkout lifecycle: `page_token_expires`
 * is stamped now, so `POST /billing/cleanup`'s abandoned window (#789, 24 h)
 * expires it like a checkout nobody finished.
 */
export async function payNowHandOff(
  gymId: string, billingEventId: number, actor: string | null,
): Promise<{ failure: PayNowFailure } | { result: PayNowHandOffResult }> {
  return db.transaction(async (tx) => {
    await tx.query('SELECT id FROM billing_events WHERE id = ? AND gym_id = ? FOR UPDATE', [billingEventId, gymId]);
    const ev = await loadContext(tx, gymId, billingEventId);
    const failure = refusal(ev);
    if (failure) return { failure };
    const event = ev!;
    const attempts = await loadAttempts(tx, event.id);
    const view = pendingView(attempts);
    const now = new Date();
    const open = handedOffAttempts(view)[0] ?? reusableCheckout(view, now);
    if (open) return { result: { billing_event_id: event.id, payment_request_id: open.id, reused: true } };
    const lapsed = unopenedPendingAttempts(view, now, { includeLive: false });
    const guard = chargeGuard(guardView(attempts, lapsed));
    if (!guard.allowed) {
      return { failure: { status: 409, error: 'payment_unresolved', message: `A payment for this billing event is still in progress (${guard.reason}).` } };
    }
    await expireAttempts(tx, lapsed, actor);
    const payer = await resolveEventPayerFor(tx, gymId, event);
    const attempt = attempts.reduce((n: number, a: any) => Math.max(n, Number(a.attempt ?? 0)), 0) + 1;
    const { insertId } = await tx.query(
      `INSERT INTO payment_requests
         (gym_id, anchor_plan_snapshot_id, member_id, payer_member_id, amount, currency, charge_type_id, billing_event_id,
          status, provider, page_token_expires, created_by, source, attempt, method)
       VALUES (?, ${ANCHOR_PLAN_SNAPSHOT_VALUE_SQL}, ?, ?, ?, 'EUR', ?, ?, 'pending', 'monei', UTC_TIMESTAMP(), ?, 'admin', ?, 'provider')`,
      [gymId, event.user_membership_id, gymId, event.member_id, payer.payerMemberId, parseFloat(event.amount!).toFixed(2),
        await chargeTypeIdFor(event), event.id, actor, attempt],
    );
    await recordPaymentAttempt(tx, insertId);
    return { result: { billing_event_id: event.id, payment_request_id: Number(insertId), reused: false } };
  });
}

export interface PayNowCheckoutResult {
  billing_event_id: number;
  payment_request_id: number;
  checkoutUrl: string;
  reused: boolean;
}

/**
 * #3498 stage 2 / #4168: the member paying from the Members App, never named by
 * the request. The event is refused (404) unless that member is its payer.
 */
export interface PayNowMembersAppOptions {
  payerMemberId: number;
  requestLocale?: string | null;
}

/**
 * The member's Pay on an event staff handed off: a hosted checkout on this
 * event. A still-valid link nobody has opened is reused; otherwise the staff
 * hand-off attempt becomes the checkout in place (#4168: one attempt, no second
 * row), or a new attempt is raised when none is open; a lapsed unopened link is
 * expired; anything the provider may still settle refuses. The provider is
 * called outside the lock, and the write re-checks under it, so two concurrent
 * submissions leave one link.
 */
export async function payNowMembersApp(
  gymId: string, billingEventId: number, actor: string | null, opts: PayNowMembersAppOptions,
): Promise<{ failure: PayNowFailure } | { result: PayNowCheckoutResult }> {
  /** Re-checked under the lock in phases 1 and 3: the reusable link, else what may be written. */
  const decide = async (tx: Tx) => {
    await tx.query('SELECT id FROM billing_events WHERE id = ? AND gym_id = ? FOR UPDATE', [billingEventId, gymId]);
    const ev = await loadContext(tx, gymId, billingEventId);
    const failure = refusal(ev);
    if (failure) return { failure };
    const attempts = await loadAttempts(tx, billingEventId);
    const view = pendingView(attempts);
    const now = new Date();
    const reuse = reusableCheckout(view, now);
    if (reuse) return { ev: ev!, attempts, reuse: { id: reuse.id, pageToken: reuse.pageToken! } };
    const handOff = handedOffAttempts(view)[0] ?? null;
    const lapsed = unopenedPendingAttempts(view, now, { includeLive: false });
    const guard = chargeGuard(guardView(attempts, [...lapsed, ...handedOffAttempts(view).map((a) => a.id)]));
    if (!guard.allowed) {
      return { failure: { status: 409, error: 'payment_unresolved', message: `A payment for this billing event is still in progress (${guard.reason}).` } as PayNowFailure };
    }
    return { ev: ev!, attempts, handOff, lapsed };
  };

  // Phase 1 — decide (reuse, or go to the provider).
  const decided = await db.transaction(decide);
  if ('failure' in decided && decided.failure) return { failure: decided.failure };
  const ev = (decided as any).ev as PayNowContext;
  const payer = await resolveEventPayerFor(db, gymId, ev);
  if (payer.payerMemberId !== opts.payerMemberId) {
    return { failure: { status: 404, error: 'Billing event not found' } };
  }
  const linkFor = (pageToken: string) => payerCheckoutUrl({
    gymId, memberId: payer.payerMemberId, pageToken, requestLocale: opts.requestLocale ?? null,
  });
  // Opening the link from the Members App is the member's consent to this charge.
  const consent = (id: number) => db.query(
    `UPDATE payment_requests SET consent_given_at = COALESCE(consent_given_at, UTC_TIMESTAMP()),
            modified_at = UTC_TIMESTAMP(), modified_by = ? WHERE id = ? AND gym_id = ?`,
    [actor, id, gymId]);
  if ((decided as any).reuse) {
    const r = (decided as any).reuse as { id: number; pageToken: string };
    await consent(r.id);
    return { result: { billing_event_id: ev.id, payment_request_id: r.id, reused: true, checkoutUrl: await linkFor(r.pageToken) } };
  }

  // Phase 2 — the hosted checkout (no money moves until the member pays).
  const amount = parseFloat(ev.amount!);
  const orderId = crypto.randomUUID();
  const created = await getPaymentProvider().createPaymentRequest({
    orderId,
    amount: toMinorUnits(amount),
    currency: 'EUR',
    description: await paymentDescriptionForEvent(db, gymId, ev.id, 'Membership fee'),
    memberEmail: ev.member_email ?? '',
    okUrl: process.env.PAYMENT_OK_URL ?? '',
    koUrl: process.env.PAYMENT_KO_URL ?? '',
    notificationUrl: process.env.PAYMENT_NOTIFICATION_URL ?? '',
    // #4437: the member's own Pay (a Members App request) opens the payer's sequence when needed.
    startRecurringSequence: await checkoutStartsRecurringSequence(db, gymId, payer.payerMemberId),
  });

  // Phase 3 — record the checkout, re-checked under the lock.
  const written = await db.transaction(async (tx) => {
    const again = await decide(tx);
    if ('failure' in again && again.failure) return { failure: again.failure };
    const a = again as any;
    if (a.reuse) {
      // Another submission raised a link meanwhile: that one is the link.
      return { result: { id: Number(a.reuse.id), pageToken: String(a.reuse.pageToken), reused: true } };
    }
    await expireAttempts(tx, a.lapsed as number[], actor);
    const pageToken = crypto.randomUUID();
    const pageTokenExpires = new Date(Date.now() + 10 * 60 * 1000);
    const handOff = a.handOff as PendingAttempt | null;
    if (handOff && isHandedOffAttempt(handOff)) {
      // #4168: the staff hand-off becomes this checkout — the same attempt, no second row.
      const { rowCount } = await tx.query(
        `UPDATE payment_requests
            SET provider_order = ?, provider_ref = ?, page_token = ?, page_token_expires = ?,
                consent_given_at = COALESCE(consent_given_at, UTC_TIMESTAMP()),
                modified_at = UTC_TIMESTAMP(), modified_by = ?
          WHERE id = ? AND gym_id = ? AND status = 'pending' AND provider_order IS NULL AND provider_ref IS NULL`,
        [orderId, created.providerOrderId, pageToken, pageTokenExpires, actor, handOff.id, gymId]);
      if (rowCount) return { result: { id: handOff.id, pageToken, reused: false } };
    }
    const attempt = (a.attempts as any[]).reduce((n: number, r: any) => Math.max(n, Number(r.attempt ?? 0)), 0) + 1;
    const { insertId } = await tx.query(
      `INSERT INTO payment_requests
         (gym_id, anchor_plan_snapshot_id, member_id, payer_member_id, amount, currency, charge_type_id, billing_event_id,
          status, provider, provider_order, provider_ref, page_token, page_token_expires,
          created_by, source, attempt, consent_given_at)
       VALUES (?, ${ANCHOR_PLAN_SNAPSHOT_VALUE_SQL}, ?, ?, ?, 'EUR', ?, ?, 'pending', 'monei', ?, ?, ?, ?, ?, 'customer', ?, UTC_TIMESTAMP())`,
      [gymId, ev.user_membership_id, gymId, ev.member_id, payer.payerMemberId, amount.toFixed(2), await chargeTypeIdFor(ev), ev.id,
        orderId, created.providerOrderId, pageToken, pageTokenExpires, actor, attempt],
    );
    await recordPaymentAttempt(tx, insertId);
    return { result: { id: Number(insertId), pageToken, reused: false } };
  });
  if ('failure' in written && written.failure) return { failure: written.failure };
  const w = (written as any).result as { id: number; pageToken: string; reused: boolean };
  if (w.reused) await consent(w.id);
  return { result: { billing_event_id: ev.id, payment_request_id: w.id, reused: w.reused, checkoutUrl: await linkFor(w.pageToken) } };
}
