// #899: the Membership Fee Benefit's Duration is picked from a list, not typed.
//
// #3777: the Duration is the benefit's own and is counted in the assigned Membership Plan's billing
// periods (the field reads *Duration (Plan billing frequency)*). It is no longer bounded by the
// Promotion's Free / Paid / Bonus timeline (#625's ceiling is gone): the billing engine applies it
// even to a Promotion with no timeline and still stops it where a configured timeline ends. The
// options are every Duration the API accepts — `MAX_MEMBERSHIP_FEE_DURATION_PERIODS` in
// `api/src/domain/membershipFeeBenefitWindow.ts`, mirrored here.

/** Mirror of the API's `MAX_MEMBERSHIP_FEE_DURATION_PERIODS`. */
export const MAX_MEMBERSHIP_FEE_DURATION_PERIODS = 36;

/**
 * Every Duration a Membership Fee Benefit may carry: `1..MAX_MEMBERSHIP_FEE_DURATION_PERIODS`.
 * The "whole Promotion" choice is the null option the selector renders beside this list, so 0 is
 * not a member.
 */
export function mfDurationOptions(): number[] {
  return Array.from({ length: MAX_MEMBERSHIP_FEE_DURATION_PERIODS }, (_, i) => i + 1);
}
