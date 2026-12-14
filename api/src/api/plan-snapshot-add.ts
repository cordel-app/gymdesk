import { copyPlanSnapshotNames } from './plan-snapshot-names';
import { stampAssignmentId } from './plan-assignment-sync';
import { stampSnapshotPurchase } from './purchases';
import type { Tx } from '../infra/db';
import { linkPlanSnapshotRow } from './product-set-configuration';
import { copyProductTargetApplications } from './product-set-bridge';
import { syncPlanSnapshot } from './plan-snapshot-sync';
import { copyRecurringLines } from './recurring-line-writer';
import { promotionHolderSql } from './plan-snapshot-lines';

/**
 * #4403 — the three Membership Plan snapshot operations of a Product Set, each explicit about what it
 * acts on, sharing one projection and calculation downstream (every reader resolves a plan from its own
 * snapshot):
 *
 * - **Add** (`addPlanSnapshotToProductSet()`, in `product-set-configuration.ts`, re-exported here):
 *   always a new, independent snapshot of the plan being added, for the first plan of a set and for a
 *   plan added beside others (+ Add Membership Plan → Assign Plan). It never picks a primary plan and
 *   never updates an existing snapshot.
 * - **Edit** (`editPlanSnapshotToProductSet()`): a complete, editable copy of a **named** source snapshot
 *   in the destination set, keeping the assignment's anchor and recording its source
 *   (`copied_from_plan_snapshot_id`). Never chooses a plan for being the set's primary one.
 * - **Link** (`linkPlanSnapshotToProductSet()`): an existing snapshot reused unchanged by the
 *   destination set (a new version keeping a plan it does not modify). No copy.
 *
 * Oscar's rule for a plan's calendar (#2125 stage 9): everything with the same periodicity bills on
 * the same day, so a plan joins the schedule of its cadence when that schedule is on the cadence's
 * calendar (`allocatePlanSchedule()`, #3280); the engine prorates the stretch from its start to that
 * schedule's next date (`SimulationAssignment.alignTo`, stage 8).
 */
export { addPlanSnapshotToProductSet } from './product-set-configuration';

const PLAN_TABLES = [
  { category: 'session', plan: 'membership_plan_session', snapshot: 'plan_session_snapshots', extra: 'frequency' },
  { category: 'oneoff', plan: 'membership_plan_oneoff', snapshot: 'plan_oneoff_snapshots', extra: null },
  { category: 'periodical', plan: 'membership_plan_periodical', snapshot: 'plan_periodical_snapshots', extra: 'schedule_id' },
] as const;

/**
 * Copies one plan snapshot (and everything hanging off it: beneficiaries, included Products,
 * Promotion applications with the Products they grant) onto another version as an inherited copy.
 * The copy is native — it has no legacy twin — keeps the assignment the original is the contract
 * of (`anchor_plan_snapshot_id`) and records its source in `copied_from_plan_snapshot_id` (#2125 M5a),
 * which is what keeps an edited inherited plan reading as inherited (`planSnapshotInheritedSql()`).
 */
export async function copyPlanSnapshotToVersion(
  tx: Tx, gymId: string, fromSnapshotId: number, toSetId: number,
  /**
   * `link: false` leaves the junction to the caller (`ownPlanSnapshot()` re-points an existing link).
   * `reusePromotions` (#2125 M6b-2, a lifecycle copy) copies no Promotion snapshot: the copy points at
   * the snapshot that holds them (`promotions_plan_snapshot_id`), so the same records serve both.
   */
  opts: { keepAssignment?: boolean; link?: boolean; reusePromotions?: boolean } = { keepAssignment: true },
): Promise<number> {
  const { insertId } = await tx.query(
    `INSERT INTO plan_snapshots
       (gym_id, member_id, membership_plan_id, status, copied_from_plan_snapshot_id, starts_at, ends_at, closed_at,
        schedule_id, base_price, discount_reason, discount_expires_at, membership_fee_price,
        free_periods, paid_periods, bonus_periods, pay_beforehand_periods, personal_fee_benefit_action,
        personal_fee_benefit_value, auto_renew, ends_after_cycle, recurring_billing_interval, recurring_billing_unit, origin,
        created_by, owner_is_beneficiary, membership_fee_scope, member_limit,
        anchor_plan_snapshot_id, purchased_at, replace_on_activation, replaces_assignment_id, deleted_at, deleted_by,
        modified_at, modified_by, promotions_plan_snapshot_id, plan_name, plan_description)
     SELECT s.gym_id, s.member_id, s.membership_plan_id, ps.status, s.id, s.starts_at, s.ends_at, NULL,
            s.schedule_id, s.base_price, s.discount_reason, s.discount_expires_at, s.membership_fee_price,
            s.free_periods, s.paid_periods, s.bonus_periods, s.pay_beforehand_periods, s.personal_fee_benefit_action,
            s.personal_fee_benefit_value, s.auto_renew, s.ends_after_cycle, s.recurring_billing_interval, s.recurring_billing_unit, s.origin,
            s.created_by, s.owner_is_beneficiary,
            s.membership_fee_scope, s.member_limit,
            ${opts.keepAssignment === false
              ? 'NULL, NULL, 0, NULL, NULL, NULL, NULL, NULL'
              : 's.anchor_plan_snapshot_id, s.purchased_at, s.replace_on_activation, s.replaces_assignment_id, s.deleted_at, s.deleted_by, s.modified_at, s.modified_by'},
            ${opts.reusePromotions ? 'COALESCE(s.promotions_plan_snapshot_id, s.id)' : 'NULL'},
            s.plan_name, s.plan_description
       FROM plan_snapshots s JOIN product_sets ps ON ps.id = ?
      WHERE s.id = ? AND s.gym_id = ?`, [toSetId, fromSnapshotId, gymId]);
  // M6b-1: the copy is the same logical assignment as its source (same `anchor_plan_snapshot_id`); #2125 N2: a
  // copy that drops the assignment names none (`anchor_plan_snapshot_id` NULL) until one is opened on it.
  await stampAssignmentId(tx, gymId, Number(insertId));
  // #3985: the copy keeps its source's frozen Name and Description translations.
  await copyPlanSnapshotNames(tx, fromSnapshotId, Number(insertId));
  // #3251 stage 2: a copy made in a cart is the cart's; any other copy keeps its source's purchase.
  await stampSnapshotPurchase(tx, gymId, 'plan_snapshots', Number(insertId), toSetId, fromSnapshotId);
  if (opts.link !== false) {
    await linkPlanSnapshotRow(tx, toSetId, Number(insertId));
  }
  await tx.query(
    // #2945: a beneficiary's own fee discount travels with its row.
    `INSERT INTO plan_snapshot_beneficiaries
       (gym_id, plan_snapshot_id, member_id, is_owner, fee_direct_adjustment_action, fee_direct_adjustment_value)
     SELECT gym_id, ?, member_id, is_owner, fee_direct_adjustment_action, fee_direct_adjustment_value
       FROM plan_snapshot_beneficiaries WHERE plan_snapshot_id = ?`,
    [insertId, fromSnapshotId]);
  // #3629 stage 3: a member's already-owned (zero-cost) line is part of the agreement and travels with it.
  for (const t of PLAN_TABLES) {
    const extra = t.extra ? `, ${t.extra}` : '';
    await tx.query(
      `INSERT INTO ${t.snapshot}
         (gym_id, plan_snapshot_id, product_id, quantity, item_name, item_type, unit_price, item_billing_frequency,
          currency, \`action\`, \`value\`, mandatory, unit_assignees, assigned_member_id, direct_adjustment_action, direct_adjustment_value, already_owned${extra})
       SELECT gym_id, ?, product_id, quantity, item_name, item_type, unit_price, item_billing_frequency,
              currency, \`action\`, \`value\`, mandatory, unit_assignees, assigned_member_id, direct_adjustment_action, direct_adjustment_value, already_owned${extra}
         FROM ${t.snapshot} WHERE plan_snapshot_id = ?`, [insertId, fromSnapshotId]);
  }
  // A lifecycle copy reuses its source's Promotion snapshots (the pointer above). Any other copy takes
  // its own, read from wherever the source's are held, since it may go on to change them.
  const { rows: promos } = opts.reusePromotions ? { rows: [] as any[] } : await tx.query<any>(
    `SELECT pps.id FROM plan_promotion_snapshots pps
      WHERE pps.plan_snapshot_id = ${promotionHolderSql('?')} ORDER BY pps.id`, [fromSnapshotId]);
  for (const promo of promos) {
    const { insertId: promoId } = await tx.query(
      `INSERT INTO plan_promotion_snapshots
         (gym_id, plan_snapshot_id, promotion_id, status, is_inherited, snapshot, applied_at, applied_by,
          consumed_at, revoked_at, created_by, snapshot_confirmed_at)
       SELECT gym_id, ?, promotion_id, status, 1, snapshot, applied_at, applied_by, consumed_at, revoked_at, created_by,
              snapshot_confirmed_at
         FROM plan_promotion_snapshots WHERE id = ?`, [insertId, promo.id]);
    for (const table of [
      'plan_promotion_session_product_snapshots', 'plan_promotion_oneoff_product_snapshots',
      'plan_promotion_periodical_product_snapshots',
    ]) {
      await tx.query(
        `INSERT INTO ${table}
           (gym_id, plan_promotion_snapshot_id, product_id, product_name, quantity, item_type,
            item_billing_frequency, unit_price, currency, \`action\`, \`value\`, requirement)
         SELECT gym_id, ?, product_id, product_name, quantity, item_type, item_billing_frequency,
                unit_price, currency, \`action\`, \`value\`, requirement
           FROM ${table} WHERE plan_promotion_snapshot_id = ?`, [promoId, promo.id]);
    }
  }
  return Number(insertId);
}

/**
 * #4403 — **Edit**: a complete, editable copy of the snapshot the caller names (`sourcePlanSnapshotId`) in
 * `destinationProductSetId`. The copy keeps the source's assignment (`anchor_plan_snapshot_id`), its
 * beneficiaries, lines, direct adjustments and Promotion applications, and records its source in
 * `copied_from_plan_snapshot_id`. Nothing is chosen for being the set's primary plan, and the source
 * snapshot and every other snapshot, plan or recurring Product the destination links are untouched.
 *
 * `link: false` leaves the junction to the caller (`ownPlanSnapshot()` re-points the link the source held,
 * so an edited plan keeps its place in the set); `reusePromotions` points the copy at the source's
 * Promotion snapshots instead of duplicating them (a lifecycle or price-only copy). Returns the copy's id.
 */
export async function editPlanSnapshotToProductSet(
  tx: Tx, gymId: string, sourcePlanSnapshotId: number, destinationProductSetId: number,
  opts: { link?: boolean; reusePromotions?: boolean } = {},
): Promise<number> {
  return copyPlanSnapshotToVersion(tx, gymId, sourcePlanSnapshotId, destinationProductSetId, {
    keepAssignment: true, link: opts.link, reusePromotions: opts.reusePromotions,
  });
}

/**
 * #4403 — **Link**: `destinationProductSetId` reuses the existing snapshot `planSnapshotId` unchanged — no
 * copy, nothing written on the snapshot — which is how a new Product Set version keeps a plan it does not
 * modify. The snapshot must be one of the gym's; the link is appended after the set's existing ones and
 * is idempotent.
 */
export async function linkPlanSnapshotToProductSet(
  tx: Tx, gymId: string, planSnapshotId: number, destinationProductSetId: number,
): Promise<void> {
  const { rows } = await tx.query<{ id: number }>(
    'SELECT id FROM plan_snapshots WHERE id = ? AND gym_id = ?', [planSnapshotId, gymId]);
  if (!rows[0]) throw new Error('Plan snapshot not found');
  await linkPlanSnapshotRow(tx, destinationProductSetId, planSnapshotId);
}

/**
 * #2125 stage 13 — "Add": the owner's active version A is merged into the Draft D that carries the
 * plan being added (D is in A's chain, so the schedules and the coverage are already shared).
 * Every plan of A (legacy-backed or native) becomes an inherited native snapshot of D, and A's
 * recurring Product lines and Product Promotions ride along, so activating D supersedes A without
 * losing anything A was billing. D's own plan stays what it is: the one being added.
 */
export async function mergeActiveVersionIntoDraft(
  tx: Tx, gymId: string, activeSetId: number, draftSetId: number,
  /** #2125 stage 20: plans being replaced — the assignments whose snapshots are not carried over. */
  opts: { excludeUserMembershipIds?: readonly number[] } = {},
): Promise<void> {
  const excluded = new Set((opts.excludeUserMembershipIds ?? []).map(Number));
  const { rows: plans } = await tx.query<any>(
    `SELECT s.id, s.anchor_plan_snapshot_id FROM product_set_plan_snapshots psj JOIN plan_snapshots s ON s.id = psj.plan_snapshot_id
      WHERE s.gym_id = ? AND psj.product_set_id = ? AND psj.entitlement_only = 0 ORDER BY psj.id`,
    [gymId, activeSetId]);
  for (const plan of plans) {
    if (plan.anchor_plan_snapshot_id != null && excluded.has(Number(plan.anchor_plan_snapshot_id))) continue;
    await editPlanSnapshotToProductSet(tx, gymId, Number(plan.id), draftSetId);
  }

  // #2126 stage 5c: the recurring lines and their snapshots are copied by their one writer.
  await copyRecurringLines(tx, gymId, activeSetId, draftSetId, { carryAssignee: false });
  await copyProductTargetApplications(tx, gymId, activeSetId, draftSetId);
  await syncPlanSnapshot(tx, gymId, draftSetId);
}
