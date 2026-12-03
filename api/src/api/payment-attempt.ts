import { db, type Tx } from '../infra/db';
import { paymentMethodCodeFor, type PaymentMethodCode } from '../domain/paymentAttemptSnapshot';
import type { BillingAuditSystemSource } from '../domain/billingEventAudit';
import { recordPaymentAttemptAudit } from './billing-event-audit';
import { syncBillingEventStatuses } from './billing-event-persisted-status';
import { resetCheckoutDeadline } from './checkout-deadline';

type Exec = Pick<Tx, 'query'> | typeof db;

/**
 * #3733 — `methodCode` names the catalogue method when the row's `(method, source)` pair cannot:
 * a staff charge of a member's stored Monei token for a cart keeps the `product_purchase` source
 * (the webhook completes the purchases by it), which on its own reads as the Members App.
 */
export interface PaymentAttemptOptions { methodCode?: PaymentMethodCode }

async function stamp(
  tx: Pick<Tx, 'query'>, paymentRequestId: number, systemSource: BillingAuditSystemSource | null,
  opts: PaymentAttemptOptions = {},
): Promise<number | null> {
  const { rows } = await tx.query<any>(
    'SELECT gym_id, billing_event_id, method, source FROM payment_requests WHERE id = ? FOR UPDATE', [paymentRequestId]);
  const pr = rows[0];
  if (!pr) return null;

  // The Billing Event owns the counter; the row lock the UPDATE takes is held until commit.
  let attempt: number | null = null;
  if (pr.billing_event_id != null) {
    await tx.query('UPDATE billing_events SET attempt_count = attempt_count + 1 WHERE id = ?', [pr.billing_event_id]);
    const { rows: c } = await tx.query<{ n: number }>('SELECT attempt_count AS n FROM billing_events WHERE id = ?', [pr.billing_event_id]);
    attempt = Number(c[0]?.n ?? 0) || null;
  }

  // Immutable snapshot of the method's name as the catalogue has it right now.
  const code = opts.methodCode ?? paymentMethodCodeFor(pr.method, pr.source);
  let snap: any = null;
  if (code) {
    const { rows: m } = await tx.query<any>(
      `SELECT m.id, m.code,
              COALESCE((SELECT t.name FROM base_payment_method_translations t WHERE t.base_payment_method_id = m.id AND t.locale = 'en'),
                       m.code) AS name
         FROM base_payment_methods m WHERE m.code = ? AND m.deleted_at IS NULL LIMIT 1`, [code]);
    snap = m[0] ?? null;
  }
  // #2125 N3a: the assignment (`anchor_plan_snapshot_id`) is written by the INSERT itself.
  await tx.query(
    `UPDATE payment_requests
        SET attempt = COALESCE(?, attempt), base_payment_method_id = ?, payment_method_code = ?, payment_method_name = ?
      WHERE id = ?`,
    [attempt, snap?.id ?? null, snap ? snap.code : null, snap ? snap.name : null, paymentRequestId]);
  // #3865: a new attempt on a checkout event restarts its 24 hours, in this transaction.
  await resetCheckoutDeadline(tx, paymentRequestId);
  // #3816 stage 1: a new attempt moves its Billing Event's persisted status — before
  // the audit entry, which records that status (stage 5).
  await syncBillingEventStatuses(tx, [pr.billing_event_id]);
  // #3571: every Payment Transaction (a retry included) is its own audit entry, in this transaction.
  await recordPaymentAttemptAudit(tx, paymentRequestId, systemSource);
  return attempt;
}

/**
 * #2451: the one place a freshly inserted Payment Transaction gets its payment
 * method snapshot and its position in the Billing Event's attempt count. Call it
 * right after every `INSERT INTO payment_requests`, in the same transaction
 * (given the pool it opens its own, so the counter is still atomic).
 */
export async function recordPaymentAttempt(
  exec: Exec, paymentRequestId: number, systemSource: BillingAuditSystemSource | null = null,
  opts: PaymentAttemptOptions = {},
): Promise<number | null> {
  if ('transaction' in exec) return exec.transaction((tx) => stamp(tx, paymentRequestId, systemSource, opts));
  return stamp(exec, paymentRequestId, systemSource, opts);
}
