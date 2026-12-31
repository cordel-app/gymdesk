/**
 * #4904 — the payment method a **new** Billing Event is written with: the Default Payment Method,
 * at that moment, of the member who pays it (`payerForNewEvent()`). Every `INSERT INTO
 * billing_events` takes `payment_method` from here. The billing run then collects the event with
 * that value and never reads the member's default again; a later change of either is #4896's and
 * #4897's.
 */
import type { Tx } from '../infra/db';
import { initialEventPaymentMethod } from '../domain/billingEventPaymentMethod';

/**
 * Read with a shared lock on the member: a change of their default
 * (`PUT /members/:id/default-payment-method`, which locks the row before it looks for the events
 * to move) either sees the event being written or is seen by it, so no event keeps an old default.
 */
export async function methodForNewEvent(tx: Pick<Tx, 'query'>, gymId: string, payerMemberId: number | null): Promise<string | null> {
  if (payerMemberId == null) return null;
  const { rows } = await tx.query<{ default_payment_method: string | null }>(
    'SELECT default_payment_method FROM members WHERE id = ? AND gym_id = ? FOR SHARE', [payerMemberId, gymId]);
  return rows[0] ? initialEventPaymentMethod(rows[0].default_payment_method) : null;
}
