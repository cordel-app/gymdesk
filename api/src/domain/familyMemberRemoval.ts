/**
 * #4483 stage 1 — what removing a non-owner member from their family would break, and what
 * it would take with them. Pure: the SQL half is `api/family-member-removal.ts`, which loads
 * the running plans and recurring Product lines of the Active Product Sets the rest of the
 * family owns and hands them here.
 *
 * A removal separates the departing member from everyone who stays. So:
 *
 *  - a running plan that covers the departing member **and** anybody else (a Duo or Family
 *    plan) cannot be split, and **blocks** the removal;
 *  - a running plan that covers the departing member alone, held in another member's set, is
 *    an individual plan that would **move** with them;
 *  - a standalone recurring Product line assigned to the departing member would **move** with
 *    them;
 *  - a standalone recurring line of a Family (`shared`) Product is held by the whole family,
 *    the departing member included, so it **blocks** the removal — unless the Product is
 *    linked to a Professional Service: those balances belong to the family and stay with it
 *    (the issue's §6), so such a line neither blocks nor moves;
 *  - anything else (a plan or line of somebody else alone) stays where it is.
 *
 * Nothing is moved by this module: the `moving` half is what `api/family-member-move.ts`
 * (#4483 stage 2) carries to the departing member's own Product Set when the removal runs.
 */

export interface RemovalPlan {
  /** The assignment's identity (`plan_snapshots.anchor_plan_snapshot_id`). */
  assignmentId: number;
  /** #4483 stage 2: the plan snapshot the Active set links (the assignment's latest version). */
  snapshotId?: number;
  productSetId: number;
  productSetOwnerId: number;
  membershipPlanId: number | null;
  name: string;
  imageThumbnailUrl: string | null;
  beneficiaryIds: readonly number[];
}

export interface RemovalProductLine {
  /** The line's id (`product_periodical_snapshots.source_id`). */
  lineId: number;
  /** #4483 stage 2: the line snapshot row the Active set links. */
  lineSnapshotId?: number;
  productSetId: number;
  productSetOwnerId: number;
  productId: number | null;
  name: string;
  imageThumbnailUrl: string | null;
  /** `null` for a Family (`shared`) Product, which stores no assignee. */
  assignedMemberId: number | null;
  shared: boolean;
  linkedToProfessionalService: boolean;
}

export type BlockReason = 'shared_plan' | 'shared_product';

export interface RemovalAnalysis {
  blocking: {
    plans: (RemovalPlan & { reason: 'shared_plan' })[];
    products: (RemovalProductLine & { reason: 'shared_product' })[];
  };
  moving: { plans: RemovalPlan[]; products: RemovalProductLine[] };
  canRemove: boolean;
}

export function analyseFamilyMemberRemoval(input: {
  departingMemberId: number;
  plans: readonly RemovalPlan[];
  productLines: readonly RemovalProductLine[];
}): RemovalAnalysis {
  const me = input.departingMemberId;
  const blockingPlans: RemovalAnalysis['blocking']['plans'] = [];
  const movingPlans: RemovalPlan[] = [];
  for (const plan of input.plans) {
    const covered = new Set(plan.beneficiaryIds);
    if (!covered.has(me)) continue;
    if (covered.size > 1) blockingPlans.push({ ...plan, reason: 'shared_plan' });
    else if (plan.productSetOwnerId !== me) movingPlans.push(plan);
  }

  const blockingProducts: RemovalAnalysis['blocking']['products'] = [];
  const movingProducts: RemovalProductLine[] = [];
  for (const line of input.productLines) {
    if (line.productSetOwnerId === me) continue;
    if (line.shared || line.assignedMemberId == null) {
      if (line.shared && !line.linkedToProfessionalService) blockingProducts.push({ ...line, reason: 'shared_product' });
      continue;
    }
    if (line.assignedMemberId === me) movingProducts.push(line);
  }

  return {
    blocking: { plans: blockingPlans, products: blockingProducts },
    moving: { plans: movingPlans, products: movingProducts },
    canRemove: blockingPlans.length === 0 && blockingProducts.length === 0,
  };
}

export const REMOVAL_BLOCKED_MESSAGE =
  'The member is included in a shared plan or a shared recurring product of this family and cannot be removed';
