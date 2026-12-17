import { Router, Request, Response } from 'express';
import { db } from '../infra/db';
import { finishJobRun, startJobRun } from '../infra/job-run-log';
import { buildOutcomeMetrics, type JobMetrics } from '../domain/jobRuns';
import { getPaymentProvider } from '../payments';
import type { WebhookPayload } from '../payments/types';
import type { logger } from '../lib/logger';
import { RECONCILE_BATCH_SIZE, settleFromProviderLookup } from './payment-settlement';
import {
  REFUND_RECONCILE_BATCH_SIZE,
  REFUND_RECONCILE_MIN_AGE_MINUTES,
  applyProviderRefundAnswer,
} from './billing-event-refunds';

type Log = Pick<typeof logger, 'info' | 'warn' | 'error'>;

/**
 * #4525: **Reconcile Payment Transactions** (`payment_transaction_reconcile`), every 15 minutes (#4569).
 *
 * Asks MONEI for the current state of every payment transaction (`payment_requests`) that is
 * still `pending` on our side and that MONEI can be asked about, and settles it from the
 * provider's own answer — the same settlement the webhook, the confirmation and the cleanup use
 * (`settleFromProviderLookup()` for a payment, `applyProviderRefundAnswer()` for a refund), so
 * there is one rule for what an answer means.
 *
 * **Scope** (`selectPendingPayments()` / `selectPendingRefunds()`): a transaction is in scope
 * when it is `pending`, goes through the provider (`method = 'provider'`), has a provider payment
 * to ask about (its own `provider_ref` for a payment, its original payment's for a refund), and
 * is at least `REFUND_RECONCILE_MIN_AGE_MINUTES` old, so a call still in flight (a checkout, a
 * charge, a refund call) is not raced. Both kinds of `transaction_type` are in scope. Cash, waive
 * and card-terminal attempts, transactions with nothing to ask about, and every transaction no
 * longer pending are out of scope: never read back, never written, never counted.
 *
 * **Metrics**: the unit is the payment transaction, each counted once in `processed` and in one
 * outcome — `updated` when the answer settled it (completed, failed or expired), `skipped` when
 * MONEI reports no final outcome yet (it stays pending) or another writer settled it first,
 * `failed` when MONEI could not be asked or its answer could not be applied. Nothing is created
 * or deleted. One transaction's failure never stops the rest.
 *
 * Shape of every other system job: system-wide, mounted outside `tenantContext` behind the
 * internal-run limiter, authenticated by `INTERNAL_JOBS_SECRET`, fired by its own workflow
 * (`.github/workflows/payment-transaction-reconcile.yml`) through the admin relay, startable from
 * Cordel → Jobs (`SYSTEM_JOBS`), history in `job_run_log`. Idempotent: a settled transaction is
 * no longer pending and leaves the scope, so a retry or an overlapping run settles nothing twice.
 */
export const paymentTransactionReconcileRouter = Router();

function checkInternalSecret(req: Request, res: Response): boolean {
  const secret = req.headers['x-internal-secret'];
  const expected = process.env.INTERNAL_JOBS_SECRET;
  if (!expected || secret !== expected) {
    res.status(401).json({ error: 'Unauthorized' });
    return false;
  }
  return true;
}

/** One pending provider payment the job reads back. */
export interface PendingPaymentRow { id: number; provider_ref: string; provider_order: string }

/** One payment whose pending provider refunds the job reads back, with how many are in scope. */
export interface PendingRefundGroup {
  id: number;
  gym_id: string;
  billing_event_id: number;
  provider_ref: string;
  pending_count: number;
}

/** The pending provider payments in scope, oldest first, at most `RECONCILE_BATCH_SIZE`. */
export async function selectPendingPayments(): Promise<PendingPaymentRow[]> {
  const { rows } = await db.query<PendingPaymentRow>(
    `SELECT id, provider_ref, provider_order
       FROM payment_requests
      WHERE transaction_type = 'payment'
        AND status = 'pending'
        AND method = 'provider'
        AND provider_ref IS NOT NULL
        AND created_at < DATE_SUB(UTC_TIMESTAMP(), INTERVAL ${REFUND_RECONCILE_MIN_AGE_MINUTES} MINUTE)
      ORDER BY id
      LIMIT ${RECONCILE_BATCH_SIZE}`,
  );
  return rows;
}

/**
 * The payments with pending provider refunds in scope, at most `REFUND_RECONCILE_BATCH_SIZE`.
 * MONEI answers per payment (how much of it has been refunded), so refunds are grouped by the
 * payment they refund; `pending_count` is how many refunds of each the answer is applied to.
 */
export async function selectPendingRefunds(): Promise<PendingRefundGroup[]> {
  const { rows } = await db.query<PendingRefundGroup>(
    `SELECT o.id, o.gym_id, o.billing_event_id, o.provider_ref, COUNT(r.id) AS pending_count
       FROM payment_requests r
       JOIN payment_requests o ON o.id = r.refund_of_payment_request_id
      WHERE r.transaction_type = 'refund' AND r.status = 'pending' AND r.method = 'provider'
        AND o.provider_ref IS NOT NULL AND o.billing_event_id IS NOT NULL
        AND r.created_at < DATE_SUB(UTC_TIMESTAMP(), INTERVAL ${REFUND_RECONCILE_MIN_AGE_MINUTES} MINUTE)
      GROUP BY o.id, o.gym_id, o.billing_event_id, o.provider_ref
      ORDER BY o.id
      LIMIT ${REFUND_RECONCILE_BATCH_SIZE}`,
  );
  return rows.map((r) => ({ ...r, pending_count: Number(r.pending_count) }));
}

/** The outcomes of one run, per transaction kind. */
export interface ReconcileCounts { updated: number; skipped: number; failed: number }

export interface PaymentTransactionReconcileResult {
  payments: ReconcileCounts;
  refunds: ReconcileCounts;
  metrics: JobMetrics;
}

const zero = (): ReconcileCounts => ({ updated: 0, skipped: 0, failed: 0 });

/** The run's standard metrics: every transaction once, in exactly one outcome. */
export function reconcileMetrics(payments: ReconcileCounts, refunds: ReconcileCounts): JobMetrics {
  return buildOutcomeMetrics({
    updated: payments.updated + refunds.updated,
    skipped: payments.skipped + refunds.skipped,
    failed: payments.failed + refunds.failed,
  });
}

async function reconcilePayments(
  provider: ReturnType<typeof getPaymentProvider> | null,
  counts: ReconcileCounts,
  log: Log,
): Promise<void> {
  const rows = await selectPendingPayments();
  for (const row of rows) {
    if (!provider) { counts.failed += 1; continue; }
    try {
      const payload: WebhookPayload = await provider.getPaymentStatus(row.provider_ref);
      if (payload.orderId !== row.provider_order) {
        // The provider answered for another order: nothing is written from it.
        log.error({ paymentRequestId: row.id }, 'Payment transaction reconcile: provider order id does not match');
        counts.failed += 1;
        continue;
      }
      // `via: 'cleanup'`: the system read-back's existing audit source.
      const outcome = await settleFromProviderLookup(payload, { via: 'cleanup', log });
      if (outcome.kind === 'settled') counts.updated += 1;
      else counts.skipped += 1;
    } catch (err) {
      log.warn({ paymentRequestId: row.id, err: (err as Error).message }, 'Payment transaction reconcile: payment not reconciled, retried next run');
      counts.failed += 1;
    }
  }
}

async function reconcileRefunds(
  provider: ReturnType<typeof getPaymentProvider> | null,
  counts: ReconcileCounts,
  log: Log,
): Promise<void> {
  const groups = await selectPendingRefunds();
  for (const g of groups) {
    if (!provider) { counts.failed += g.pending_count; continue; }
    try {
      const answer = await provider.getRefundedAmount(g.provider_ref);
      const outcome = await applyProviderRefundAnswer(g, answer, log);
      const changed = outcome.completed.length + outcome.failed.length;
      counts.updated += changed;
      // A refund the answer does not cover yet stays pending; one another writer settled
      // between the selection and the lock is no longer pending: both are skipped.
      counts.skipped += Math.max(0, g.pending_count - changed);
    } catch (err) {
      log.warn({ paymentRequestId: g.id, err: (err as Error).message }, 'Payment transaction reconcile: refunds not reconciled, retried next run');
      counts.failed += g.pending_count;
    }
  }
}

/** Reconciles every in-scope pending transaction; one failure never stops the rest. */
export async function reconcilePaymentTransactions(
  log: Log,
  progress: { payments: ReconcileCounts; refunds: ReconcileCounts } = { payments: zero(), refunds: zero() },
): Promise<PaymentTransactionReconcileResult> {
  let provider: ReturnType<typeof getPaymentProvider> | null = null;
  try {
    provider = getPaymentProvider();
  } catch (err) {
    // Every selected transaction is then `failed`: the run is a Warning, never a silent Success.
    log.error({ err: (err as Error).message }, 'Payment transaction reconcile: no payment provider configured');
  }
  await reconcilePayments(provider, progress.payments, log);
  await reconcileRefunds(provider, progress.refunds, log);
  return {
    payments: progress.payments,
    refunds: progress.refunds,
    metrics: reconcileMetrics(progress.payments, progress.refunds),
  };
}

/**
 * POST /payment-transactions/reconcile
 * Auth: X-Internal-Secret header (INTERNAL_JOBS_SECRET env var).
 * Answers `{ payments, refunds, metrics }`; a failure is a 500 and a `failed` row in `job_run_log`.
 */
paymentTransactionReconcileRouter.post('/reconcile', async (req: Request, res: Response) => {
  if (!checkInternalSecret(req, res)) return;

  const jobRunId = await startJobRun('payment_transaction_reconcile');
  const progress = { payments: zero(), refunds: zero() };
  try {
    const result = await reconcilePaymentTransactions(req.log, progress);
    req.log.info(result, 'payment transaction reconcile: done');
    await finishJobRun(jobRunId, 'completed', { httpStatus: 200, details: { ...result } });
    res.json(result);
  } catch (err) {
    // What was settled before the failure stays settled: the failed run says how much.
    await finishJobRun(jobRunId, 'failed', {
      httpStatus: 500,
      error: err,
      details: { ...progress, metrics: reconcileMetrics(progress.payments, progress.refunds) },
    });
    req.log.error({ err: (err as Error).message }, 'payment transaction reconcile failed');
    res.status(500).json({ error: 'Internal server error' });
  }
});
