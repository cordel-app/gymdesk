import type { RemovalAnalysis, RemovalPlan, RemovalProductLine } from './familyMemberRemoval';

/**
 * #4485 — what a member joining another family would block, and what it would hand to the
 * destination family's owner. The inverse of `familyMemberRemoval.ts`, and pure as it is: the SQL
 * half is `loadFamilyMemberJoin()` in `api/family-member-removal.ts`, which reads the running plans
 * and live standalone recurring Product lines of the Active Product Sets of the joining member's
 * **current** family (since #2670 a member joins another family only from a solo family of their
 * own, so in practice those are the joining member's own set).
 *
 * A join hands the joining member's recurring costs to the destination owner, and leaves the
 * joining member with an empty Active set. So, of what that family holds:
 *
 *  - a running plan that covers the joining member **alone** **moves** to the destination owner
 *    (wherever it is held);
 *  - a standalone recurring Product line assigned to the joining member **moves** too;
 *  - anything else held in the joining member's own set **blocks** the join, because their set
 *    could not end up empty: a plan that covers anybody else (a Duo or Family plan, or a plan held
 *    for somebody else alone) is a `shared_plan`, and a Family (`shared`) Product line — or a line
 *    assigned to somebody else — is a `shared_product`. Unlike a removal, a Family Product linked to
 *    a Professional Service blocks too: the family it belongs to is the joining member's solo one,
 *    which the join dissolves, so there is no family left for it to stay with. Its balance follows
 *    the existing wallet re-pointing (#2670 stage 2), and is never moved by this rule;
 *  - anything else held by another member of the current family stays where it is.
 *
 * The result has the removal's shape, so `api/family-member-move.ts` carries the `moving` half
 * across the same way, with the destination owner as the recipient.
 */
export function analyseFamilyMemberJoin(input: {
  joiningMemberId: number;
  plans: readonly RemovalPlan[];
  productLines: readonly RemovalProductLine[];
}): RemovalAnalysis {
  const me = input.joiningMemberId;
  const blockingPlans: RemovalAnalysis['blocking']['plans'] = [];
  const movingPlans: RemovalPlan[] = [];
  for (const plan of input.plans) {
    const covered = new Set(plan.beneficiaryIds);
    const alone = covered.size === 1 && covered.has(me);
    if (alone) movingPlans.push(plan);
    else if (covered.has(me) || plan.productSetOwnerId === me) blockingPlans.push({ ...plan, reason: 'shared_plan' });
  }

  const blockingProducts: RemovalAnalysis['blocking']['products'] = [];
  const movingProducts: RemovalProductLine[] = [];
  for (const line of input.productLines) {
    const mine = !line.shared && line.assignedMemberId === me;
    if (mine) movingProducts.push(line);
    else if (line.productSetOwnerId === me) blockingProducts.push({ ...line, reason: 'shared_product' });
  }

  return {
    blocking: { plans: blockingPlans, products: blockingProducts },
    moving: { plans: movingPlans, products: movingProducts },
    canRemove: blockingPlans.length === 0 && blockingProducts.length === 0,
  };
}

export const JOIN_BLOCKED_MESSAGE =
  'The member holds a shared plan or a shared recurring product that cannot be handed to the new family owner; it has to end or be changed before the member joins';

export const JOIN_CONFIRMATION_MESSAGE =
  "The family owner would take over this member's recurring plans and products; confirm the transfer to add the member";
