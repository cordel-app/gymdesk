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
 * #3629 stage 2 — on an assignment's plan snapshot, a line whose Product is catalogue-Mandatory
 * (#1187) or One per Member is one unit per covered member: an Individual Product is held as one
 * line of quantity 1 per beneficiary (the owner when nobody is covered), kept in step with the
 * beneficiaries on every Draft write.
 */
export function isOneUnitPerMemberLine(line: { catalogue_mandatory: unknown; one_per_member: unknown }): boolean {
  return Number(line.catalogue_mandatory) === 1 || isOnePerMemberFlag(line.one_per_member);
}

/**
 * The quantity a line not split per member holds: a catalogue-Mandatory line (any sharing,
 * #1187's rule unchanged) and an Individual One per Member line hold one unit per beneficiary;
 * a Shared One per Member line is the one allocation the whole plan shares, so it holds 1 and is
 * never multiplied by the members it covers; anything else keeps its configured quantity (`null`).
 */
export function unsplitLineQuantity(
  line: { catalogue_mandatory: unknown; one_per_member: unknown; sharing_type: string | null },
  beneficiaries: number,
): number | null {
  const count = Math.max(1, beneficiaries);
  if (Number(line.catalogue_mandatory) === 1) return count;
  if (!isOnePerMemberFlag(line.one_per_member)) return null;
  return line.sharing_type === 'shared' ? ONE_PER_MEMBER_PLAN_QUANTITY : count;
}
