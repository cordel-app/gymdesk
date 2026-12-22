/**
 * #4437 — whether a hosted checkout is the first payment of the payer's recurring MONEI sequence.
 *
 * MONEI returns a reusable `paymentToken` for a payment created with `generatePaymentToken: true`,
 * but a `sequenceId` (which the nightly run's recurring charge needs, `executeRecurring()`) only
 * for the first payment of a sequence, created with `sequence: { type: 'recurring' }`. A Members
 * App payment made by a payer who holds no complete stored credentials is therefore created as
 * that first payment: it is still the cart's one real charge, and the completed payment carries
 * both values for `payment-settlement.ts` to store. A payer who already holds both is never given
 * a new sequence.
 *
 * Only a payment the member starts from the Members App opens a sequence: that is where the
 * member authorises recurring charges before reaching the hosted page (#4426's consent
 * statement). A staff-raised link, the card-verification banner (#788, which opens its own
 * sequence) and every other caller are unchanged. Pure — the SQL half is
 * `api/checkout-tokenisation.ts`.
 */
import type { PurchaseChannel } from './purchaseChannel';

/** The token is as stored (#4688): it is only asked whether there is one. */
export interface StoredCredentials {
  payment_token: string | null;
  sequence_id: string | null;
}

/** Both values a recurring charge needs, stored. */
export function hasRecurringCredentials(stored: StoredCredentials | null | undefined): boolean {
  return !!stored && !!stored.payment_token && !!stored.sequence_id;
}

export function startsRecurringSequence(input: {
  channel: PurchaseChannel | null;
  stored: StoredCredentials | null | undefined;
}): boolean {
  return input.channel === 'members_app' && !hasRecurringCredentials(input.stored);
}
