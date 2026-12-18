/**
 * #2123 stage 2: the one rule for who pays an obligation. Pure — the SQL half is
 * `api/payer-resolution.ts`.
 *
 * The *beneficiary* is the Member the Product or Membership Plan belongs to; the *payer* is
 * the Family Owner when the beneficiary is in a family, else the beneficiary. A family
 * member's own stored card is never used for a family obligation, and the owner's is.
 */
export interface ResolvedPayer {
  beneficiaryMemberId: number;
  payerMemberId: number;
  /** True when someone other than the beneficiary pays. */
  viaFamily: boolean;
}

export function resolvePayer(beneficiaryMemberId: number, familyOwnerMemberId: number | null): ResolvedPayer {
  const payer = familyOwnerMemberId ?? beneficiaryMemberId;
  return { beneficiaryMemberId, payerMemberId: payer, viaFamily: payer !== beneficiaryMemberId };
}

/**
 * The payer of a stored row: `payer_member_id` when recorded, else the beneficiary (every
 * row written before migration 345 means "the beneficiary paid").
 */
export function recordedPayer(row: { member_id: number | null; payer_member_id?: number | null }): number | null {
  return row.payer_member_id ?? row.member_id;
}

/**
 * #4645 stage 2: who pays an **existing** Billing Event. A payer recorded on the row is
 * final — an owner change after the event was written never moves it (a pending charge
 * created before the change is still the original payer's when it is collected). A row
 * with no recorded payer (written before migration 345, or before #4645) is resolved as it
 * always was: the beneficiary's current Family Owner, else the beneficiary.
 */
export function resolveEventPayer(
  event: { member_id: number; payer_member_id?: number | null },
  familyOwnerMemberId: number | null,
): ResolvedPayer {
  if (event.payer_member_id != null) {
    const payer = Number(event.payer_member_id);
    return { beneficiaryMemberId: event.member_id, payerMemberId: payer, viaFamily: payer !== event.member_id };
  }
  return resolvePayer(event.member_id, familyOwnerMemberId);
}
