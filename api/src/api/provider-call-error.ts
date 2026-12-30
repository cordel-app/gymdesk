import { db } from '../infra/db';
import { logger } from '../lib/logger';
import { describeError } from '../domain/errorDetails';
import { describeProviderCallError, type ProviderCallFailure } from '../domain/providerCallError';

/**
 * #4126 — persists the diagnosis of a provider call that threw onto its (already written)
 * attempt, and logs it with the ids that trace the attempt. The attempt keeps `status =
 * 'pending'`, and its provider status is only the error status the provider itself answered an
 * HTTP error with (#4140; none for a timeout or a connection failure): an unknown outcome (the charge guard still treats it as
 * unresolved and the webhook or the cleanup's read-back settles it). Only a still-pending
 * attempt the provider has said nothing about is written, so a webhook that settled it in
 * between is never overwritten. Never throws: a failed write is logged, the caller's outcome
 * stays `unknown` either way.
 */
export async function recordProviderCallError(input: {
  gymId: string;
  paymentRequestId: number;
  billingEventId: number | null;
  orderId: string;
  err: unknown;
  /** Values sent to the provider that must never be written or logged (token, sequence id). */
  secrets: ReadonlyArray<string | null | undefined>;
  actor: string | null;
  context: string;
  log?: { error: (obj: object, msg: string) => void };
}): Promise<ProviderCallFailure> {
  const failure = describeProviderCallError(input.err, input.secrets);
  const log = input.log ?? logger;
  log.error({
    gymId: input.gymId, paymentRequestId: input.paymentRequestId, billingEventId: input.billingEventId,
    orderId: input.orderId, failureCode: failure.code, failureMessage: failure.message,
    providerStatus: failure.providerStatus,
    // #4865: the error the call threw, with its stack; the values sent to the provider are redacted.
    error: describeError(input.err, input.secrets),
  }, `${input.context}: payment provider call failed (outcome unknown)`);
  try {
    await db.query(
      `UPDATE payment_requests
          SET failure_code = ?, failure_message = ?, provider_status = ?,
              modified_at = UTC_TIMESTAMP(), modified_by = ?
        WHERE id = ? AND gym_id = ? AND status = 'pending' AND provider_status IS NULL`,
      [failure.code, failure.message, failure.providerStatus, input.actor ?? 'System', input.paymentRequestId, input.gymId]);
  } catch (writeErr) {
    log.error({ paymentRequestId: input.paymentRequestId, error: describeError(writeErr) },
      `${input.context}: could not record the provider call failure`);
  }
  return failure;
}
