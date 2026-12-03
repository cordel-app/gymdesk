import type { Tx } from '../infra/db';
import { CHECKOUT_EXPIRY_HOURS } from '../domain/checkoutExpiry';

type Exec = Pick<Tx, 'query'>;

/**
 * #3865 — the two writers of `billing_events.expires_at`, the checkout's 24-hour deadline
 * (`domain/checkoutExpiry.ts`). Kept free of other imports: `recordPaymentAttempt()` calls the
 * second one after every Payment Transaction insert.
 */

/** Gives a freshly inserted checkout Billing Event its first deadline. Idempotent. */
export async function startCheckoutDeadline(tx: Exec, gymId: string, billingEventId: number): Promise<void> {
  await tx.query(
    `UPDATE billing_events SET expires_at = created_at + INTERVAL ${CHECKOUT_EXPIRY_HOURS} HOUR
      WHERE id = ? AND gym_id = ? AND expires_at IS NULL AND cancelled_at IS NULL`,
    [billingEventId, gymId]);
}

/**
 * A new Payment Transaction moves its event's deadline to 24 hours after the transaction's
 * creation, only for an open event that already has one.
 */
export async function resetCheckoutDeadline(tx: Exec, paymentRequestId: number): Promise<void> {
  await tx.query(
    `UPDATE billing_events be
       JOIN payment_requests pr ON pr.billing_event_id = be.id AND pr.gym_id = be.gym_id
        SET be.expires_at = pr.created_at + INTERVAL ${CHECKOUT_EXPIRY_HOURS} HOUR
      WHERE pr.id = ? AND pr.transaction_type = 'payment'
        AND be.expires_at IS NOT NULL AND be.cancelled_at IS NULL`,
    [paymentRequestId]);
}

