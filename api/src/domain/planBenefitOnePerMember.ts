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

/** #3629 stage 2 — the Product's One per Member setting fixes its line to one unit per member. */
export function isOneUnitPerMemberLine(line: { catalogue_mandatory: unknown; one_per_member: unknown }): boolean {
  return isOnePerMemberFlag(line.one_per_member);
}

/**
 * One per Member is the only setting that overrides the configured Plan quantity. Mandatory is
 * an inclusion rule, and sharing_type decides whether an ordinary quantity is per member or for
 * the family; neither flag rewrites the configured quantity here.
 */
export function unsplitLineQuantity(
  line: { catalogue_mandatory: unknown; one_per_member: unknown; sharing_type: string | null },
  _beneficiaries: number,
): number | null {
  return isOnePerMemberFlag(line.one_per_member) ? ONE_PER_MEMBER_PLAN_QUANTITY : null;
}
