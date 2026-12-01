// #2607 — the "One per Member" Product restriction, enforced server-side.
//
// A Product flagged `one_per_member` may be held once by a member. "Held" is
// read from the assignment's own state rather than from payments: a one-time
// purchase that is pending payment or active (and neither cancelled nor past
// its validity), a recurring line still running on one of the member's Product
// Sets, or an included line of another live plan. Every source follows its
// assigned member when present, otherwise the buyer, set owner or plan
// beneficiaries. `draftSetId` narrows the recurring half to that Draft's own
// lines, because a line the Draft already removed must not block adding it back.

import type { Tx } from '../infra/db';
import { isCurrentAssignmentSnapshotSql } from '../domain/planAssignments';
import { PLAN_LINE_TABLE } from './plan-snapshot-lines';
import { purchaseSnapshotsSql, purchaseSnapshotParams } from './purchase-snapshots';

type Queryable = Pick<Tx, 'query'>;

export async function productIsOnePerMember(q: Queryable, gymId: string, productId: number): Promise<boolean> {
  const { rows } = await q.query<any>(
    'SELECT one_per_member FROM products WHERE id = ? AND gym_id = ? AND deleted_at IS NULL',
    [productId, gymId],
  );
  return Boolean(rows[0]?.one_per_member);
}

/** Assignment statuses under which a Membership Plan's Products are the member's (stage 2). */
const PLAN_HOLDING_STATUSES = [
  'active', 'to_be_canceled', 'paused', 'pending_payment',
  'active_cancel_at_period_end', 'to_be_reactivated', 'to_be_canceled_immediately',
] as const;

/** Included-Product lines of every plan snapshot, with the line's assignee. */
const PLAN_LINES_SQL = Object.values(PLAN_LINE_TABLE)
  .map((t) => `SELECT plan_snapshot_id, product_id, assigned_member_id FROM ${t}`).join(' UNION ALL ');

/**
 * #2607 stage 2 — the member holds the Product through a Membership Plan: a live assignment
 * (active, paused or awaiting payment, not past its `ends_at`) whose current plan snapshot carries
 * the Product as an included line and names the member among its beneficiaries. A payer who is not
 * a beneficiary (#2125 stage 22) does not hold it. `excludeUserMembershipIds` leaves out the
 * assignments named — the one being committed, so a plan never conflicts with itself, and the
 * plans a Replace is about to supersede. An assigned line is held only by its assignee; an
 * unassigned line follows the plan's beneficiaries.
 */
export async function memberHoldsProductThroughPlan(
  q: Queryable, gymId: string, memberId: number, productId: number, excludeUserMembershipIds: readonly number[] = [],
): Promise<boolean> {
  const marks = PLAN_HOLDING_STATUSES.map(() => '?').join(',');
  const excluded = excludeUserMembershipIds.length > 0 ? excludeUserMembershipIds : [0];
  const excludedMarks = excluded.map(() => '?').join(',');
  const { rows } = await q.query<any>(
    // #2125 M6b-9: an assignment is its current plan snapshot (`domain/planAssignments.ts`); the
    // excluded assignments are still named by their legacy id, which every snapshot of one carries.
    `SELECT pa.id
       FROM plan_snapshots pa
       JOIN plan_snapshot_beneficiaries b ON b.plan_snapshot_id = pa.id AND b.member_id = ?
       JOIN (${PLAN_LINES_SQL}) l ON l.plan_snapshot_id = pa.id AND l.product_id = ?
      WHERE pa.gym_id = ? AND pa.status IN (${marks})
        AND (l.assigned_member_id IS NULL OR l.assigned_member_id = b.member_id)
        AND COALESCE(pa.anchor_plan_snapshot_id, 0) NOT IN (${excludedMarks})
        AND (pa.ends_at IS NULL OR pa.ends_at >= UTC_DATE())
        AND ${isCurrentAssignmentSnapshotSql('pa')}
      LIMIT 1`,
    [memberId, productId, gymId, ...PLAN_HOLDING_STATUSES, ...excluded],
  );
  return rows.length > 0;
}

export async function memberHoldsProduct(
  q: Queryable, gymId: string, memberId: number, productId: number,
  opts: { draftSetId?: number; excludeUserMembershipIds?: readonly number[] } = {},
): Promise<boolean> {
  // Match the holder rule used by Mandatory Products: a family owner may buy a standalone item
  // for another member, in which case the assignee holds it rather than the buyer.
  const purchasePredicate = `gym_id = ? AND product_id = ?
    AND COALESCE(assigned_member_id, member_id) = ?
    AND status IN ('pending_payment', 'active') AND cancelled_on IS NULL
    AND (valid_until IS NULL OR valid_until >= UTC_DATE())`;
  const { rows: purchases } = await q.query<any>(
    `SELECT id FROM ${purchaseSnapshotsSql(purchasePredicate)} mp LIMIT 1`,
    purchaseSnapshotParams([gymId, productId, memberId]),
  );
  if (purchases.length > 0) return true;
  // #2126 stage 3h: the recurring lines are read from `product_periodical_snapshots`,
  // kept equal to each version's lines by stage 2's dual-write
  // (`syncProductSnapshotsOfVersion()`, run by every Draft writer's `touch()`); the
  // check runs before the line it guards is written, so every line it reads is synced.
  const { rows: lines } = opts.draftSetId != null
    ? await q.query<any>(
      `SELECT s.source_id AS id FROM product_set_periodical_snapshots lnk
         JOIN product_periodical_snapshots s ON s.id = lnk.product_periodical_snapshot_id
        JOIN product_sets ps ON ps.id = lnk.product_set_id AND ps.gym_id = s.gym_id
        WHERE s.gym_id = ? AND lnk.product_set_id = ? AND s.product_id = ? AND s.source_id IS NOT NULL
          AND COALESCE(s.assigned_member_id, ps.owner_member_id) = ?
          AND (s.ends_at IS NULL OR s.ends_at >= UTC_DATE())
        LIMIT 1`,
      [gymId, opts.draftSetId, productId, memberId],
    )
    : await q.query<any>(
      `SELECT r.source_id AS id FROM product_periodical_snapshots r
         JOIN product_set_periodical_snapshots lnk ON lnk.product_periodical_snapshot_id = r.id
         JOIN product_sets ps ON ps.id = lnk.product_set_id AND ps.gym_id = r.gym_id
        WHERE r.gym_id = ? AND COALESCE(r.assigned_member_id, ps.owner_member_id) = ?
          AND r.product_id = ? AND r.source_id IS NOT NULL
          AND ps.status IN ('in_cart', 'pending_payment', 'active')
          AND (r.ends_at IS NULL OR r.ends_at >= UTC_DATE())
        LIMIT 1`,
      [gymId, memberId, productId],
    );
  if (lines.length > 0) return true;
  return memberHoldsProductThroughPlan(q, gymId, memberId, productId, opts.excludeUserMembershipIds);
}

/** True when the Product is `one_per_member` and the member already holds it. */
export async function violatesOnePerMember(
  q: Queryable, gymId: string, memberId: number, productId: number,
  opts: { draftSetId?: number; excludeUserMembershipIds?: readonly number[] } = {},
): Promise<boolean> {
  if (!(await productIsOnePerMember(q, gymId, productId))) return false;
  return memberHoldsProduct(q, gymId, memberId, productId, opts);
}

export const ONE_PER_MEMBER_MESSAGE = 'A member can only have one assignment of this product';

export interface PlanOnePerMemberConflict { member_id: number; product_id: number; product_name: string }

/**
 * #2607 stage 2 — the One per Member Products the assignment's own plan would give a beneficiary
 * who already holds them (a purchase, a recurring line or another live plan). Asked before a Draft
 * plan becomes the member's (Save & Pay, or a direct activation), never after a payment.
 *
 * #3629 stage 3: an Individual Product is no longer refused — the member's own line is kept and
 * priced at 0 (`already_owned`, `markAlreadyOwnedLines()` in `plan-line-allocation.ts`). Only a
 * Shared (Family) Product, one allocation for the whole plan, still refuses a beneficiary who
 * already holds it, because no one member's line could be made free.
 */
export async function planOnePerMemberConflicts(
  q: Queryable, gymId: string, userMembershipId: number, replacedUserMembershipIds: readonly number[] = [],
): Promise<PlanOnePerMemberConflict[]> {
  const { rows } = await q.query<any>(
    // #2125 M6b-9: the assignment's plan is its current snapshot (a Draft's own, before it commits).
    `SELECT DISTINCT b.member_id, p.id AS product_id, p.name AS product_name
       FROM plan_snapshots pa
       JOIN plan_snapshot_beneficiaries b ON b.plan_snapshot_id = pa.id
       JOIN (${PLAN_LINES_SQL}) l ON l.plan_snapshot_id = pa.id
       JOIN products p ON p.id = l.product_id AND p.gym_id = pa.gym_id
      WHERE pa.anchor_plan_snapshot_id = ? AND pa.gym_id = ? AND p.one_per_member = 1 AND p.sharing_type = 'shared'
        AND ${isCurrentAssignmentSnapshotSql('pa')}
      ORDER BY b.member_id, p.id`,
    [userMembershipId, gymId],
  );
  const conflicts: PlanOnePerMemberConflict[] = [];
  for (const r of rows) {
    const memberId = Number(r.member_id); const productId = Number(r.product_id);
    if (await memberHoldsProduct(q, gymId, memberId, productId, { excludeUserMembershipIds: [userMembershipId, ...replacedUserMembershipIds] })) {
      conflicts.push({ member_id: memberId, product_id: productId, product_name: String(r.product_name) });
    }
  }
  return conflicts;
}

/** Throws a `409` naming the Products when the assignment's plan would break One per Member. */
export async function assertPlanOnePerMember(
  q: Queryable, gymId: string, userMembershipId: number, replacedUserMembershipIds: readonly number[] = [],
): Promise<void> {
  const conflicts = await planOnePerMemberConflicts(q, gymId, userMembershipId, replacedUserMembershipIds);
  if (conflicts.length === 0) return;
  const names = [...new Set(conflicts.map((c) => c.product_name))].join(', ');
  throw Object.assign(new Error(`${ONE_PER_MEMBER_MESSAGE}: ${names}`), { status: 409, code: 'one_per_member', conflicts });
}
