import { copyPlanSnapshotNames, freezePlanSnapshotNames } from './plan-snapshot-names';
import { insertImplicitMandatoryPlanLines } from './implicit-mandatory-plan-lines';
import { stampAssignmentId } from './plan-assignment-sync';
import { stampSnapshotPurchase } from './purchases';
import type { Tx } from '../infra/db';
import { allocatePlanSchedule } from './product-set-configuration';
import { copyProductTargetApplications } from './product-set-bridge';
import { syncPlanSnapshot } from './plan-snapshot-sync';
import { copyRecurringLines } from './recurring-line-writer';
import type { CadenceUnit } from '../domain/scheduleAllocation';
import { toPlanDurationRepeats } from '../domain/planDuration';
import { toPlanMemberLimit } from '../domain/planBeneficiaries';
import { promotionHolderSql } from './plan-snapshot-lines';
import { toMembershipFeeScope } from '../domain/membershipFeeScope';
import { effectiveSessionFrequencySql } from '../domain/sessionBenefitFrequency';

// #3306: a Session Product that decides its renewal Frequency decides the copy's too.
const SESSION_FREQUENCY_COPY_SQL = effectiveSessionFrequencySql('gc.billing_frequency', 'b.frequency');

/**
 * #2125 stage 9 — a ProductSet version holding **more than one** Membership Plan: a plan beyond the
 * first is written straight into the plan snapshot tables (`addPlanSnapshotToVersion()`) and every
 * plan rides onto each successor version as an inherited copy (`copyPlanSnapshotToVersion()`).
 *
 * Oscar's rule for its calendar: everything with the same periodicity bills on the same day, so the
 * plan joins the schedule of its cadence when that schedule is on the cadence's calendar
 * (`allocatePlanSchedule()`, #3280); the engine prorates the stretch
 * from its start to that schedule's next date (`SimulationAssignment.alignTo`, stage 8).
 */

const ITEM_NAME_EXPR = "COALESCE(gc.name, ct.name, CONCAT('Product #', gc.id))";
const ITEM_TYPE_EXPR = "COALESCE(gc.type, 'other')";

const PLAN_TABLES = [
  { category: 'session', plan: 'membership_plan_session', snapshot: 'plan_session_snapshots', extra: 'frequency' },
  { category: 'oneoff', plan: 'membership_plan_oneoff', snapshot: 'plan_oneoff_snapshots', extra: null },
  { category: 'periodical', plan: 'membership_plan_periodical', snapshot: 'plan_periodical_snapshots', extra: 'schedule_id' },
] as const;

export async function addPlanSnapshotToVersion(tx: Tx, input: {
  gymId: string; productSetId: number; memberId: number; membershipPlanId: number;
  membershipFeePrice: number | null; startsAt: string; actor?: string | null;
  declinedBenefits?: Array<{ section: string; product_id: number }>;
}): Promise<number> {
  const { gymId, productSetId, membershipPlanId } = input;
  const { rows: setRows } = await tx.query<any>(
    'SELECT status FROM product_sets WHERE id = ? AND gym_id = ?', [productSetId, gymId]);
  if (!setRows[0]) throw new Error('ProductSet not found');

  const { rows: planRows } = await tx.query<any>(
    `SELECT p.free_periods, p.paid_periods, p.bonus_periods, p.pay_beforehand_periods, p.membership_fee_scope,
            p.member_limit, bp.recurring_billing_interval, bp.recurring_billing_unit, bp.auto_renew
       FROM membership_plans p
       LEFT JOIN billing_policies bp ON bp.membership_plan_id = p.id AND bp.gym_id = p.gym_id
      WHERE p.id = ? AND p.gym_id = ?`, [membershipPlanId, gymId]);
  const plan = planRows[0];
  if (!plan) throw new Error('Membership Plan not found');

  // #3280: the plan bills on its own cadence's calendar (`allocatePlanSchedule()`): it joins a
  // schedule of its periodicity only when that schedule is on that calendar, never another plan's
  // off-calendar one.
  let scheduleId: number | null = null;
  if (plan.recurring_billing_interval != null && plan.recurring_billing_unit != null) {
    scheduleId = await allocatePlanSchedule(tx, {
      gymId, productSetId, startsAt: input.startsAt,
      cadence: { interval: Number(plan.recurring_billing_interval), unit: plan.recurring_billing_unit as CadenceUnit },
    });
  }

  const { insertId } = await tx.query(
    `INSERT INTO plan_snapshots
       (gym_id, member_id, membership_plan_id, status, starts_at, schedule_id,
        membership_fee_price, free_periods, paid_periods, bonus_periods, pay_beforehand_periods,
        auto_renew, ends_after_cycle, recurring_billing_interval, recurring_billing_unit, membership_fee_scope, member_limit, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [gymId, input.memberId, membershipPlanId, setRows[0].status, input.startsAt, scheduleId,
      input.membershipFeePrice ?? null, plan.free_periods ?? null, plan.paid_periods ?? null,
      plan.bonus_periods ?? null, plan.pay_beforehand_periods ?? null,
      toPlanDurationRepeats(plan.auto_renew ?? false) ? 1 : 0,
      // #3726 — a snapshot frozen from a Plan that does not renew ends after one cycle.
      plan.recurring_billing_interval != null && !toPlanDurationRepeats(plan.auto_renew ?? false) ? 1 : 0,
      plan.recurring_billing_interval ?? null, plan.recurring_billing_unit ?? null,
      // #2834 — the Plan's Membership Fee scope, frozen: a later edit of the Plan moves nothing.
      toMembershipFeeScope(plan.membership_fee_scope),
      // #2879 stage 2 — the Plan's Members per Membership, frozen.
      toPlanMemberLimit(plan.member_limit), input.actor ?? null]);

  // M6b-1: a plan added to a Product Set is a new logical assignment, anchored on this snapshot.
  await stampAssignmentId(tx, gymId, Number(insertId));
  // #3985: the Plan's Name and Description, in every language, frozen with it.
  await freezePlanSnapshotNames(tx, gymId, Number(insertId), membershipPlanId);
  // #3251 stage 2: the plan was added in the set's cart.
  await stampSnapshotPurchase(tx, gymId, 'plan_snapshots', Number(insertId), productSetId);
  await tx.query('INSERT IGNORE INTO product_set_plan_snapshots (product_set_id, plan_snapshot_id) VALUES (?, ?)', [productSetId, insertId]);
  await tx.query(
    'INSERT INTO plan_snapshot_beneficiaries (gym_id, plan_snapshot_id, member_id, is_owner) VALUES (?, ?, ?, 1)',
    [gymId, insertId, input.memberId]);

  for (const t of PLAN_TABLES) {
    const declined = (input.declinedBenefits ?? []).filter((d) => d.section === t.category).map((d) => d.product_id);
    const declinedClause = declined.length > 0 ? `AND b.product_id NOT IN (${declined.map(() => '?').join(',')})` : '';
    const sessionFrequency = t.category === 'session';
    await tx.query(
      `INSERT INTO ${t.snapshot}
         (gym_id, plan_snapshot_id, product_id, quantity, item_name, item_type, item_billing_frequency,
          unit_price, currency, \`action\`, \`value\`, mandatory, direct_discount_percent,
          direct_adjustment_action, direct_adjustment_value${sessionFrequency ? ', frequency' : ''})
       SELECT ?, ?, b.product_id, b.quantity, ${ITEM_NAME_EXPR}, ${ITEM_TYPE_EXPR},
              gc.billing_frequency, COALESCE(gc.amount, 0), gc.currency, b.\`action\`, b.\`value\`, b.mandatory,
              b.direct_discount_percent, b.direct_adjustment_action, b.direct_adjustment_value${sessionFrequency ? `, ${SESSION_FREQUENCY_COPY_SQL}` : ''}
         FROM ${t.plan} b
         JOIN products gc ON gc.id = b.product_id
         LEFT JOIN charge_types ct ON ct.id = gc.charge_type_id
        WHERE b.membership_plan_id = ? AND b.gym_id = ? ${declinedClause}`,
      [gymId, insertId, membershipPlanId, gymId, ...declined]);
  }
  // #3618: the Products the Plan presents implicitly (#893 mandatory ones with no stored row) too.
  await insertImplicitMandatoryPlanLines(tx, { gymId, planSnapshotId: Number(insertId), membershipPlanId });
  return Number(insertId);
}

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
    await tx.query('INSERT IGNORE INTO product_set_plan_snapshots (product_set_id, plan_snapshot_id) VALUES (?, ?)', [toSetId, insertId]);
  }
  await tx.query(
    // #2945: a beneficiary's own fee discount travels with its row.
    `INSERT INTO plan_snapshot_beneficiaries
       (gym_id, plan_snapshot_id, member_id, is_owner, fee_direct_discount_percent, fee_direct_adjustment_action, fee_direct_adjustment_value)
     SELECT gym_id, ?, member_id, is_owner, fee_direct_discount_percent, fee_direct_adjustment_action, fee_direct_adjustment_value
       FROM plan_snapshot_beneficiaries WHERE plan_snapshot_id = ?`,
    [insertId, fromSnapshotId]);
  // #3629 stage 3: a member's already-owned (zero-cost) line is part of the agreement and travels with it.
  for (const t of PLAN_TABLES) {
    const extra = t.extra ? `, ${t.extra}` : '';
    await tx.query(
      `INSERT INTO ${t.snapshot}
         (gym_id, plan_snapshot_id, product_id, quantity, item_name, item_type, unit_price, item_billing_frequency,
          currency, \`action\`, \`value\`, mandatory, unit_assignees, assigned_member_id, direct_discount_percent, direct_adjustment_action, direct_adjustment_value, already_owned${extra})
       SELECT gym_id, ?, product_id, quantity, item_name, item_type, unit_price, item_billing_frequency,
              currency, \`action\`, \`value\`, mandatory, unit_assignees, assigned_member_id, direct_discount_percent, direct_adjustment_action, direct_adjustment_value, already_owned${extra}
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
    await copyPlanSnapshotToVersion(tx, gymId, Number(plan.id), draftSetId);
  }

  // #2126 stage 5c: the recurring lines and their snapshots are copied by their one writer.
  await copyRecurringLines(tx, gymId, activeSetId, draftSetId, { carryAssignee: false });
  await copyProductTargetApplications(tx, gymId, activeSetId, draftSetId);
  await syncPlanSnapshot(tx, gymId, draftSetId);
}
