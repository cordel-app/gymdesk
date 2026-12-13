// #2834 stage 2 — the Membership Fee rows of the Assigned Plan card's grid, by the
// assignment's own Membership Fee scope (frozen on its plan snapshot, #2834 stage 1).
//
// #2800's display rule, decided here and nowhere else in the Admin:
// - `per_family`: one fee row for the whole assignment, its Member column reading *Family*;
// - `per_member`: one fee row per beneficiary, its Member column naming that beneficiary.
//
// Pure: no React, no `t()`, no request. The figures on each row are one fee each, exactly the
// fee the server priced (`membership_fee`); nothing is multiplied or re-priced here — the billing
// engine is the one place the fee is multiplied (`membershipFeeUnits()` in the API). A per-member
// assignment whose payer covers nobody still owes one fee, so it reads as one row with no member.
import { toMembershipFeeScope, type MembershipFeeScope } from './membershipFeeScope';
import { feeMemberAdjustmentDraft, type AdjustmentDraft } from './directAdjustment';

export interface FeeBeneficiary {
  member_id: number | string;
  name?: string | null;
  /** #2945 — this beneficiary's own fee Direct Discount (%); null follows the shared benefit (legacy). */
  fee_direct_discount_percent?: number | string | null;
  /** #4338 — this beneficiary's own fee Direct Adjustment; NULL follows the shared benefit, `no_adjustment` is none. */
  fee_direct_adjustment_action?: string | null;
  fee_direct_adjustment_value?: number | string | null;
}

export interface MembershipFeeRowSlot {
  /** `null` for the Family row (and for a per-member plan that covers nobody). */
  member_id: number | null;
  member_name: string | null;
  /** True for the one row of a `per_family` assignment: the Member column reads *Family*. */
  family: boolean;
  /** #2945 / #4338 — this row's own Direct Adjustment, `null` when it follows the shared benefit. */
  own_adjustment: AdjustmentDraft | null;
}

export function membershipFeeRowSlots(
  scope: unknown,
  beneficiaries: FeeBeneficiary[] | null | undefined,
): MembershipFeeRowSlot[] {
  const s: MembershipFeeScope = toMembershipFeeScope(scope);
  const list = beneficiaries ?? [];
  if (s === 'per_family') return [{ member_id: null, member_name: null, family: true, own_adjustment: null }];
  if (list.length === 0) return [{ member_id: null, member_name: null, family: false, own_adjustment: null }];
  return list.map((b) => ({
    member_id: Number(b.member_id),
    member_name: b.name ?? null,
    family: false,
    own_adjustment: feeMemberAdjustmentDraft(b.fee_direct_adjustment_action, b.fee_direct_adjustment_value, b.fee_direct_discount_percent),
  }));
}

/**
 * #2945 / #4338 — the Direct Adjustment a fee row reads: its own when it has one, else the
 * assignment's shared Personal Membership Fee Benefit (`shared`, as `feeAdjustmentDraft()` reads it).
 */
export function feeRowAdjustment(slot: MembershipFeeRowSlot, shared: AdjustmentDraft): AdjustmentDraft {
  return slot.own_adjustment ?? shared;
}

/**
 * #2945 — the fee for this row's current cycle: the server's own price for a member whose fee
 * carries its own discount (`byMember`), else the shared one. Nothing is priced here.
 */
export function feeRowFinalPrice(
  slot: MembershipFeeRowSlot, shared: number | null, byMember: Record<string, number> | null | undefined,
): number | null {
  if (slot.member_id == null || !byMember) return shared;
  const own = byMember[String(slot.member_id)];
  return own == null ? shared : own;
}
