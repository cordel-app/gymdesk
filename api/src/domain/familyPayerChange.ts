/**
 * #2123 stage 4: when a family change would move who pays, it must not leave a billable
 * obligation without a payer who can be charged. Pure — the SQL half is
 * `api/family-payer-change.ts`.
 *
 * A change moves the payer of some beneficiaries (a new owner takes over every member, a
 * removed member pays for themself).
 * It is refused when
 *  - a payment of an affected beneficiary is in flight (its outcome is unknown, and the
 *    charge guard would otherwise see two payers for one obligation), or
 *  - an affected beneficiary has scheduled or owed obligations and their new payer has no
 *    stored card (the nightly run skips a card-less payer silently).
 * #4560: a family-member removal counts only past, unsettled obligations (the SQL half narrows
 * `hasObligations`), so future scheduled charges never block it for want of a card.
 * Nothing is transferred: stored cards and every historical row stay as they are.
 */
export type PayerChangeBlockCode = 'payment_in_flight' | 'payer_without_card';

export interface AffectedBeneficiary {
  memberId: number;
  newPayerMemberId: number;
  hasObligations: boolean;
  paymentInFlight: boolean;
  newPayerHasCard: boolean;
}

export interface PayerChangeBlock {
  code: PayerChangeBlockCode;
  memberIds: number[];
}

export function payerChangeBlock(affected: AffectedBeneficiary[]): PayerChangeBlock | null {
  const inFlight = affected.filter((a) => a.paymentInFlight).map((a) => a.memberId);
  if (inFlight.length > 0) return { code: 'payment_in_flight', memberIds: inFlight };
  const noCard = affected.filter((a) => a.hasObligations && !a.newPayerHasCard).map((a) => a.memberId);
  if (noCard.length > 0) return { code: 'payer_without_card', memberIds: noCard };
  return null;
}

export const PAYER_CHANGE_MESSAGES: Record<PayerChangeBlockCode, string> = {
  payment_in_flight: 'A payment for this family is still being processed; try again once it is settled',
  payer_without_card: 'The member who would become the payer has no stored card but has scheduled or unsettled charges',
};

/** #4560: the removal's wording — only past, unsettled charges block it. */
export const REMOVAL_PAYER_WITHOUT_CARD_MESSAGE =
  'The member has past charges that remain unpaid and no stored card to pay them; settle them before removing the member';

/**
 * #4642: a member joining another family. The join is decided by the joining member's own
 * payments only — never by the destination owner's stored card, even when the owner takes over
 * future scheduled charges (the nightly run marks them Failed if no card is stored by then). It is
 * refused while a payment of the joining member is in flight, or while they have past charges that
 * remain unpaid (the #4560 notion of "past, unsettled").
 */
export type JoinPaymentBlockCode = 'payment_in_flight' | 'unsettled_payments';

export function joinPaymentBlock(joining: { paymentInFlight: boolean; hasPastUnsettled: boolean }): JoinPaymentBlockCode | null {
  if (joining.paymentInFlight) return 'payment_in_flight';
  if (joining.hasPastUnsettled) return 'unsettled_payments';
  return null;
}

export const JOIN_PAYMENT_MESSAGES: Record<JoinPaymentBlockCode, string> = {
  payment_in_flight: 'A payment of this member is still being processed; try again once it is settled',
  unsettled_payments: 'The member has past charges that remain unpaid; settle them before adding the member to another family',
};
