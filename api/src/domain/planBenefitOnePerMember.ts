// #3629 stage 1 — a Membership Plan benefit line whose Product is flagged
// **One per Member** (#2607, `products.one_per_member`) carries exactly one unit
// per covered member, so the Plan's own quantity for it is always 1 and is not
// staff-configurable. This module is the one place that decides the Plan-level
// quantity; how that one unit becomes one per beneficiary of an assignment is
// the snapshot's question (stage 2).
//
// A Promotion grant's quantity is not this rule's: it is read here for the
// Plan's three benefit sections (`membership_plan_{session,oneoff,periodical}`)
// only.

/** The quantity a Plan line for a One per Member Product holds. */
export const ONE_PER_MEMBER_PLAN_QUANTITY = 1;

/** `tinyint(1)` from MySQL, a boolean from a literal; anything else is not flagged. */
export function isOnePerMemberFlag(value: unknown): boolean {
  return value === true || Number(value) === 1;
}

/**
 * The quantity a Plan benefit line is stored, read and simulated with: the
 * configured one for an ordinary Product, `1` for a One per Member Product
 * whatever was submitted or is still stored from before the rule.
 */
export function planBenefitQuantity(onePerMember: unknown, quantity: number): number {
  return isOnePerMemberFlag(onePerMember) ? ONE_PER_MEMBER_PLAN_QUANTITY : quantity;
}

/**
 * #3750 — the quantity a line not split per member holds. A line's allocation is decided by its
 * Product's Sharing Type alone, never by a Mandatory flag (catalogue or plan): a Shared (Family)
 * line is the one allocation the whole plan shares, so it keeps its configured quantity — a Shared
 * One per Member line holds 1 — and is never multiplied by the members it covers. An Individual
 * line is split per member (`syncPlanLineAllocations()`), so it is not this function's question
 * (`null`, as for any line whose configured quantity stands).
 */
export function unsplitLineQuantity(
  line: { catalogue_mandatory: unknown; one_per_member: unknown; sharing_type: string | null },
  _beneficiaries?: number,
): number | null {
  if (line.sharing_type === 'shared' && isOnePerMemberFlag(line.one_per_member)) return ONE_PER_MEMBER_PLAN_QUANTITY;
  return null;
}

/**
 * #3750 — the units each covered member holds of an Individual plan line: the configured quantity
 * (`quantity` 3 is 3 units per member), and 1 for a One per Member Product. Catalogue-Mandatory
 * changes nothing here: Mandatory decides whether a benefit may be removed, not how it is allocated.
 */
export function perMemberLineQuantity(line: { one_per_member: unknown }, quantity: number): number {
  return isOnePerMemberFlag(line.one_per_member) ? ONE_PER_MEMBER_PLAN_QUANTITY : Math.max(1, Math.trunc(quantity));
}
