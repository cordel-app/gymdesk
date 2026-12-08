/**
 * #4122: *Refresh payment status* — a staff-invoked, ad-hoc read-back of one
 * provider Payment Transaction.
 *
 * It asks the provider (`getPaymentStatus()`, outside any transaction) and
 * writes only from that answer:
 *  1. a definitive answer on a row still open settles it through the one
 *     settle path (`settleFromProviderLookup()`, `via: 'refresh'`), exactly as
 *     the hosted page's confirmation does — nothing here completes, fails or
 *     activates anything by itself;
 *  2. the provider's raw status is then stored on the row when it differs
 *     (`provider_status` only: the request's own `status` and the Billing
 *     Event's lifecycle are never inferred from it), audited in the same
 *     transaction as a payment outcome change.
 *
 * A lookup that fails (unreachable provider, an answer for another order)
 * writes nothing, so the last known provider status stands. It never creates a
 * Payment Transaction and never charges.
 */

import { db } from '../infra/db';
import { logger } from '../lib/logger';
import { getPaymentProvider } from '../payments';
import type { WebhookPayload } from '../payments/types';
import { normaliseProviderStatus, normalizePaymentStatus } from '../domain/providerPaymentStatus';
import { isRefreshableTransaction, refreshableLatestTransactionId } from '../domain/paymentStatusRefresh';
import { settleFromProviderLookup } from './payment-settlement';
import { billingAuditState, recordPaymentOutcomeAudit } from './billing-event-audit';

type Log = Pick<typeof logger, 'info' | 'warn' | 'error'>;

export interface RefreshedTransaction {
  id: number;
  status: string;
  provider_status: string | null;
  normalized_payment_status: string | null;
}

export type RefreshResult =
  | { ok: true; transaction: RefreshedTransaction }
  | { ok: false; status: number; error: string; message: string };

interface TxRow {
  id: number;
  status: string;
  method: string | null;
  transaction_type: string | null;
  provider_ref: string | null;
  provider_order: string | null;
  provider_status: string | null;
}

async function loadTransaction(gymId: string, id: number): Promise<TxRow | null> {
  const { rows } = await db.query<TxRow>(
    `SELECT id, status, method, transaction_type, provider_ref, provider_order, provider_status
       FROM payment_requests WHERE id = ? AND gym_id = ?`,
    [id, gymId]);
  return rows[0] ?? null;
}

function view(row: Pick<TxRow, 'id' | 'status' | 'provider_status'>): RefreshedTransaction {
  return {
    id: Number(row.id),
    status: row.status,
    provider_status: row.provider_status ?? null,
    normalized_payment_status: normalizePaymentStatus(row.provider_status),
  };
}

/** Refreshes one Payment Transaction of the gym from the provider's own answer. */
export async function refreshPaymentStatus(
  gymId: string, paymentRequestId: number, actor: string | null, log: Log = logger,
): Promise<RefreshResult> {
  const row = await loadTransaction(gymId, paymentRequestId);
  if (!row) return { ok: false, status: 404, error: 'not_found', message: 'Payment transaction not found' };
  if (!isRefreshableTransaction(row)) {
    return { ok: false, status: 409, error: 'not_refreshable', message: 'Only a payment provider transaction can be refreshed' };
  }

  let payload: WebhookPayload;
  try {
    payload = await getPaymentProvider().getPaymentStatus(String(row.provider_ref));
  } catch (err) {
    log.warn({ paymentRequestId, err: String((err as any)?.message ?? err) }, 'Payment status refresh: provider lookup failed');
    return { ok: false, status: 502, error: 'lookup_failed', message: 'The payment provider could not be reached' };
  }
  // The provider's payment must be the one this transaction was created for.
  if (!row.provider_order || payload.orderId !== row.provider_order) {
    log.error({ paymentRequestId }, 'Payment status refresh: provider order id does not match the transaction');
    return { ok: false, status: 409, error: 'payment_mismatch', message: 'The provider payment does not match this transaction' };
  }

  // 1. A definitive answer on an open row goes through the one settle path.
  await settleFromProviderLookup(payload, { via: 'refresh', log });

  // 2. The provider's raw status, whatever the request's own status.
  const providerStatus = normaliseProviderStatus(payload.providerStatus);
  await db.transaction(async (tx) => {
    const { rows } = await tx.query<{ provider_status: string | null }>(
      'SELECT provider_status FROM payment_requests WHERE id = ? AND gym_id = ? FOR UPDATE',
      [paymentRequestId, gymId]);
    if (!rows[0] || providerStatus == null || rows[0].provider_status === providerStatus) return;
    const before = await billingAuditState(tx, paymentRequestId);
    await tx.query(
      `UPDATE payment_requests SET provider_status = ?, modified_at = UTC_TIMESTAMP(), modified_by = ?
        WHERE id = ? AND gym_id = ?`,
      [providerStatus, actor, paymentRequestId, gymId]);
    await recordPaymentOutcomeAudit(tx, paymentRequestId, before);
  });

  const after = await loadTransaction(gymId, paymentRequestId);
  return { ok: true, transaction: view(after ?? row) };
}

/** The Billing Event's latest Payment Transaction when it is a provider one, else `null`. */
export async function refreshableTransactionOfEvent(gymId: string, billingEventId: number): Promise<number | null> {
  const { rows } = await db.query<TxRow>(
    `SELECT id, status, method, transaction_type, provider_ref, provider_order, provider_status
       FROM payment_requests WHERE billing_event_id = ? AND gym_id = ?
      ORDER BY created_at DESC, id DESC LIMIT 1`,
    [billingEventId, gymId]);
  return refreshableLatestTransactionId(rows[0] ?? null);
}
