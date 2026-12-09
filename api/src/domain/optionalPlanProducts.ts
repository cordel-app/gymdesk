// #4158 — a Membership Plan's Optional Products on an assignment staff are configuring.
//
// A Plan line whose own Mandatory flag is off (#1184) may be left out of an assignment. Since #4158
// staff choose that with a toggle on the Draft's card rather than a ✕ that removed the row for good:
// every Optional Product the Plan configures is listed, the ones the assignment holds as on, the
// rest as off. Which Plan lines are offered as off is decided here and nowhere else; the SQL half is
// `api/optional-plan-offers.ts`. Pure — no DB, no HTTP.

import type { DeclinedBenefit, PlanBenefitLine } from './declinedPlanBenefits';

/** A Plan line as `loadPlanBenefits()` reads it, reduced to what this rule asks. */
export interface OfferCandidate {
  product_id: number;
  mandatory: boolean;
  /** The Product is active and not deleted: only such a Product can be added back (#2624's writer). */
  product_available: boolean;
}

/**
 * The Plan's Optional lines the assignment does not hold, in the Plan's order: what the card draws
 * with its toggle off. A Mandatory line is never one (it cannot leave the plan), and a Product the
 * gym deactivated or deleted is not offered, because the section writer would refuse to add it.
 */
export function optionalOffers<T extends OfferCandidate>(planLines: T[], heldProductIds: Iterable<number>): T[] {
  const held = new Set(heldProductIds);
  return planLines.filter((l) => !l.mandatory && l.product_available && !held.has(l.product_id));
}

/**
 * #4158: the `declined_benefits` a new staff assignment starts from — every Optional line of the
 * Plan, so its Optional Products are off until staff turn them on. Mandatory lines are never
 * declined (`declinedBenefitsError()` would refuse them).
 */
export function allOptionalDeclined(lines: PlanBenefitLine[]): DeclinedBenefit[] {
  return lines.filter((l) => !l.mandatory).map((l) => ({ section: l.section, product_id: l.product_id }));
}

/** The `declined_benefits` value that asks for `allOptionalDeclined()`. */
export const ALL_OPTIONAL_DECLINED = 'all_optional';
