import type { logger } from '../lib/logger';
import { SYSTEM_ACTOR } from '../domain/auditActor';
import { db, type Tx } from '../infra/db';
import { dueCheckoutEventSql } from '../domain/checkoutExpiry';
import { PENDING_PURCHASE_STATUS } from '../domain/memberProductPurchase';
import { pendingCancellation, type PendingAttempt } from '../domain/productSet';
import { withBillingEventAudit } from './billing-event-audit';
import { updatePurchase } from './purchase-writer';
import { cancelPendingProductSet, reconcileSubmittedAttempts, type SubmittedAttempt } from './product-set-cancellation';

type Log = typeof logger;

/**
 * #3865 — the 24-hour checkout expiry, driven by `billing_events.expires_at`.
 *
 * The deadline has exactly two writers, both in `checkout-deadline.ts`:
 *  - `startCheckoutDeadline()`: a checkout event is created → `created_at + 24 h`;
 *  - `resetCheckoutDeadline()`: a Payment Transaction is created on an event that
 *    has a deadline → `payment_requests.created_at + 24 h`, called by
 *    `recordPaymentAttempt()` in the transaction that inserted the attempt, so the
 *    latest attempt always decides. An event with no deadline (a scheduled
 *    obligation, a staff ledger row, a staff stored-token charge) never gets one
 *    from an attempt, which is what keeps Pay now and Retry on a recurring
 *    obligation out of this flow.
 *
 * `expireDueCheckouts()` is the cleanup step: it selects due events (never Product
 * Sets or Payment Transactions), asks the provider about each one's submitted,
 * unresolved attempts first, then closes it under its locks:
 *  - a Product Set's initial event closes through `cancelPendingProductSet(…,
 *    { expire: true })`, the set's one terminal writer, which re-checks the deadline;
 *  - a standalone `product_purchase` event closes here (`expireStandaloneCheckout()`):
 *    its open attempts become `expired_24h`, the event is stamped `cancelled_at` and
 *    `expired_at` (persisted `expired_24h`), and only the purchases linked to that
 *    event through the Billing Event junction become `cancelled` — the cart they sit
 *    in is re-derived from what it still holds (`updatePurchase()` → `touchPurchases()`).
 * A settled payment refuses the expiry (the settle already completed it), an in-flight
 * or unknown one leaves it pending for the next run without moving the deadline.
 */

/** One due checkout event. */
export interface DueCheckoutEventRow {
  id: number; gym_id: string; member_id: number | null; product_set_id: number | null;
  amount: string | number | null; expires_at: Date | string;
}

/** The due checkout Billing Events — the cleanup step's selection, also read by the Sandbox. */
export async function selectDueCheckoutEvents(gymId: string | null = null): Promise<DueCheckoutEventRow[]> {
  const { rows } = await db.query<DueCheckoutEventRow>(
    `SELECT be.id, be.gym_id, be.member_id, be.product_set_id, be.amount, be.expires_at
       FROM billing_events be
      WHERE ${dueCheckoutEventSql('be')}${gymId ? ' AND be.gym_id = ?' : ''}
      ORDER BY be.expires_at, be.id`,
    gymId ? [gymId] : []);
  return rows;
}

export type CheckoutExpiryOutcome =
  | { kind: 'expired' }
  | { kind: 'not_due' }
  | { kind: 'not_found' }
  | { kind: 'not_pending'; status: string }
  | { kind: 'payment_settled' }
  | { kind: 'payment_unresolved' };

/** The standalone checkout's half: one `product_purchase` event with no Product Set. */
export async function expireStandaloneCheckout(tx: Tx, gymId: string, billingEventId: number): Promise<CheckoutExpiryOutcome> {
  const { rows } = await tx.query<{ id: number; product_set_id: number | null; cancelled_at: Date | null; due: number }>(
    `SELECT be.id, be.product_set_id, be.cancelled_at,
            (be.expires_at IS NOT NULL AND be.expires_at <= UTC_TIMESTAMP()) AS due
       FROM billing_events be WHERE be.id = ? AND be.gym_id = ? FOR UPDATE`,
    [billingEventId, gymId]);
  const ev = rows[0];
  if (!ev || ev.product_set_id != null) return { kind: 'not_found' };
  if (ev.cancelled_at != null) return { kind: 'not_pending', status: 'cancelled' };
  // A new attempt since the selection moved the deadline: not due any more.
  if (!Number(ev.due)) return { kind: 'not_due' };

  const { rows: attemptRows } = await tx.query<{ provider_ref: string | null; provider_status: string | null; status: string }>(
    `SELECT provider_ref, provider_status, status FROM payment_requests
      WHERE gym_id = ? AND transaction_type = 'payment' AND billing_event_id = ?`,
    [gymId, billingEventId]);
  const attempts: PendingAttempt[] = attemptRows.map((a) => ({
    providerRef: a.provider_ref, providerStatus: a.provider_status, status: a.status,
  }));
  const decision = pendingCancellation(attempts);
  if (decision !== 'cancellable') return { kind: decision };

  await withBillingEventAudit(tx, gymId, [billingEventId], 'expired', async () => {
    await tx.query(
      `UPDATE payment_requests SET status = 'expired_24h', page_token = NULL, modified_at = UTC_TIMESTAMP(), modified_by = ?
        WHERE gym_id = ? AND transaction_type = 'payment' AND status = 'pending' AND billing_event_id = ?`,
      [SYSTEM_ACTOR, gymId, billingEventId]);
    await tx.query(
      `UPDATE billing_events SET cancelled_at = UTC_TIMESTAMP(), cancelled_by = ?, expired_at = UTC_TIMESTAMP(),
              modified_at = UTC_TIMESTAMP(), modified_by = ?
        WHERE id = ? AND gym_id = ? AND cancelled_at IS NULL`,
      [SYSTEM_ACTOR, SYSTEM_ACTOR, billingEventId, gymId]);
  }, 'pending_expiry');

  // Only the purchases this event pays (its Billing Event junctions); the rest of the cart is untouched.
  const { rows: purchases } = await tx.query<{ id: number }>(
    `SELECT s.source_id AS id FROM billing_event_oneoff_snapshots j
       JOIN product_oneoff_snapshots s ON s.id = j.product_oneoff_snapshot_id
      WHERE j.billing_event_id = ? AND s.gym_id = ? AND s.status = ? AND s.source_id IS NOT NULL
     UNION
     SELECT s.source_id AS id FROM billing_event_session_snapshots j
       JOIN product_session_snapshots s ON s.id = j.product_session_snapshot_id
      WHERE j.billing_event_id = ? AND s.gym_id = ? AND s.status = ? AND s.source_id IS NOT NULL`,
    [billingEventId, gymId, PENDING_PURCHASE_STATUS, billingEventId, gymId, PENDING_PURCHASE_STATUS]);
  for (const p of purchases) {
    await updatePurchase(tx, gymId, Number(p.id), { status: 'cancelled' }, SYSTEM_ACTOR, { fromStatus: PENDING_PURCHASE_STATUS });
  }
  return { kind: 'expired' };
}

/** Expires one due checkout event, whichever kind it is, in its own transaction. */
async function expireOne(row: DueCheckoutEventRow, log: Log): Promise<CheckoutExpiryOutcome> {
  const gymId = row.gym_id;
  const eventId = Number(row.id);
  const { rows: submitted } = await db.query<SubmittedAttempt>(
    `SELECT id, provider_ref, provider_order FROM payment_requests
      WHERE gym_id = ? AND billing_event_id = ? AND transaction_type = 'payment'
        AND status = 'pending' AND provider_ref IS NOT NULL`,
    [gymId, eventId]);
  await reconcileSubmittedAttempts(submitted, log);

  if (row.product_set_id == null) {
    return db.transaction((tx) => expireStandaloneCheckout(tx, gymId, eventId));
  }
  const setId = Number(row.product_set_id);
  const out = await db.transaction((tx) => cancelPendingProductSet(tx, gymId, setId,
    { actor: SYSTEM_ACTOR, actorUserId: null, source: 'system' }, { expire: true }));
  switch (out.kind) {
    case 'cancelled': return { kind: 'expired' };
    case 'already_cancelled': return { kind: 'not_pending', status: 'cancelled' };
    case 'not_allowed': return { kind: 'not_pending', status: out.status };
    default: return out;
  }
}

/**
 * The cleanup step: every due checkout Billing Event, each re-checked under its locks, so a
 * repeated or concurrent run changes nothing twice. Returns how many checkouts expired.
 */
export async function expireDueCheckouts(
  log?: Log,
  opts: {
    gymId?: string | null;
    onOutcome?: (row: DueCheckoutEventRow, outcome: CheckoutExpiryOutcome) => void | Promise<void>;
    /** #4523: one whose expiry threw; logged and left for the next run, the rest carry on. */
    onFailed?: (row: DueCheckoutEventRow, err: Error) => void | Promise<void>;
  } = {},
): Promise<number> {
  const lg = log ?? (await import('../lib/logger')).logger;
  const rows = await selectDueCheckoutEvents(opts.gymId ?? null);
  let n = 0;
  for (const r of rows) {
    let out: CheckoutExpiryOutcome;
    try {
      out = await expireOne(r, lg);
    } catch (err) {
      lg.error({ billingEventId: r.id, err: (err as Error).message }, 'Checkout expiry: failed');
      if (opts.onFailed) await opts.onFailed(r, err as Error);
      continue;
    }
    if (out.kind === 'expired') n += 1;
    if (opts.onOutcome) await opts.onOutcome(r, out);
  }
  return n;
}
