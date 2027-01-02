import { carryChosenMethods, chosenMethodsOfFutureEvents, type ChosenMethod } from './billing-event-method-carry';
import { methodForNewEvent } from './billing-event-method-default';
import { recordPaymentAttempt } from './payment-attempt';
import { confirmationStage, logStageRefusal } from '../infra/cartConfirmation';
import { obligationKey } from '../domain/initialPaymentWaiver';
import { settleObligations, type SettledObligation } from '../domain/futureStart';
import { freezePlanSnapshotNames } from './plan-snapshot-names';
import {
  adjustmentInStoredBasis, directAdjustmentPercent, planLineAdjustmentColumnsSql, planLineAdjustmentFromRow, toDirectAdjustment,
} from '../domain/lineDirectAdjustment';
import { writeEventLines } from './billing-event-lines-writer';
import { commitPendingCancellations } from './plan-pending-cancellation';
import { commitPendingReactivations } from './plan-pending-reactivation';
import { commitPendingImmediateCancellations } from './plan-pending-immediate-cancellation';
import { stampAssignmentId } from './plan-assignment-sync';
import { stampSnapshotPurchase } from './purchases';
import type { ItemOrigin } from '../domain/itemOrigin';
import { db, Tx } from '../infra/db';
import { SYSTEM_ACTOR } from '../domain/auditActor';
import { toPersonalFeeBenefit } from '../domain/personalFeeBenefit';
import { toPlanDuration, toPlanDurationCadence, toPlanDurationRepeats } from '../domain/planDuration';
import { toProductBenefit } from '../domain/productBenefitActions';
import { alignsToFourWeekGrid, effectiveSessionFrequencySql, isRenewingSessionFrequency, toSessionBenefitFrequency } from '../domain/sessionBenefitFrequency';
import {
  BillingUnit, ProductFrequency, SimulationAssignment, SimulationLine, SimulationPlanBenefit,
  SimulationService, computeBillingSimulation,
} from '../domain/billingSimulation';
import { ProductBenefitCategory, planBenefitTableForCategory } from '../domain/productClassification';
import { insertImplicitMandatoryPlanLines } from './implicit-mandatory-plan-lines';
import { BillingEventLineRow, linesMatchTotal, linesTotal, lineFromSimulation, lineSource } from '../domain/billingEventLines';
import { calendarAnchorOnOrBefore } from '../domain/calendarSchedule';
import { findScheduleWithIdentity } from '../domain/scheduleConsolidation';
import { scheduleOwnerOfSetSql } from '../domain/scheduleOwner';
import {
  nextWindowCycles, obligationState, primaryScheduleIndex, selectGlobalWindow, unpaidCheckoutSql, type ObligationHolder,
} from '../domain/billingWindow';
import {
  PLAN_SCHEDULE_KEY, allocateSchedule, billsOnOwnCalendar, cadenceForFrequency, sameCadence,
  type Cadence, type CadenceUnit, type ExistingSchedule,
} from '../domain/scheduleAllocation';
import { loadPromotionApplicationsForSets } from './user-memberships';
import { loadPlanPromotionGrantSnapshots, loadPromotionGrantSnapshots } from './assigned-plan-snapshot';
import { activate, MoveOutcome } from './product-sets';
import { projectActiveProductSet } from './product-set-projection';
import { syncPlanSnapshot } from './plan-snapshot-sync';
import { PLAN_LINE_TABLE, planSnapshotIdsOfSet, setPlansEndAtSql } from './plan-snapshot-lines';
import { loadPlanSnapshotInheritance, loadPlanSnapshotScheduleKeys, loadProductSetSimulationAssignments } from './plan-snapshot-assignments';
import { productSetHistoryIds } from './product-set-history';
import { insertRecurringLine, ownRecurringLine, updateRecurringLine } from './recurring-line-writer';
import { advanceBillingDate } from '../domain/billingDate';
import { linkCancellingPlans } from './entitlement-plan-links';
import { membershipFeeUnitsSql, toMembershipFeeScope } from '../domain/membershipFeeScope';
import { feeMemberDiscountsSql, parseFeeMemberDiscounts } from '../domain/feeMemberDiscounts';
import { toPlanMemberLimit } from '../domain/planBeneficiaries';
import { scheduledEventNameFor } from './billing-event-name';
import { recordBillingEventCreatedAudit, withBillingEventAudit } from './billing-event-audit';
import { onScheduleSql } from '../domain/billingEventPersistedStatus';
import {
  FOUR_WEEK_GRID_CADENCE, SessionScheduleCandidate, fourWeekGridScheduleKey, isFourWeekCadence, sessionLineScheduleKey,
} from '../domain/sessionAllowanceSchedule';
import { planNameSql } from '../domain/planDisplayName';
import { productItemNameSql } from '../domain/productDisplayName';
import { payerForNewEvent } from './payer-resolution';

// #3306: a Session Product that decides its renewal Frequency decides the copy's too.
const SESSION_FREQUENCY_COPY_SQL = effectiveSessionFrequencySql('gc.billing_frequency', 'b.frequency');

/**
 * #1325 PR 2b — a ProductSet version's configuration, the engine's input built
 * from it, and the persisted Scheduled Billing Events generated from that input.
 *
 * Nothing here prices anything: the loader hands the existing
 * `computeBillingSimulation()` the same `SimulationAssignment` shape the
 * assignment-keyed loader does, and the events and lines persisted are that
 * engine's own output. The only difference is *ownership*: every row read is the
 * version's own (`product_set_id`), so an earlier version is never read through
 * a later one and a catalogue edit moves nothing already frozen.
 *
 * The live nightly run does not call any of this yet (2c).
 */

const CATEGORIES: ProductBenefitCategory[] = ['session', 'oneoff', 'periodical'];

const ITEM_NAME_EXPR = productItemNameSql();
const ITEM_TYPE_EXPR = "COALESCE(gc.type, 'other')";

const toDateOnly = (v: unknown): string =>
  v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10);

/* ── Schedules ───────────────────────────────────────────────────────────── */

/**
 * The schedule `(root, key)`, created on first use and **never re-anchored**:
 * schedule identity is stable across the versions of a chain, so a new version
 * finds the row its predecessor made and keeps billing on the same dates.
 *
 * #2125 M5c — a new schedule is anchored on its cadence's billing calendar (the
 * 1st of the month, the 4-week grid, Mondays; a yearly one on its own date),
 * the grid date on or before `anchorDate`: a start between two grid dates pays a
 * prorated first stretch and then bills on the grid (`alignTo`).
 */
export async function ensureSchedule(tx: Tx, input: {
  /** The Product Set the schedule is opened for (any of the owner's; recorded as its opener). */
  gymId: string; productSetId: number; key: string; anchorDate: string;
  cadenceInterval: number; cadenceUnit: string;
}): Promise<number> {
  const cadence = { interval: input.cadenceInterval, unit: input.cadenceUnit };
  const anchor = calendarAnchorOnOrBefore(cadence, input.anchorDate);
  // #2125 M5c-3 — the key is the owner's (`UNIQUE (owner_member_id, schedule_key)`).
  // A schedule another (necessarily finished) chain of the owner opened under this
  // key is reused when it is the same schedule; when it is not (another cadence,
  // or another yearly anniversary) it is re-keyed out of the way, untouched, and
  // this chain opens its own. A mismatch inside the same chain keeps today's
  // behaviour: the chain's schedule is returned as it is. #2125 M5d-2: "the same
  // chain" is a schedule this Product Set or one of its predecessors opened
  // (`previous_product_set_id`, `productSetHistoryIds()`).
  const { rows: found } = await tx.query<any>(
    `SELECT id, opened_by_product_set_id, schedule_key, anchor_date, cadence_interval, cadence_unit
       FROM product_set_schedules WHERE ${scheduleOwnerOfSetSql()} AND schedule_key = ? FOR UPDATE`,
    [input.productSetId, input.key]);
  const existing = found[0];
  if (existing) {
    const sameChain = existing.opened_by_product_set_id != null
      && (await productSetHistoryIds(tx, input.gymId, input.productSetId)).includes(Number(existing.opened_by_product_set_id));
    const same = findScheduleWithIdentity([{
      id: Number(existing.id), key: String(existing.schedule_key), anchorDate: toDateOnly(existing.anchor_date),
      cadence: { interval: Number(existing.cadence_interval), unit: String(existing.cadence_unit) },
    }], { cadence, anchorDate: anchor });
    if (sameChain || same) return Number(existing.id);
    await tx.query('UPDATE product_set_schedules SET schedule_key = ? WHERE id = ?',
      [`${input.key}-${existing.id}`.slice(0, 40), existing.id]);
  }
  const { insertId } = await tx.query(
    `INSERT INTO product_set_schedules
       (gym_id, opened_by_product_set_id, owner_member_id, schedule_key, anchor_date, cadence_interval, cadence_unit)
     SELECT ?, ?, ps.owner_member_id, ?, ?, ?, ? FROM product_sets ps WHERE ps.id = ?`,
    [input.gymId, input.productSetId, input.key, anchor, input.cadenceInterval, input.cadenceUnit,
      input.productSetId],
  );
  return Number(insertId);
}

/**
 * #3280 — the schedule a Membership Plan newly added to a version bills on: the calendar of the
 * plan's **own** cadence (monthly on the 1st, the 4-week grid, Mondays, a yearly plan on its own
 * anniversary), never another plan's off-calendar schedule the owner happens to hold with the same
 * cadence (a plan opened on the 7th before #2125 M5c). The owner's `plan` schedule, or any other of
 * theirs, is joined only when it bills on that calendar (`billsOnOwnCalendar()`); otherwise a
 * schedule of its own is opened on the grid, and the engine prorates the first stretch to the next
 * grid date (`alignTo`). An owner with no `plan` schedule yet gets one under that key (adopting an
 * on-calendar schedule of the cadence, e.g. a recurring Product bought first). Nothing existing is
 * moved, re-anchored or deleted.
 */
export async function allocatePlanSchedule(tx: Tx, input: {
  gymId: string; productSetId: number; startsAt: string; cadence: Cadence;
}): Promise<number> {
  const { rows } = await tx.query<any>(
    `SELECT id, schedule_key, anchor_date, cadence_interval, cadence_unit, opened_by_product_set_id
       FROM product_set_schedules WHERE ${scheduleOwnerOfSetSql()} ORDER BY id FOR UPDATE`, [input.productSetId]);
  const schedules: ExistingSchedule[] = rows.map((r: any) => ({
    id: Number(r.id), key: String(r.schedule_key), anchorDate: toDateOnly(r.anchor_date),
    cadence: { interval: Number(r.cadence_interval), unit: r.cadence_unit },
  }));
  const ensure = (key: string, anchorDate: string) => ensureSchedule(tx, {
    gymId: input.gymId, productSetId: input.productSetId, key, anchorDate,
    cadenceInterval: input.cadence.interval, cadenceUnit: input.cadence.unit,
  });
  const planRow = rows.find((r: any) => String(r.schedule_key) === PLAN_SCHEDULE_KEY);
  const planOfThisChain = planRow != null && planRow.opened_by_product_set_id != null
    && (await productSetHistoryIds(tx, input.gymId, input.productSetId)).includes(Number(planRow.opened_by_product_set_id));
  if (planRow && !planOfThisChain) {
    // A finished chain's `plan` schedule: `ensureSchedule()` decides whether it is the same schedule
    // (and re-keys it out of the way when not). An off-calendar one is never the same as this plan's.
    const plan = schedules.find((s) => s.key === PLAN_SCHEDULE_KEY)!;
    if (!billsOnOwnCalendar(plan, input.cadence, input.startsAt)) {
      await tx.query('UPDATE product_set_schedules SET schedule_key = ? WHERE id = ?',
        [`${PLAN_SCHEDULE_KEY}-${plan.id}`.slice(0, 40), plan.id]);
    }
    return ensure(PLAN_SCHEDULE_KEY, input.startsAt);
  }
  if (!planRow) {
    const onCalendar = schedules.find((s) => billsOnOwnCalendar(s, input.cadence, input.startsAt));
    if (onCalendar?.id != null) {
      await tx.query('UPDATE product_set_schedules SET schedule_key = ? WHERE id = ?', [PLAN_SCHEDULE_KEY, onCalendar.id]);
      return onCalendar.id;
    }
    return ensure(PLAN_SCHEDULE_KEY, input.startsAt);
  }
  const allocation = allocateSchedule({
    cadence: input.cadence, purchaseDate: input.startsAt, schedules, ownCalendar: true,
  });
  if (allocation.kind === 'new') return ensure(allocation.key, allocation.anchorDate);
  const joined = schedules.find((s) => s.key === allocation.key)!;
  // #4881 stage 4: a schedule this very set opened has billed nothing yet, so a plan that starts before its
  // anchor takes the anchor back to its own grid date. Otherwise the plan would find no date to be prorated
  // to and owe a whole period, only because a plan that starts later was added to the cart first.
  const opener = rows.find((r: any) => Number(r.id) === joined.id)?.opened_by_product_set_id;
  if (opener != null && Number(opener) === input.productSetId && input.startsAt < joined.anchorDate) {
    await tx.query('UPDATE product_set_schedules SET anchor_date = ? WHERE id = ?',
      [calendarAnchorOnOrBefore(input.cadence, input.startsAt), joined.id]);
  }
  return joined.id!;
}

/* ── Writing a version's configuration ───────────────────────────────────── */

/**
 * #4403 — **Add**: the one operation that puts a Membership Plan into a Product Set. It always
 * creates a new, independent plan snapshot for that plan (fee, Billing & Duration, auto renew, the
 * plan's schedule on its own cadence's calendar, its included Products, the owner as beneficiary) and
 * links it to `productSetId`, whether the set was just created or already holds plans (an In Cart set).
 * It never looks for the set's primary plan and never updates an existing snapshot, so adding a plan
 * cannot re-freeze or move another plan of the set: the first plan of a set and a plan added beside
 * others are written by the same statements and carry the same information. The other two operations
 * are `editPlanSnapshotToProductSet()` (a copy of a named snapshot) and `linkPlanSnapshotToProductSet()`
 * (an unchanged snapshot reused), in `plan-snapshot-add.ts`. Returns the new snapshot's id.
 */
export async function addPlanSnapshotToProductSet(tx: Tx, input: {
  gymId: string;
  productSetId: number;
  membershipPlanId: number;
  membershipFeePrice: number | null;
  startsAt: string;
  /** The plan's end date; `null` (open-ended) when the caller does not say. */
  endsAt?: string | null;
  declinedBenefits?: Array<{ section: string; product_id: number }>;
  /** #1883 — who added the plan; NULL (unknown) when the caller does not say. */
  origin?: ItemOrigin | null;
  /** Who added the plan; the set's own creator when the caller does not say. */
  actor?: string | null;
  /** The snapshot's member; always the set's owner (kept for the callers that name it). */
  memberId?: number;
}): Promise<number> {
  const { gymId, productSetId, membershipPlanId } = input;
  const { rows: setInfo } = await tx.query<any>(
    'SELECT owner_member_id, status, created_by FROM product_sets WHERE id = ? AND gym_id = ?',
    [productSetId, gymId]);
  const set = setInfo[0];
  if (!set) throw new Error('ProductSet not found');

  const { rows: planRows } = await tx.query(
    `SELECT p.free_periods, p.paid_periods, p.bonus_periods, p.pay_beforehand_periods, p.membership_fee_scope,
            p.member_limit, bp.recurring_billing_interval, bp.recurring_billing_unit, bp.auto_renew
       FROM membership_plans p
       LEFT JOIN billing_policies bp ON bp.membership_plan_id = p.id AND bp.gym_id = p.gym_id
      WHERE p.id = ? AND p.gym_id = ?`,
    [membershipPlanId, gymId],
  );
  const plan = planRows[0];
  if (!plan) throw new Error('Membership Plan not found');

  // #3280: the plan bills on its own cadence's calendar (`allocatePlanSchedule()`): it joins a
  // schedule of its periodicity only when that schedule is on that calendar, never another plan's
  // off-calendar one.
  let scheduleId: number | null = null;
  if (plan.recurring_billing_interval != null && plan.recurring_billing_unit != null) {
    scheduleId = await allocatePlanSchedule(tx, {
      gymId, productSetId, startsAt: input.startsAt,
      cadence: { interval: Number(plan.recurring_billing_interval), unit: String(plan.recurring_billing_unit) as CadenceUnit },
    });
  }

  const repeats = toPlanDurationRepeats(plan.auto_renew ?? false);
  const { insertId } = await tx.query(
    `INSERT INTO plan_snapshots
       (gym_id, member_id, membership_plan_id, status, starts_at, ends_at,
        schedule_id, membership_fee_price, free_periods, paid_periods, bonus_periods, pay_beforehand_periods,
        auto_renew, ends_after_cycle, recurring_billing_interval, recurring_billing_unit, origin, membership_fee_scope,
        member_limit, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [gymId, Number(set.owner_member_id), membershipPlanId, set.status, input.startsAt, input.endsAt ?? null,
      scheduleId, input.membershipFeePrice ?? null,
      plan.free_periods ?? null, plan.paid_periods ?? null, plan.bonus_periods ?? null,
      plan.pay_beforehand_periods ?? null,
      repeats ? 1 : 0,
      // #3726 — a snapshot frozen from a Plan that does not renew ends after one cycle.
      plan.recurring_billing_interval != null && !repeats ? 1 : 0,
      plan.recurring_billing_interval ?? null, plan.recurring_billing_unit ?? null,
      input.origin ?? null,
      // #2834 — the Plan's Membership Fee scope, frozen onto the snapshot.
      toMembershipFeeScope(plan.membership_fee_scope),
      // #2879 stage 2 — the Plan's Members per Membership, frozen: staff may change it on a Draft.
      toPlanMemberLimit(plan.member_limit),
      input.actor ?? set.created_by ?? null]);
  const snapshotId = Number(insertId);
  await linkPlanSnapshotRow(tx, productSetId, snapshotId);
  // #2125 N2: a new snapshot names no assignment until one is opened on it (`openAssignmentOnSet()`).
  await stampAssignmentId(tx, gymId, snapshotId);
  // #3985: the Plan's Name and Description, in every language, frozen with it.
  await freezePlanSnapshotNames(tx, gymId, snapshotId, membershipPlanId);
  // #3251 stage 2: the plan is added in the set's cart (none for a version that is not a checkout).
  await stampSnapshotPurchase(tx, gymId, 'plan_snapshots', snapshotId, productSetId);
  await tx.query(
    'INSERT INTO plan_snapshot_beneficiaries (gym_id, plan_snapshot_id, member_id, is_owner) VALUES (?, ?, ?, 1)',
    [gymId, snapshotId, Number(set.owner_member_id)]);
  // Coverage and Promotion applications follow the version.
  await syncPlanSnapshot(tx, gymId, productSetId);
  for (const category of CATEGORIES) {
    const target = PLAN_LINE_TABLE[category];
    const source = planBenefitTableForCategory(category);
    const sessionFrequency = category === 'session';
    const declined = (input.declinedBenefits ?? [])
      .filter((d) => d.section === category).map((d) => d.product_id);
    const declinedClause = declined.length > 0
      ? `AND b.product_id NOT IN (${declined.map(() => '?').join(',')})` : '';
    // A recurring line is given its schedule by `allocateItemSchedules()` below: one on the plan's own
    // cadence joins the plan's schedule, any other cadence its own.
    await tx.query(
      `INSERT INTO ${target}
         (gym_id, plan_snapshot_id, product_id, quantity,
          item_name, item_type, item_billing_frequency, unit_price, currency, \`action\`, \`value\`,
          mandatory, direct_adjustment_action, direct_adjustment_value${sessionFrequency ? ', frequency' : ''})
       SELECT ?, ?, b.product_id, b.quantity,
              ${ITEM_NAME_EXPR}, ${ITEM_TYPE_EXPR},
              gc.billing_frequency, COALESCE(gc.amount, 0), gc.currency,
              b.\`action\`, b.\`value\`, b.mandatory,
              b.direct_adjustment_action, b.direct_adjustment_value${sessionFrequency ? `, ${SESSION_FREQUENCY_COPY_SQL}` : ''}
         FROM ${source} b
         JOIN products gc ON gc.id = b.product_id
         LEFT JOIN charge_types ct ON ct.id = gc.charge_type_id
        WHERE b.membership_plan_id = ? AND b.gym_id = ? ${declinedClause}`,
      [gymId, snapshotId, membershipPlanId, gymId, ...declined],
    );
  }
  // #3618: the Products the Plan presents implicitly (#893 mandatory ones with no stored row) too.
  await insertImplicitMandatoryPlanLines(tx, { gymId, planSnapshotId: snapshotId, membershipPlanId });
  await allocateItemSchedules(tx, gymId, productSetId);
  await syncPlanSnapshot(tx, gymId, productSetId);
  return snapshotId;
}

/**
 * The one statement that links a plan snapshot to a Product Set (appended after its existing links,
 * so the set's first link stays its primary plan). Idempotent: a link that exists is left as it is.
 */
export async function linkPlanSnapshotRow(
  tx: Tx, productSetId: number, planSnapshotId: number, opts: { entitlementOnly?: boolean } = {},
): Promise<void> {
  await tx.query(
    'INSERT IGNORE INTO product_set_plan_snapshots (product_set_id, plan_snapshot_id, entitlement_only) VALUES (?, ?, ?)',
    [productSetId, planSnapshotId, opts.entitlementOnly === true ? 1 : 0]);
}


/**
 * Gives every recurring item of a version a schedule (Q8, one rule): an item on
 * the plan's cadence joins the `plan` schedule, one matching another item's
 * cadence joins that schedule, anything else opens an independent schedule
 * anchored on its own start. Items that already have one are left alone, so
 * running it twice — or after a version is cloned — changes nothing.
 */
export async function allocateItemSchedules(tx: Tx, gymId: string, productSetId: number): Promise<void> {
  const { rows: setRows } = await tx.query<any>(
    'SELECT starts_at FROM product_sets WHERE id = ? AND gym_id = ?', [productSetId, gymId]);
  if (!setRows[0]) return;
  const setStart = toDateOnly(setRows[0].starts_at);

  const { rows: sched } = await tx.query<any>(
    `SELECT id, schedule_key, anchor_date, cadence_interval, cadence_unit
       FROM product_set_schedules WHERE ${scheduleOwnerOfSetSql()} ORDER BY id`, [productSetId]);
  const schedules: ExistingSchedule[] = sched.map((r: any) => ({
    id: Number(r.id), key: String(r.schedule_key), anchorDate: toDateOnly(r.anchor_date),
    cadence: { interval: Number(r.cadence_interval), unit: r.cadence_unit },
  }));

  const allocate = async (
    candidates: Array<{ id: number; frequency: string | null; startsAt: unknown; planScheduleId?: number | null }>,
    table: 'plan_periodical_snapshots' | 'product_periodical_snapshots',
  ) => {
    for (const row of candidates) {
      const cadence = cadenceForFrequency(row.frequency as any);
      if (!cadence) continue;
      const purchaseDate = row.startsAt ? toDateOnly(row.startsAt) : setStart;
      // #3280 — a plan's included Product on the plan's own cadence bills on its plan's schedule
      // (the one the plan snapshot is linked to, not whichever plan holds the `plan` key).
      const planSchedule = row.planScheduleId != null
        ? schedules.find((s) => s.id === row.planScheduleId) : undefined;
      if (planSchedule && sameCadence(planSchedule.cadence, cadence)) {
        await tx.query(`UPDATE ${table} SET schedule_id = ? WHERE id = ? AND gym_id = ?`, [planSchedule.id, row.id, gymId]);
        continue;
      }
      // #3165 stage 2 / #3280 — any other recurring line (an ad-hoc Product, or a plan's included
      // Product on another cadence than its plan's) follows its own frequency calendar: it joins an
      // existing schedule only when that schedule bills on that calendar, else it opens its own.
      const allocation = allocateSchedule({
        cadence, purchaseDate, schedules,
        ownCalendar: table === 'product_periodical_snapshots' || row.planScheduleId !== undefined,
      });
      let scheduleId: number | null = null;
      if (allocation.kind === 'new') {
        scheduleId = await ensureSchedule(tx, {
          gymId, productSetId, key: allocation.key, anchorDate: allocation.anchorDate,
          cadenceInterval: cadence.interval, cadenceUnit: cadence.unit,
        });
        schedules.push({ id: scheduleId, key: allocation.key, anchorDate: allocation.anchorDate, cadence });
      } else {
        scheduleId = schedules.find((s) => s.key === allocation.key)?.id ?? null;
      }
      if (scheduleId != null) {
        if (table === 'product_periodical_snapshots') {
          // #2126 stage 5c-2c: a line another Product Set links is copied for this one before it is written.
          const lineId = await ownRecurringLine(tx, gymId, productSetId, row.id);
          if (lineId != null) await updateRecurringLine(tx, gymId, lineId, { schedule_id: scheduleId });
        } else {
          await tx.query(`UPDATE ${table} SET schedule_id = ? WHERE id = ? AND gym_id = ?`, [scheduleId, row.id, gymId]);
        }
      }
    }
  };

  // A plan's periodical lines hang off its snapshot; every plan of the version is allocated.
  const { rows: planLines } = await tx.query<any>(
    `SELECT l.id, l.item_billing_frequency, ps.schedule_id AS plan_schedule_id, ps.starts_at AS plan_starts_at
       FROM plan_periodical_snapshots l
       JOIN plan_snapshots ps ON ps.id = l.plan_snapshot_id
      WHERE l.gym_id = ? AND l.schedule_id IS NULL
        AND l.plan_snapshot_id IN (SELECT plan_snapshot_id FROM product_set_plan_snapshots WHERE product_set_id = ? AND entitlement_only = 0)
      ORDER BY l.id`,
    [gymId, productSetId]);
  await allocate(planLines.map((r: any) => ({
    id: Number(r.id), frequency: r.item_billing_frequency, startsAt: r.plan_starts_at,
    planScheduleId: r.plan_schedule_id != null ? Number(r.plan_schedule_id) : null,
  })), 'plan_periodical_snapshots');

  // #4132 — a plan's Session Benefit renewing every 4 weeks on the gym's grid (#3687) bills on a
  // 4-week schedule anchored on that grid. A plan billed every 4 weeks already has one (its own); any
  // other plan joins an existing grid schedule of the owner, else one is opened. The line itself
  // stores no schedule: the planner finds it by its cadence and grid (`sessionLineScheduleKey()`).
  const { rows: gridSessions } = await tx.query<any>(
    `SELECT l.frequency, ps.starts_at, ps.recurring_billing_interval, ps.recurring_billing_unit
       FROM plan_session_snapshots l
       JOIN plan_snapshots ps ON ps.id = l.plan_snapshot_id
      WHERE l.gym_id = ? AND l.frequency = 'four_weeks'
        AND l.plan_snapshot_id IN (SELECT plan_snapshot_id FROM product_set_plan_snapshots WHERE product_set_id = ? AND entitlement_only = 0)`,
    [gymId, productSetId]);
  for (const r of gridSessions as any[]) {
    const startsAt = r.starts_at ? toDateOnly(r.starts_at) : setStart;
    if (!alignsToFourWeekGrid(startsAt, 'four_weeks')) continue;
    if (isFourWeekCadence(r.recurring_billing_interval, r.recurring_billing_unit)) continue;
    if (fourWeekGridScheduleKey(schedules) != null) continue;
    const allocation = allocateSchedule({ cadence: FOUR_WEEK_GRID_CADENCE, purchaseDate: startsAt, schedules, ownCalendar: true });
    if (allocation.kind !== 'new') continue;
    const scheduleId = await ensureSchedule(tx, {
      gymId, productSetId, key: allocation.key, anchorDate: allocation.anchorDate,
      cadenceInterval: FOUR_WEEK_GRID_CADENCE.interval, cadenceUnit: FOUR_WEEK_GRID_CADENCE.unit,
    });
    schedules.push({ id: scheduleId, key: allocation.key, anchorDate: allocation.anchorDate, cadence: { ...FOUR_WEEK_GRID_CADENCE } });
  }

  // #2126 stage 3t — the version's recurring Product lines are read from
  // `product_periodical_snapshots`, written by its one writer (`recurring-line-writer.ts`,
  // stage 5c), which also writes the schedule, keyed by the snapshot's `source_id`.
  const { rows: productLines } = await tx.query<any>(
    `SELECT s.source_id, s.billing_frequency, s.starts_at
       FROM product_set_periodical_snapshots lnk
       JOIN product_periodical_snapshots s ON s.id = lnk.product_periodical_snapshot_id
      WHERE s.gym_id = ? AND lnk.product_set_id = ? AND s.schedule_id IS NULL AND s.source_id IS NOT NULL
      ORDER BY s.source_id`,
    [gymId, productSetId]);
  await allocate(productLines.map((r: any) => ({
    id: Number(r.source_id), frequency: r.billing_frequency, startsAt: r.starts_at,
  })), 'product_periodical_snapshots');
}


/** Adds a recurring Additional Product to a version, on its own schedule. */
export async function addProductSetService(tx: Tx, input: {
  gymId: string; productSetId: number; productId: number; quantity: number;
  startsAt: string; scheduleId: number | null; origin?: ItemOrigin | null;
}): Promise<number> {
  // #2126 stage 5c: the line and its Product snapshot (which the engine loader reads) are written together.
  const lineId = await insertRecurringLine(tx, {
    gymId: input.gymId, productSetId: input.productSetId, productId: input.productId, quantity: input.quantity,
    startsAt: input.startsAt, scheduleId: input.scheduleId, origin: input.origin ?? null,
  });
  return lineId ?? 0;
}

/* ── Reading it back for the engine ──────────────────────────────────────── */

type Exec = { query: typeof db.query };

/**
 * The version's own configuration: its recurring lines and Product-target Promotions, with the plan's
 * fee, Billing & Duration, included Products and Plan Promotions when it holds **one** plan. #4881 stage
 * 3: a version holding several states no plan here, since none of them stands for it; each is read by
 * `loadProductSetSimulationAssignments()`.
 *
 * `exec` is the transaction a version was written in, when it is read back
 * before that transaction commits (an assignment imported at commit); otherwise
 * the pool.
 */
export async function loadProductSetSimulationAssignment(
  gymId: string, productSetId: number, exec: Exec = db,
): Promise<SimulationAssignment | null> {
  const planIds = await planSnapshotIdsOfSet(exec, gymId, productSetId);
  const several = planIds.length > 1;
  const solePlan = planIds.length === 1 ? planIds[0] : null;
  const { rows } = await exec.query(
    `SELECT ps.id, ps.owner_member_id, COALESCE(snap.starts_at, ps.starts_at) AS starts_at,
            ${setPlansEndAtSql('ps')} AS ends_at,
            ${planNameSql('mp')} AS plan_name,
            snap.membership_fee_price, snap.free_periods, snap.paid_periods, snap.bonus_periods,
            snap.pay_beforehand_periods, snap.auto_renew, snap.ends_after_cycle,
            snap.personal_fee_benefit_action, snap.personal_fee_benefit_value,
            sch.cadence_interval, sch.cadence_unit, sch.anchor_date,
            ${membershipFeeUnitsSql('snap')} AS membership_fee_units,
            ${feeMemberDiscountsSql('snap')} AS fee_member_discounts
       FROM product_sets ps
       LEFT JOIN plan_snapshots snap ON snap.id = ?
       LEFT JOIN membership_plans mp ON mp.id = snap.membership_plan_id
       LEFT JOIN product_set_schedules sch ON sch.id = snap.schedule_id
      WHERE ps.id = ? AND ps.gym_id = ?`,
    [solePlan, productSetId, gymId],
  );
  const row = rows[0];
  if (!row) return null;

  const applications = ((await loadPromotionApplicationsForSets(gymId, [productSetId], exec)).get(productSetId) ?? [])
    .filter((a) => a.status === 'applied' && (a.productTarget || !several));
  // #3026 stage 3d-1: a Plan application's grants are its plan promotion snapshot's rows, a
  // Product-target one's the legacy application's; the two id spaces are kept apart.
  const productGrants = await loadPromotionGrantSnapshots(
    gymId, applications.filter((a) => a.productTarget).map((a) => a.id), exec);
  const planGrants = await loadPlanPromotionGrantSnapshots(
    gymId, applications.filter((a) => !a.productTarget).map((a) => a.id), exec);
  const grantsOf = (a: { id: number; productTarget: boolean }) =>
    (a.productTarget ? productGrants : planGrants).get(a.id);

  const cadence = toPlanDurationCadence(row.cadence_interval, row.cadence_unit);
  const startsAt = toDateOnly(row.starts_at);

  const { rows: benefitRows } = await exec.query(
    CATEGORIES.map((category) => `
      SELECT '${category}' AS category, product_id, quantity, item_name, item_billing_frequency,
             unit_price, \`action\`, \`value\`, assigned_member_id, already_owned,
             ${planLineAdjustmentColumnsSql('b')},
             ${category === 'session' ? 'frequency' : 'NULL'} AS session_frequency
        FROM ${PLAN_LINE_TABLE[category]} b WHERE b.gym_id = ? AND b.plan_snapshot_id = ?`).join(' UNION ALL '),
    CATEGORIES.flatMap(() => [gymId, solePlan ?? 0]),
  );
  const planBenefits: SimulationPlanBenefit[] = (benefitRows as any[]).map((b) => ({
    productId: b.product_id,
    name: b.item_name,
    category: b.category as ProductBenefitCategory,
    billingFrequency: (b.item_billing_frequency ?? null) as ProductFrequency | null,
    unitPrice: b.unit_price != null ? Number(b.unit_price) : 0,
    quantity: Math.max(1, Math.trunc(Number(b.quantity)) || 1),
    sessionFrequency: toSessionBenefitFrequency(b.session_frequency),
    benefit: toProductBenefit('plan', b.action, b.value),
    directAdjustment: planLineAdjustmentFromRow(b),
    assignedMemberId: b.assigned_member_id != null ? Number(b.assigned_member_id) : null,
    alreadyOwned: Number(b.already_owned) === 1,
  }));

  // #2126 stage 3o: the version's recurring lines are read from `product_periodical_snapshots`,
  // the one table a recurring line lives in since stage 5d-6 dropped the legacy one. A line reports
  // its `source_id` (its own id since stage 5d-2), which is what the engine labels it with and what
  // the routes address it by.
  const { rows: serviceRows } = await exec.query(
    `SELECT s.source_id AS id, s.line_ref, s.product_id, s.quantity, s.starts_at, s.ends_at,
            s.product_name AS item_name, s.billing_frequency AS item_billing_frequency, s.unit_price,
            s.list_price, s.direct_adjustment_action, s.direct_adjustment_value,
            s.tax_rate_percent, gc.tax_behavior,
            sch.anchor_date AS schedule_anchor
       FROM product_set_periodical_snapshots lnk
       JOIN product_periodical_snapshots s ON s.id = lnk.product_periodical_snapshot_id
       LEFT JOIN products gc ON gc.id = s.product_id AND gc.gym_id = s.gym_id
       LEFT JOIN product_set_schedules sch ON sch.id = s.schedule_id
      WHERE s.gym_id = ? AND lnk.product_set_id = ? AND s.source_id IS NOT NULL
      ORDER BY s.starts_at ASC, s.source_id ASC`,
    [gymId, productSetId],
  );
  const services: SimulationService[] = (serviceRows as any[]).map((s) => ({
    id: s.id,
    lineRef: s.line_ref != null ? Number(s.line_ref) : null,
    productId: s.product_id,
    name: s.item_name,
    billingFrequency: (s.item_billing_frequency ?? null) as ProductFrequency | null,
    unitPrice: s.unit_price != null ? Number(s.unit_price) : 0,
    listUnitPrice: s.list_price != null ? Number(s.list_price) : null,
    // #4338/#4339 stage 3 — the percentage frozen on `unit_price` is the pair's, when it is one.
    directDiscountPercent: directAdjustmentPercent(toDirectAdjustment(s.direct_adjustment_action, s.direct_adjustment_value)),
    // #4339 — a Waive / Fixed Discount / Fixed Price, its VAT-inclusive amount in the line's stored
    // basis (the Product's own tax behaviour, the line's frozen rate): the engine applies it per period.
    directAdjustment: adjustmentInStoredBasis(
      toDirectAdjustment(s.direct_adjustment_action, s.direct_adjustment_value), s.tax_behavior, s.tax_rate_percent),
    quantity: Math.max(1, Math.trunc(Number(s.quantity)) || 1),
    startsOn: toDateOnly(s.starts_at),
    endsOn: s.ends_at != null ? toDateOnly(s.ends_at) : null,
    alignTo: s.schedule_anchor != null ? toDateOnly(s.schedule_anchor) : null,
  }));

  return {
    // The engine's label for the contract: the version's only plan snapshot, as
    // `loadProductSetSimulationAssignments()` labels it; the version itself when it states no plan.
    userMembershipId: solePlan ?? Number(row.id),
    planName: row.plan_name ?? null,
    startsAt,
    endsAt: row.ends_at != null ? toDateOnly(row.ends_at) : null,
    membershipFeePrice: row.membership_fee_price != null ? Number(row.membership_fee_price) : null,
    recurringInterval: row.cadence_interval != null ? Number(row.cadence_interval) : null,
    recurringUnit: (row.cadence_unit ?? null) as BillingUnit | null,
    promotions: applications.map((a) => ({
      name: a.name,
      productTarget: a.productTarget,
      appliedAt: a.appliedAt,
      revokedAt: a.revokedAt,
      freeMonths: a.freeMonths,
      paidMonths: a.paidMonths,
      payBeforehandMonths: a.payBeforehandMonths,
      bonusMonths: a.bonusMonths,
      membershipFeeBenefits: a.membershipFeeBenefits,
      grants: grantsOf(a) ?? [],
    })),
    services,
    planBenefits,
    planDuration: toPlanDuration(
      row.free_periods, row.paid_periods, row.bonus_periods, row.pay_beforehand_periods,
      cadence, row.auto_renew, row.ends_after_cycle,
    ),
    personalFeeBenefit: toPersonalFeeBenefit(row.personal_fee_benefit_action, row.personal_fee_benefit_value),
    // #2834 — one fee per beneficiary for a `per_member` snapshot, one otherwise.
    membershipFeeUnits: Number(row.membership_fee_units ?? 1),
    membershipFeeMemberDiscounts: parseFeeMemberDiscounts(row.fee_member_discounts),
    // #2125 M5c — the same alignment `loadProductSetSimulationAssignments()` gives the plan, so a
    // forecast read through this loader shows the dates the persisted obligations fall on.
    ...(row.anchor_date != null && toDateOnly(row.anchor_date) < startsAt
      ? { alignTo: toDateOnly(row.anchor_date) } : {}),
  };
}

/* ── Generating the persisted obligations ────────────────────────────────── */

/**
 * Coverage cap at commit time (Q1): two cycles. In the rolling window (#3445 stage 2, #4920) that is
 * two distinct billing dates holding a `scheduled` Billing Event per Product Set, across all its
 * schedules; elsewhere, per schedule.
 */
export const MAX_COVERED_CYCLES = 2;

/**
 * #3445 — how far the rolling window may widen the engine's horizon to find a schedule's positive
 * cycles past free or fully discounted ones (in cycles of each stream; the engine's own
 * 36-month safety cap still bounds it).
 */
export const MAX_WINDOW_SCAN_CYCLES = 64;

export interface PlannedEvent {
  scheduleKey: string | null;
  date: string;
  periodEnd: string | null;
  lines: SimulationLine[];
}

/**
 * The events the engine projects for this version from `from` on, grouped by the
 * schedule that owns each line: the Membership Fee and every line on the plan's
 * cadence belong to `plan`; a recurring service takes its own schedule's key; a
 * one-off belongs to no schedule (`null`). At most `cycles` future dates are kept
 * per schedule.
 */
export async function planScheduledEvents(
  gymId: string, productSetId: number, from: string, cycles: number = MAX_COVERED_CYCLES,
  exec: Exec = db,
  /**
   * #2125 stage 14 — `newPlansOnly`: the obligations of the plans a version *adds* to a running one,
   * not of the ones it inherits (those were paid for by the version it supersedes). Used for the
   * initial charge of an added plan, which must not ask again for a plan already paid.
   */
  opts: {
    newPlansOnly?: boolean;
    /**
     * #3445 — the rolling window: count only dates whose obligation is worth something. A
     * zero-value cycle (a free, prepaid or fully discounted period) is dropped and does not use up
     * one of the `cycles` slots, and since stage 2 the slots are the Product Set's, not each
     * schedule's: the next `cycles` distinct positive dates across every schedule, with every
     * positive obligation on those dates kept (`selectGlobalWindow()`). The engine's horizon is
     * widened until that many dates are found or the contract runs out (`MAX_WINDOW_SCAN_CYCLES` at most).
     */
    positiveOnly?: boolean;
    /**
     * #3446 — run every stream to this date (`YYYY-MM-DD`) instead of the engine's own
     * per-stream horizon, so a chart can show every schedule across one common horizon.
     */
    horizonUntil?: string;
  } = {},
): Promise<PlannedEvent[]> {
  // #2125 stage 7: a version holds N Membership Plans. Each plan is run through the engine on its
  // own and its lines take the schedule its snapshot is linked to (the shared `plan` schedule when
  // the cadence matches), so a plan added later bills on the dates the first one already does.
  const assignments = await loadProductSetSimulationAssignments(gymId, productSetId, exec);
  if (assignments.length === 0) return [];
  const planScheduleKeys = await loadPlanSnapshotScheduleKeys(gymId, productSetId, exec);
  const inherited = opts.newPlansOnly ? await loadPlanSnapshotInheritance(gymId, productSetId, exec) : [];
  const runsFor = (engineCycles: number) => assignments
    .map((assignment, index) => ({
      assignment,
      scheduleKey: planScheduleKeys[index] ?? PLAN_SCHEDULE_KEY,
      inherited: inherited[index] ?? false,
      // The recurring lines of an added-plan version are the running version's, already paid.
      result: computeBillingSimulation({
        assignments: [opts.newPlansOnly ? { ...assignment, services: [] } : assignment],
        horizonFrom: from, minimumCycles: engineCycles,
        ...(opts.horizonUntil ? { horizonUntil: opts.horizonUntil } : {}),
      }),
    }))
    .filter((r) => r.result.available && !(opts.newPlansOnly && r.inherited));
  if (runsFor(cycles).length === 0) return [];

  const { rows: scheduled } = await exec.query(
    // #2126 stage 3o: the recurring lines' schedules, from the Product snapshot (see above).
    `SELECT s.product_id, sch.schedule_key
       FROM product_set_periodical_snapshots lnk
       JOIN product_periodical_snapshots s ON s.id = lnk.product_periodical_snapshot_id
       JOIN product_set_schedules sch ON sch.id = s.schedule_id
      WHERE s.gym_id = ? AND lnk.product_set_id = ? AND s.source_id IS NOT NULL
     UNION
     SELECT p.product_id, sch.schedule_key
       FROM plan_periodical_snapshots p JOIN product_set_schedules sch ON sch.id = p.schedule_id
       JOIN product_set_plan_snapshots psj2 ON psj2.plan_snapshot_id = p.plan_snapshot_id
      WHERE p.gym_id = ? AND psj2.product_set_id = ? AND psj2.entitlement_only = 0`,
    [gymId, productSetId, gymId, productSetId],
  );
  const keyByProduct = new Map<number, string>((scheduled as any[]).map((r) => [Number(r.product_id), String(r.schedule_key)]));
  // #4132 — the owner's schedules, for a renewing Session Benefit on the 4-week grid.
  const { rows: ownerSchedules } = await exec.query(
    `SELECT schedule_key, anchor_date, cadence_interval, cadence_unit
       FROM product_set_schedules WHERE ${scheduleOwnerOfSetSql()}`, [productSetId]);
  const sessionSchedules: SessionScheduleCandidate[] = (ownerSchedules as any[]).map((r) => ({
    key: String(r.schedule_key), anchorDate: toDateOnly(r.anchor_date),
    cadence: { interval: Number(r.cadence_interval), unit: String(r.cadence_unit) },
  }));
  // #4132 — a plan's Session Benefit line is a one-off unless its allowance renews; a renewing one
  // bills on the plan's schedule (or the 4-week grid's), never as one unscheduled event per renewal.
  const sessionKeyFor = (assignment: SimulationAssignment, scheduleKey: string, productId: number | null) => {
    if (productId == null) return null;
    const benefit = assignment.planBenefits.find((b) => b.category === 'session' && b.productId === productId
      && isRenewingSessionFrequency(b.sessionFrequency));
    if (!benefit) return null;
    return sessionLineScheduleKey({
      frequency: benefit.sessionFrequency,
      planStartsAt: assignment.startsAt,
      planCadence: assignment.recurringInterval != null && assignment.recurringUnit != null
        ? { interval: Number(assignment.recurringInterval), unit: assignment.recurringUnit } : null,
      planScheduleKey: scheduleKey,
      schedules: sessionSchedules,
    });
  };
  const project = (engineCycles: number): PlannedEvent[] => {
  const buckets = new Map<string, PlannedEvent>();
  for (const { assignment, scheduleKey, result } of runsFor(engineCycles)) {
    const hasPlanSchedule = assignment.recurringInterval != null && assignment.recurringUnit != null;
    for (const section of result.sections) {
      for (const event of section.events) {
        if (event.date < from) continue;
        for (const line of event.lines) {
          let key: string | null;
          if (line.kind === 'membership_fee') key = hasPlanSchedule ? scheduleKey : null;
          else if (line.product_id != null && keyByProduct.has(line.product_id)) key = keyByProduct.get(line.product_id)!;
          else if (section.section === 'session') key = sessionKeyFor(assignment, scheduleKey, line.product_id);
          else if (section.section === 'one_off' || section.section === 'other') key = null;
          else key = hasPlanSchedule && cadenceForFrequency(section.section) != null ? scheduleKey : null;
          const bucketKey = `${key ?? '~'}|${event.date}`;
          let bucket = buckets.get(bucketKey);
          if (!bucket) {
            bucket = { scheduleKey: key, date: event.date, periodEnd: event.period_end, lines: [] };
            buckets.set(bucketKey, bucket);
          }
          bucket.lines.push(line);
        }
      }
    }
  }

  return [...buckets.values()].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  };

  // At most `cycles` dated events per schedule; one-offs are all kept.
  const capped = (all: PlannedEvent[]) => {
    const perKey = new Map<string, number>();
    return all.filter((e) => {
      if (e.scheduleKey === null) return true;
      // #2125 stage 9: the prorated stub of a plan joining mid-cycle is a stretch, not a cycle of
      // the schedule, so it must not use up the cover the schedule's regular dates need.
      if (isProratedStub(e)) return true;
      // #3445: in the rolling window a cycle that owes nothing is never persisted, so it holds no slot.
      if (opts.positiveOnly && plannedEventAmount(e) <= 0) return false;
      const n = (perKey.get(e.scheduleKey) ?? 0) + 1;
      perKey.set(e.scheduleKey, n);
      return n <= cycles;
    });
  };
  if (!opts.positiveOnly) return capped(project(cycles));

  // #3445 stage 2: the rolling window is the Product Set's — the next `cycles` distinct positive
  // billing dates across every schedule (`selectGlobalWindow()`), each line still on its own
  // schedule. The engine's horizon is widened until that many dates are found or the scan cap is
  // reached (a contract that ends, or one that owes nothing more, never fills its window; the
  // engine's own 36-month safety cap bounds each widening). A wider horizon that finds nothing new
  // is not a stop: the engine's horizon may already end on the first regular charge, so the next
  // doubling is the one that reaches past it.
  let engineCycles = cycles;
  for (;;) {
    const all = project(engineCycles);
    const selection = selectGlobalWindow(all.map((e) => ({
      scheduleKey: e.scheduleKey, date: e.date, amount: plannedEventAmount(e), stub: isProratedStub(e),
    })), cycles);
    if (!selection.short || engineCycles >= MAX_WINDOW_SCAN_CYCLES) return selection.kept.map((i) => all[i]);
    engineCycles = Math.min(engineCycles * 2, MAX_WINDOW_SCAN_CYCLES);
  }
}

/** #2125 stage 9: a prorated first stretch, never a cycle of its schedule: it holds no slot of the window. */
function isProratedStub(e: PlannedEvent): boolean {
  return e.lines.length > 0 && e.lines.every((l) => l.proration);
}

/** #3445: what a planned event would charge, from the engine's own lines (as persisted). */
export function plannedEventAmount(e: PlannedEvent): number {
  return linesTotal(e.lines.map((l) => lineFromSimulation(l)));
}

/**
 * #3046 — the events a version's first payment covers: those on its start date, plus, for a
 * schedule with nothing on that date, its earliest event if it already fell due today. A line
 * added to a Draft after it was created starts today, not on the Draft's own start date, and
 * must still be charged (a yearly Product in a plan-less Draft was missing from the payment).
 */
export function firstCycleEvents<T extends { date: string; scheduleKey: string | null }>(
  planned: T[], startsAt: string, today: string,
): T[] {
  const onStart = planned.filter((e) => e.date === startsAt);
  const covered = new Set(onStart.map((e) => e.scheduleKey ?? '~'));
  const late: T[] = [];
  for (const e of planned) {
    const key = e.scheduleKey ?? '~';
    if (e.date <= startsAt || e.date > today) continue;
    // #3762: a back-dated version owes every period that elapsed before today, on every schedule,
    // as it would have accrued had it been active since its start date. A period starting today is
    // the next regular obligation (`materialiseScheduledEvents()` generates it from today).
    if (e.date < today) { covered.add(key); late.push(e); continue; }
    if (covered.has(key)) continue;
    covered.add(key);
    late.push(e);
  }
  return [...onStart, ...late];
}

/**
 * #3762 — how far `planScheduledEvents()` must project for a version's first payment: a start date
 * in the past runs every stream through one year past today, so each period elapsed since the start
 * (and the date that ends the last of them) is projected; a start today or later keeps one cycle.
 */
export function firstCycleProjection(startsAt: string, today: string): {
  cycles: number; opts: { horizonUntil?: string };
} {
  if (startsAt >= today) return { cycles: 1, opts: {} };
  return { cycles: BACKDATED_CYCLES, opts: { horizonUntil: advanceBillingDate(today, 1, 'year') } };
}

/** Enough cycles for every period elapsed since a back-dated start (and the next one) to be kept. */
const BACKDATED_CYCLES = 400;

/**
 * #3441 — the first cycle of each plan a replacing version adds, from that plan's own start date:
 * the events on its start date plus, for a schedule with nothing on that date, its earliest event
 * already due today (`firstCycleEvents()`, a first version's rule). A plan that starts in the
 * future owes that first cycle now, at Save & Pay, as a first version does; a back-dated one owes
 * what it has run up to today. Only the added plans' own lines are kept.
 */
export async function addedPlansFirstCycle(gymId: string, productSetId: number, today: string, exec: Exec = db) {
  const [assignments, inherited] = await Promise.all([
    loadProductSetSimulationAssignments(gymId, productSetId, exec),
    loadPlanSnapshotInheritance(gymId, productSetId, exec),
  ]);
  const startsByPlan = new Map<number, string>();
  assignments.forEach((a, i) => { if (!inherited[i]) startsByPlan.set(a.userMembershipId, a.startsAt); });
  const out: Array<Awaited<ReturnType<typeof planScheduledEvents>>[number]> = [];
  for (const start of [...new Set(startsByPlan.values())].sort()) {
    const projection = firstCycleProjection(start, today);
    const planned = await planScheduledEvents(gymId, productSetId, start, projection.cycles, exec,
      { newPlansOnly: true, ...projection.opts });
    for (const e of firstCycleEvents(planned, start, today < start ? start : today)) {
      const lines = e.lines.filter((l) => lineSource(l) === 'plan' && startsByPlan.get(l.user_membership_id) === start);
      if (lines.length > 0) out.push({ ...e, lines });
    }
  }
  return { events: out, assignments: new Set(startsByPlan.keys()) };
}

/**
 * #3441 — a version that adds a plan beside running ones charged that plan's first cycle in its
 * initial payment (`addedPlansFirstCycle()`, the same answer `initialCharge()` took), and a first
 * cycle that falls after today is also a future obligation the engine projects. Its lines are
 * dropped here, so the period is never charged twice, but only once that initial payment exists
 * (a payment recorded on the version, not cancelled), never on a version that paid nothing up front.
 * #4696: an initial payment that defers what starts later (`defers_future_start`) covered only the
 * first cycles due by its own date.
 */
async function dropPaidFirstCycle(
  tx: Tx, gymId: string, productSetId: number, previousId: number | null, today: string, planned: PlannedEvent[],
): Promise<PlannedEvent[]> {
  if (previousId == null) return planned;
  const { rows: paid } = await tx.query<{ defers_future_start: number; created_on: string }>(
    `SELECT defers_future_start, DATE_FORMAT(created_at, '%Y-%m-%d') AS created_on FROM billing_events
      WHERE gym_id = ? AND product_set_id = ? AND event_type = 'payment_recorded' AND cancelled_at IS NULL
      ORDER BY id DESC LIMIT 1`, [gymId, productSetId]);
  if (paid.length === 0) return planned;
  const { events } = await addedPlansFirstCycle(gymId, productSetId, today, tx);
  const paidUntil = Number(paid[0].defers_future_start) === 1 ? String(paid[0].created_on) : null;
  const covered = new Set(events.filter((e) => paidUntil == null || e.date <= paidUntil).flatMap((e) => e.lines.map((l) => `${e.date}|${l.user_membership_id}`)));
  if (covered.size === 0) return planned;
  return planned
    .map((e) => ({ ...e, lines: e.lines.filter((l) => lineSource(l) !== 'plan' || !covered.has(`${e.date}|${l.user_membership_id}`)) }))
    .filter((e) => e.lines.length > 0);
}

/**
 * #4696 — the future obligations an initial payment of this owner settled (pre-paid or waived) that no
 * scheduled line has recorded yet: only one whose payment was collected, dated by that collection. Read
 * by owner, not by version, since a later version generates the same obligation again. What was refunded of
 * the line is no longer collected, so it is owed again.
 */
async function loadSettledObligations(tx: Tx, gymId: string, ownerMemberId: number, from: string): Promise<SettledObligation[]> {
  const { rows } = await tx.query<any>(
    `SELECT bl.id, bl.covers_as, DATE_FORMAT(bl.covers_date, '%Y-%m-%d') AS covers_date, bl.covers_key, bl.item_name,
            bl.amount - COALESCE((SELECT SUM(rl.amount) FROM payment_refund_lines rl JOIN payment_requests r ON r.id = rl.payment_request_id
                                   WHERE rl.billing_event_line_id = bl.id AND r.status = 'completed'), 0) AS kept,
            (SELECT MIN(COALESCE(pr.completed_at, pr.created_at)) FROM payment_requests pr
              WHERE pr.billing_event_id = be.id AND pr.status = 'completed'
                AND COALESCE(pr.transaction_type, 'payment') <> 'refund') AS settled_at
       FROM billing_event_lines bl
       JOIN billing_events be ON be.id = bl.billing_event_id
       JOIN product_sets ps ON ps.id = be.product_set_id
      WHERE bl.gym_id = ? AND bl.covers_date >= ? AND bl.covers_as IS NOT NULL AND ps.owner_member_id = ?
        AND NOT EXISTS (SELECT 1 FROM billing_event_lines c WHERE c.prepaid_by_line_id = bl.id)
        -- A full refund names no line: once everything collected was given back, nothing is pre-paid.
        AND (be.amount = 0 OR be.amount > (SELECT COALESCE(SUM(r.amount), 0) FROM payment_requests r
                                             JOIN payment_requests o ON o.id = r.refund_of_payment_request_id
                                            WHERE o.billing_event_id = be.id AND r.transaction_type = 'refund' AND r.status = 'completed'))
      HAVING settled_at IS NOT NULL AND (bl.covers_as = 'waived' OR kept > 0)
      ORDER BY bl.id`,
    [gymId, from, ownerMemberId]);
  return rows.map((r: any) => ({
    lineId: Number(r.id), as: r.covers_as, date: String(r.covers_date), key: String(r.covers_key),
    name: String(r.item_name), amount: Number(r.kept), settledAt: r.settled_at,
  }));
}

/**
 * #4696 — a scheduled event whose every line was pre-paid owes nothing, and is settled as it is written
 * by a completed 0.00 `prepaid` attempt: the billing run never selects it, a replacing version never
 * deletes it, and its period counts as paid. The money itself is on the initial payment.
 */
async function settlePrepaidEvent(tx: Tx, gymId: string, eventId: number, memberId: number, actor: string | null): Promise<void> {
  const { rows: ct } = await tx.query<{ id: number }>("SELECT id FROM charge_types WHERE code = 'membership_fee' LIMIT 1");
  const { insertId } = await tx.query(
    `INSERT INTO payment_requests
       (gym_id, member_id, amount, currency, charge_type_id, billing_event_id, status, provider,
        provider_order, source, attempt, method, created_by, created_at, completed_at)
     VALUES (?, ?, 0, 'EUR', ?, ?, 'completed', 'monei', ?, 'billing_run', 1, 'prepaid', ?, UTC_TIMESTAMP(), UTC_TIMESTAMP())`,
    [gymId, memberId, ct[0]?.id ?? null, eventId, `PREPAID-${eventId}`, actor]);
  await recordPaymentAttempt(tx, insertId);
}

/**
 * #4531 — the Billing Events one `materialiseScheduledEvents()` call touched, by id, for the Billing
 * Window Maintenance's standard metrics (whose unit is the Billing Event). A sink the caller owns,
 * filled as the writer goes, so it survives a throw that rolls the call's transaction back.
 *
 * - `covered`: existing events found already holding a planned obligation (persisted for its
 *   `(schedule, period)`, held by an earlier version, or paid up front), each id once however many
 *   consolidated obligations it holds. Never rewritten: the job's `skipped`.
 * - `created`: events this call inserted. A later obligation of the same call may find one as
 *   existing and add it to `covered` too: the caller counts it once, as created.
 * - `failed`: inserts of one identified event that threw — a lines-sum mismatch or a failed write.
 */
export interface WindowEventOutcomes {
  covered: Set<number>;
  created: Set<number>;
  failed: number;
}

export function emptyWindowEventOutcomes(): WindowEventOutcomes {
  return { covered: new Set(), created: new Set(), failed: 0 };
}

/** #3445 stage 2 — what one `materialiseScheduledEvents()` call did, for the maintenance counters. */
export interface MaterialiseResult {
  /** Billing Events inserted. */
  created: number;
  /** Schedules' obligations examined (one per schedule and date the window keeps). */
  obligations_examined: number;
  /** Obligations folded into an event filed under another schedule (same date, one event). */
  lines_consolidated: number;
  /** Obligations that owe nothing and were not persisted. */
  zero_value_skipped: number;
  /** Obligations already persisted, or already paid by the version's initial payment. */
  already_covered: number;
  /**
   * #3444, #4920 — the distinct dates that must hold a `scheduled` Billing Event after this call
   * (one already does, or this call writes it), ascending. A date whose obligations are all held in
   * another status (paid, failed, cancelled…) is not one: the window goes past it. Fewer than the
   * target means the contract owes fewer future obligations: a legitimate shortfall.
   */
  window_dates: string[];
  /**
   * #4920 — the planned obligations an event in another status holds, by that status: they are not
   * written again and hold no slot, which is why the window reached past them.
   */
  held_by_status: Record<string, number>;
  /**
   * #3808 stage 3 — the euros of the events inserted (or, with `simulate`, of the events that
   * would be inserted). The Billing Window Maintenance report's Amount.
   */
  created_amount: number;
}

/**
 * Persists the version's future obligations as scheduled Billing Events with
 * their lines. Since #3445 stage 2 the window is the Product Set's (`planScheduledEvents()`'
 * `positiveOnly`): the next two distinct positive billing dates across every schedule whose
 * event is, or will be, `scheduled` (#4920: an obligation already paid, waived, failed, overdue,
 * pending or cancelled is left exactly as it is and the window goes on to the next date), and the
 * obligations of different schedules that fall on one date are consolidated into ONE event,
 * filed under one schedule (`primaryScheduleIndex()`) while every line keeps its own schedule and
 * period (`billing_event_lines.schedule_id` / `period_start` / `period_end`). Idempotent: an
 * obligation that already exists for the same `(schedule, period)` — on the event row or on a
 * line — or, for a one-off, the same date, is left alone, so a second call, a retry or a
 * concurrent commit creates nothing twice (`UNIQUE (schedule_id, period_start)` is the
 * backstop). An existing event is never rewritten: an obligation found new on a date that
 * already has an event of the set goes in an event of its own.
 */
export async function materialiseScheduledEvents(tx: Tx, input: {
  gymId: string; productSetId: number; today: string; cycles?: number;
  /** #4696 — the version is being activated: generate from its initial payment's own date (see below). */
  afterPayment?: boolean;
  /** #1182: who caused the obligations to exist; omitted means the system (`System`). */
  actor?: string | null;
  /**
   * #3808 stage 3 — the Billing Window Maintenance Sandbox: the same planning and the same
   * decisions (zero value, already persisted, paid up front, consolidation), but no row lock and
   * no write: `insertEvent()`, the one writer here, only counts what it would have inserted.
   */
  simulate?: boolean;
  /** #4531 — where the touched Billing Events are recorded, by id (`WindowEventOutcomes`). */
  eventOutcomes?: WindowEventOutcomes;
}): Promise<MaterialiseResult> {
  const { gymId, productSetId } = input;
  const outcomes = input.eventOutcomes;
  const result: MaterialiseResult = {
    created: 0, obligations_examined: 0, lines_consolidated: 0, zero_value_skipped: 0, already_covered: 0,
    window_dates: [], held_by_status: {}, created_amount: 0,
  };
  const simulate = input.simulate === true;
  const lock = simulate ? '' : ' FOR UPDATE';
  const { rows: setRows } = await tx.query<{ owner_member_id: number; previous_product_set_id: number | null }>(
    'SELECT owner_member_id, previous_product_set_id FROM product_sets WHERE id = ? AND gym_id = ?',
    [productSetId, gymId]);
  if (!setRows[0]) return result;

  // #4696: an initial payment that deferred what starts later may be collected days after it was
  // written; what fell due in between was not in it, so the obligations are generated from its date.
  const { rows: deferring } = await tx.query<{ created_on: string }>(
    `SELECT DATE_FORMAT(created_at, '%Y-%m-%d') AS created_on FROM billing_events
      WHERE gym_id = ? AND product_set_id = ? AND event_type = 'payment_recorded' AND cancelled_at IS NULL
        AND defers_future_start = 1 ORDER BY id DESC LIMIT 1`, [gymId, productSetId]);
  const today = input.afterPayment === true && deferring[0] && deferring[0].created_on < input.today
    ? deferring[0].created_on : input.today;

  const scheduleIds = new Map<string, number>();
  const { rows: schedules } = await tx.query<{ id: number; schedule_key: string }>(
    `SELECT id, schedule_key FROM product_set_schedules WHERE ${scheduleOwnerOfSetSql()}`, [productSetId]);
  for (const s of schedules) scheduleIds.set(String(s.schedule_key), Number(s.id));
  // #4100: the earlier versions of this Product Set (its own id excluded), newest first.
  const history = setRows[0].previous_product_set_id != null
    ? (await productSetHistoryIds(tx, gymId, productSetId)).filter((id) => id !== productSetId)
    : [];

  const actor = input.actor === undefined ? SYSTEM_ACTOR : input.actor;
  // #4645 stage 2: the payer in force when the obligation is written is recorded on it, so a
  // later owner change never moves it (resolved once, on the first insert).
  let payerMemberId: number | null | undefined;
  // #4904: and so is the payment method, that payer's Default Payment Method.
  let paymentMethod: string | null = null;
  const insertEvent = async (
    scheduleId: number | null, date: string, periodEnd: string | null, lines: BillingEventLineRow[],
  ) => {
    const amount = linesTotal(lines);
    try {
      if (!linesMatchTotal(lines, amount)) throw new Error('Billing event lines do not sum to the event amount');
      if (!simulate) {
        // #3727: a scheduled obligation is named for its month and what it bills.
        const name = await scheduledEventNameFor(tx, gymId, date, lines);
        if (payerMemberId === undefined) {
          payerMemberId = await payerForNewEvent(tx, gymId, setRows[0].owner_member_id);
          paymentMethod = await methodForNewEvent(tx, gymId, payerMemberId);
        }
        const { insertId } = await tx.query(
          `INSERT INTO billing_events
             (gym_id, member_id, payer_member_id, payment_method, event_type, name, source, amount, product_set_id, schedule_id,
              period_start, period_end, billing_date, status, created_by)
           VALUES (?, ?, ?, ?, 'charge_created', ?, 'system', ?, ?, ?, ?, ?, ?, 'scheduled', ?)`,
          [gymId, setRows[0].owner_member_id, payerMemberId, paymentMethod, name, amount, productSetId, scheduleId,
            date, periodEnd, date, actor],
        );
        await writeEventLines(tx, gymId, Number(insertId), lines);
        await recordBillingEventCreatedAudit(tx, gymId, Number(insertId));
        outcomes?.created.add(Number(insertId));
        // #4696: nothing is left to charge only when every line was pre-paid.
        if (amount <= 0) await settlePrepaidEvent(tx, gymId, Number(insertId), payerMemberId ?? setRows[0].owner_member_id, actor);
      }
    } catch (err) {
      // #4531: one identified event's insert failed; the caller's transaction rolls the set back.
      if (outcomes) outcomes.failed += 1;
      throw err;
    }
    result.created += 1;
    result.created_amount = Math.round((result.created_amount + amount) * 100) / 100;
  };

  /** The Billing Events already holding a planned obligation, with the status that decides what they count as. */
  const holdersOf = async (event: PlannedEvent, scheduleId: number | null): Promise<ObligationHolder[]> => {
    const columns = `be.id, be.status, ${unpaidCheckoutSql('be')} AS unpaid_checkout`;
    const read = async (sql: string, params: unknown[]): Promise<ObligationHolder[]> =>
      (await tx.query<{ id: number; status: string | null; unpaid_checkout: number }>(sql, params)).rows
        .map((r) => ({ id: Number(r.id), status: r.status, unpaidCheckout: Number(r.unpaid_checkout) === 1 }));

    const existing = scheduleId != null
      ? [
        ...await read(
          `SELECT ${columns} FROM billing_events be WHERE be.schedule_id = ? AND be.period_start = ?${lock}`,
          [scheduleId, event.date]),
        // #3445 stage 2: an obligation consolidated into an event filed under another schedule.
        ...await read(
          `SELECT ${columns} FROM billing_event_lines bl JOIN billing_events be ON be.id = bl.billing_event_id
            WHERE bl.schedule_id = ? AND bl.period_start = ?${lock}`, [scheduleId, event.date]),
      ]
      : await read(
        `SELECT ${columns} FROM billing_events be
          WHERE be.product_set_id = ? AND be.schedule_id IS NULL AND be.billing_date = ?
            AND be.event_type = 'charge_created'${lock}`,
        [productSetId, event.date]);
    if (existing.some((h) => !h.unpaidCheckout)) return existing;

    const productIds = event.lines.map((l) => l.product_id).filter((id): id is number => id != null);
    if (productIds.length === 0) return existing;
    const products = productIds.map(() => '?').join(',');

    // #4100: a one-off obligation (no schedule, e.g. a plan's Registration Fee) an earlier version of
    // this Product Set history already holds is not new: the predecessor's initial payment settled it
    // or its still-open event (due today or already attempted, which the replacement keeps) represents
    // it. A version boundary must not make it look new, so it is matched across the history by its
    // Product and its date, as a scheduled period is matched across the owner's schedules above.
    if (scheduleId == null && history.length > 0) {
      const held = await read(
        `SELECT ${columns} FROM billing_events be
           JOIN billing_event_lines bl ON bl.billing_event_id = be.id
          WHERE be.gym_id = ? AND be.product_set_id IN (${history.map(() => '?').join(',')})
            AND be.event_type IN ('payment_recorded', 'charge_created') AND be.cancelled_at IS NULL
            AND (be.billing_date = ? OR be.period_start = ?)
            AND bl.product_id IN (${products})
          LIMIT 1${lock}`,
        [gymId, ...history, event.date, event.date, ...productIds]);
      if (held.length > 0) return held;
    }

    // #1521: a period the version's initial payment already covers is not an
    // obligation again. The initial event only carries a schedule for the plan's
    // own key, so a recurring line paid up front is recognised by its lines:
    // the same Product, on the same date, in a payment already recorded.
    if (!event.lines.some((l) => l.kind === 'membership_fee')) {
      const paidUp = await read(
        `SELECT ${columns} FROM billing_events be
           JOIN billing_event_lines bl ON bl.billing_event_id = be.id
          WHERE be.gym_id = ? AND be.product_set_id = ? AND be.event_type = 'payment_recorded'
            AND be.billing_date = ? AND be.cancelled_at IS NULL
            AND bl.product_id IN (${products})
          LIMIT 1`,
        [gymId, productSetId, event.date, ...productIds]);
      if (paidUp.length > 0) return paidUp;
    }
    return existing;
  };

  // #4696: what an initial payment already settled of these obligations.
  const settled = await loadSettledObligations(tx, gymId, setRows[0].owner_member_id, today);
  interface Obligation {
    event: PlannedEvent; scheduleId: number | null; lines: BillingEventLineRow[]; amount: number;
    owes: boolean; holders: ObligationHolder[]; state: 'scheduled' | 'held' | 'missing';
  }
  const heldBy = new Map<string, ObligationHolder[]>();
  /** The window of `cycles` dates, each obligation with what it still owes and who holds it. Writes nothing. */
  const examine = async (cycles: number): Promise<{ obligations: Obligation[]; plannedDates: number }> => {
    const window = await planScheduledEvents(gymId, productSetId, today, cycles, tx, { positiveOnly: true });
    const planned = await dropPaidFirstCycle(
      tx, gymId, productSetId, setRows[0].previous_product_set_id, today, window);
    // Decided over all of them at once (#4696).
    const drawn = settleObligations(planned.flatMap((event) => event.lines.map((l) => ({
      date: event.date, line: lineFromSimulation(l),
      key: obligationKey({
        kind: l.kind, productId: l.product_id, assignedMemberId: l.assigned_member_id ?? null, lineRef: l.line_ref ?? null,
      }),
    }))), settled);
    const obligations: Obligation[] = [];
    let next = 0;
    for (const event of planned) {
      const scheduleId = event.scheduleKey ? scheduleIds.get(event.scheduleKey) ?? null : null;
      const lines: BillingEventLineRow[] = drawn.slice(next, next += event.lines.length)
        .filter((l): l is BillingEventLineRow => l != null)
        .map((l) => ({
          ...l,
          ...(scheduleId != null ? { schedule_id: scheduleId, period_start: event.date, period_end: event.periodEnd } : {}),
        }));
      const amount = linesTotal(lines);
      // #2106: an actual obligation that owes nothing (a free period, a fully
      // discounted cycle) is never persisted. The simulations keep their €0 rows:
      // they do not come through here.
      // #4696: one an initial payment collected early is: it records the prepayment.
      const owes = amount > 0 || lines.some((l) => l.prepaid_by_line_id != null);
      let holders: ObligationHolder[] = [];
      if (owes) {
        const key = `${event.scheduleKey ?? '~'}|${event.date}`;
        holders = heldBy.get(key) ?? await holdersOf(event, scheduleId);
        heldBy.set(key, holders);
      }
      obligations.push({ event, scheduleId, lines, amount, owes, holders, state: obligationState(holders) });
    }
    return {
      obligations,
      plannedDates: new Set(window.filter((e) => e.scheduleKey !== null && !isProratedStub(e)).map((e) => e.date)).size,
    };
  };
  /** An obligation whose event is, or is about to be, `scheduled`: one fully pre-paid is written as paid (#4696). */
  const willBeScheduled = (o: Obligation) =>
    o.owes && o.scheduleId != null && (o.state === 'scheduled' || (o.state === 'missing' && o.amount > 0));

  // #4920: the target is `scheduled` events, so a date held in any other status gives its slot to the next one.
  const target = input.cycles ?? MAX_COVERED_CYCLES;
  let cycles = target;
  let examined = await examine(cycles);
  for (;;) {
    const slots = new Set(examined.obligations
      .filter((o) => willBeScheduled(o) && !isProratedStub(o.event)).map((o) => o.event.date)).size;
    const wider = nextWindowCycles({
      target, slots, cycles, plannedDates: examined.plannedDates, maxCycles: MAX_WINDOW_SCAN_CYCLES,
    });
    if (wider == null) break;
    cycles = wider;
    examined = await examine(cycles);
  }

  // The obligations still owed, per date (scheduled) or as their own event (one-off).
  const byDate = new Map<string, Array<{ scheduleKey: string | null; scheduleId: number; periodEnd: string | null; lines: BillingEventLineRow[] }>>();
  for (const o of examined.obligations) {
    const { event, scheduleId, lines } = o;
    result.obligations_examined += 1;
    if (!o.owes) { result.zero_value_skipped += 1; continue; }
    if (o.state !== 'missing') {
      for (const h of o.holders) if (!h.unpaidCheckout) outcomes?.covered.add(h.id);
      result.already_covered += 1;
      if (o.state === 'held') {
        const status = o.holders.find((h) => !h.unpaidCheckout)?.status ?? 'none';
        result.held_by_status[status] = (result.held_by_status[status] ?? 0) + 1;
      }
      continue;
    }
    // #4920: an unpaid checkout filed under this period releases it (`UNIQUE (schedule_id, period_start)`);
    // the event itself stays as history.
    if (!simulate && scheduleId != null && o.holders.length > 0) {
      await tx.query(
        `UPDATE billing_events SET schedule_id = NULL, modified_at = UTC_TIMESTAMP(), modified_by = ?
          WHERE gym_id = ? AND schedule_id = ? AND period_start = ? AND id IN (${o.holders.map(() => '?').join(',')})`,
        [actor, gymId, scheduleId, event.date, ...o.holders.map((h) => h.id)]);
    }
    if (scheduleId == null) {
      await insertEvent(null, event.date, event.periodEnd, lines);
      continue;
    }
    byDate.set(event.date, [...(byDate.get(event.date) ?? []),
      { scheduleKey: event.scheduleKey, scheduleId, periodEnd: event.periodEnd, lines }]);
  }

  // #3445 stage 2: one Scheduled Billing Event per date, whichever schedules owe on it.
  for (const [date, groups] of [...byDate.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const primary = groups[primaryScheduleIndex(groups, PLAN_SCHEDULE_KEY)];
    const lines = [primary, ...groups.filter((g) => g !== primary)].flatMap((g) => g.lines);
    result.lines_consolidated += groups.length - 1;
    await insertEvent(primary.scheduleId, date, primary.periodEnd, lines);
  }
  result.window_dates = [...new Set(examined.obligations.filter(willBeScheduled).map((o) => o.event.date))].sort();
  return result;
}

/**
 * Removes the previous version's obsolete future obligations: scheduled, due
 * after `today`, and with no payment attempt of any kind. Past events, anything
 * attempted, paid, refunded or waived, and every `payment_requests` row are
 * untouched; lines go with their event by the FK. #4099: a cancelled obligation
 * is history and is kept too, and since it still holds its schedule's period,
 * the new version does not generate that period again.
 */
export async function replaceFutureScheduledEvents(tx: Tx, input: {
  gymId: string; previousProductSetId: number; today: string;
}): Promise<number> {
  const { rowCount } = await tx.query(
    `DELETE FROM billing_events
      WHERE gym_id = ? AND product_set_id = ? AND ${onScheduleSql('billing_events')} AND billing_date > ?
        AND cancelled_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM payment_requests pr WHERE pr.billing_event_id = billing_events.id)`,
    [input.gymId, input.previousProductSetId, input.today],
  );
  return rowCount;
}

/**
 * #4570 — the future obligations a new version **no longer owes** that `replaceFutureScheduledEvents()`
 * keeps because they hold a Payment Transaction: a plan or a recurring Product cancelled (or ended)
 * by this version leaves them `scheduled` or `failed`, to be collected for something that has ended.
 * They are marked `cancelled` (`cancelled_at`, #2480's mechanism, audited), never deleted, so every
 * transaction and its history stays. Selected across the Product Set history (an attempted event
 * stays on the version that created it), `billing_date > today`, persisted status `scheduled` or
 * `failed` only: `overdue`, `pending` (an attempt in flight) and every final status are untouched,
 * and events with no transaction are `replaceFutureScheduledEvents()`'s, deleted as before.
 *
 * "No longer owed" is decided by the new version's own plan, run to the latest such date
 * (`planScheduledEvents()` with `horizonUntil`, never the two-date window, so a period merely
 * outside the window is not mistaken for a cancelled one): an event is kept when any obligation
 * of the new version falls on its `(schedule, period)` or on one of its lines'. An event with no
 * schedule on the row or its lines (a one-off) is left as it is. Returns the cancelled ids.
 */
export async function cancelAttemptedObsoleteEvents(tx: Tx, input: {
  gymId: string; productSetId: number; today: string; actor?: string | null;
}): Promise<number[]> {
  const { gymId, productSetId, today } = input;
  const history = (await productSetHistoryIds(tx, gymId, productSetId)).filter((id) => id !== productSetId);
  if (history.length === 0) return [];
  const { rows: candidates } = await tx.query<{ id: number; schedule_id: number | null; period_start: unknown; billing_date: unknown }>(
    `SELECT be.id, be.schedule_id, be.period_start, be.billing_date FROM billing_events be
      WHERE be.gym_id = ? AND be.product_set_id IN (${history.map(() => '?').join(',')})
        AND be.billing_date > ? AND be.cancelled_at IS NULL AND be.status IN ('scheduled', 'failed')
        AND EXISTS (SELECT 1 FROM payment_requests pr WHERE pr.billing_event_id = be.id)
      ORDER BY be.id FOR UPDATE`,
    [gymId, ...history, today]);
  if (candidates.length === 0) return [];

  const ids = candidates.map((c) => Number(c.id));
  const { rows: lineRows } = await tx.query<{ billing_event_id: number; schedule_id: number; period_start: unknown }>(
    `SELECT billing_event_id, schedule_id, period_start FROM billing_event_lines
      WHERE billing_event_id IN (${ids.map(() => '?').join(',')}) AND schedule_id IS NOT NULL AND period_start IS NOT NULL`,
    ids);
  const key = (scheduleId: unknown, date: unknown) => `${Number(scheduleId)}|${toDateOnly(date)}`;
  const periodsOf = new Map<number, Set<string>>();
  for (const c of candidates) {
    const keys = new Set<string>();
    if (c.schedule_id != null && c.period_start != null) keys.add(key(c.schedule_id, c.period_start));
    periodsOf.set(Number(c.id), keys);
  }
  for (const l of lineRows) periodsOf.get(Number(l.billing_event_id))?.add(key(l.schedule_id, l.period_start));

  const until = candidates.map((c) => toDateOnly(c.billing_date)).sort().at(-1)!;
  const planned = await planScheduledEvents(gymId, productSetId, today, Number.POSITIVE_INFINITY, tx, { horizonUntil: until });
  const scheduleIds = new Map<string, number>();
  const { rows: schedules } = await tx.query<{ id: number; schedule_key: string }>(
    `SELECT id, schedule_key FROM product_set_schedules WHERE ${scheduleOwnerOfSetSql()}`, [productSetId]);
  for (const s of schedules) scheduleIds.set(String(s.schedule_key), Number(s.id));
  const owed = new Set<string>();
  for (const e of planned) {
    const scheduleId = e.scheduleKey ? scheduleIds.get(e.scheduleKey) : undefined;
    if (scheduleId != null) owed.add(key(scheduleId, e.date));
  }

  const obsolete = ids.filter((id) => {
    const keys = periodsOf.get(id)!;
    return keys.size > 0 && ![...keys].some((k) => owed.has(k));
  });
  if (obsolete.length === 0) return [];
  const actor = input.actor === undefined ? SYSTEM_ACTOR : input.actor;
  const marks = obsolete.map(() => '?').join(',');
  await withBillingEventAudit(tx, gymId, obsolete, 'cancelled', async () => {
    await tx.query(
      `UPDATE billing_events SET cancelled_at = UTC_TIMESTAMP(), cancelled_by = ?, modified_at = UTC_TIMESTAMP(), modified_by = ?
        WHERE gym_id = ? AND cancelled_at IS NULL AND id IN (${marks})`,
      [actor, actor, gymId, ...obsolete]);
  });
  return obsolete;
}

/**
 * `draft | pending_payment → active` **with** its obligations: the previous
 * version is superseded, its obsolete future Scheduled events are deleted, and
 * the new version's are generated — in the caller's one transaction, so there is
 * no moment with the old events gone and the new ones missing, nor two sets of
 * future events at once. Idempotent: an already-active set only tops up.
 */
export async function activateWithEvents(tx: Tx, input: ActivationInput): Promise<ActivationOutcome> {
  const ids = { gymId: input.gymId, productSetId: input.productSetId };
  const out = await confirmationStage('activate_product_set', () => runActivation(tx, input), ids);
  if (out.kind !== 'ok') logStageRefusal('activate_product_set', out.kind, ids);
  return out;
}

type ActivationOutcome = MoveOutcome & { eventsCreated?: number; eventsReplaced?: number };

interface ActivationInput {
  gymId: string; productSetId: number; today: string; cycles?: number;
  /**
   * #1182: who activated it, as the plain-text snapshot (`resolveRequestActor()`),
   * written as `modified_by` of the assignment the activation projects. Omitted
   * means the system acted (the payment webhook, a run) and records `System`.
   */
  actor?: string | null;
  /**
   * #4483 stage 2 — `false` skips the projection onto an assignment. Only for a version whose
   * predecessor's plans did not end but **moved** to another member's Product Set (a family member's
   * removal): projecting a plan-less successor would close the predecessor's plans, which
   * run on in the departing member's set. Default true.
   */
  project?: boolean;
}

/** The steps of `activateWithEvents()`, each a named stage (#4865). */
async function runActivation(tx: Tx, input: ActivationInput): Promise<ActivationOutcome> {
  const { rows } = await tx.query<{ previous_product_set_id: number | null }>(
    'SELECT previous_product_set_id FROM product_sets WHERE id = ? AND gym_id = ?',
    [input.productSetId, input.gymId]);
  const previousId = rows[0]?.previous_product_set_id != null ? Number(rows[0].previous_product_set_id) : null;

  const moved = await confirmationStage('move_to_active', () => activate(tx, input.gymId, input.productSetId));
  if (moved.kind !== 'ok') return moved;

  // #3007 stage 2(b): the plans the owner marked as pending cancellation are cancelled by this commit,
  // before any obligation is generated for them.
  await confirmationStage('commit_pending_cancellations', () => commitPendingCancellations(tx, { gymId: input.gymId, productSetId: input.productSetId, today: input.today, actor: input.actor ?? null }));
  // #3114: and the plans it marked for reactivation are reactivated by it (audited here, once the
  // payment is confirmed), becoming billable in this set before its obligations are generated.
  await confirmationStage('commit_pending_reactivations', () => commitPendingReactivations(tx, { gymId: input.gymId, productSetId: input.productSetId, actor: input.actor ?? null }));
  // #3358: and the plans it marked to be cancelled immediately are cancelled by it (End Date today).
  await confirmationStage('commit_pending_immediate_cancellations', () => commitPendingImmediateCancellations(tx, { gymId: input.gymId, productSetId: input.productSetId, today: input.today, actor: input.actor ?? null }));

  let replaced = 0;
  // #4896: the methods staff chose on the events about to be replaced, put back on their successors.
  let chosenMethods: ChosenMethod[] = [];
  if (previousId != null) {
    chosenMethods = await chosenMethodsOfFutureEvents(tx, input.gymId, previousId, input.today);
    replaced = await confirmationStage('replace_future_billing_events', () => replaceFutureScheduledEvents(tx, { gymId: input.gymId, previousProductSetId: previousId, today: input.today }));
  }
  const { created } = await confirmationStage('generate_billing_events', () => materialiseScheduledEvents(tx, {
    gymId: input.gymId, productSetId: input.productSetId, today: input.today, cycles: input.cycles,
    actor: input.actor, afterPayment: true,
  }));
  await carryChosenMethods(tx, input.gymId, input.productSetId, chosenMethods, input.actor === undefined ? SYSTEM_ACTOR : input.actor);
  // #4570: an attempted future obligation of what this version cancelled is cancelled, not left to collect.
  if (previousId != null) {
    await confirmationStage('cancel_obsolete_billing_events', () => cancelAttemptedObsoleteEvents(tx, { gymId: input.gymId, productSetId: input.productSetId, today: input.today, actor: input.actor }));
  }
  // #1325 PR 3a: the operational assignment that access, eligibility and the
  // screens still read is a projection of this version, written here and only
  // here, in the same transaction as the activation.
  if (input.project !== false) {
    await confirmationStage('project_plan_assignments', () => projectActiveProductSet(tx, input.gymId, input.productSetId, input.actor));
  }
  // #2659 stage 3 / #2777: the Active set carries every plan the owner is cancelling at its period
  // end, for entitlement only — whatever path activated it (a cancellation closes the plan in the
  // projection just above, as `active_cancel_at_period_end`). Idempotent; nothing is billed from it.
  await confirmationStage('link_cancelling_plans', () => linkCancellingPlans(tx, input.gymId, input.productSetId));
  // #2125 stage 2: the plan snapshots follow — this version is active, its predecessor history.
  // M6b-6: the predecessor first, for the reason `activate()` gives.
  await confirmationStage('sync_plan_snapshots', async () => {
    if (previousId != null) await syncPlanSnapshot(tx, input.gymId, previousId);
    await syncPlanSnapshot(tx, input.gymId, input.productSetId);
  });
  // #4206 stage 3: the Merchandise the set's running plans include is granted now (idempotent),
  // one delivery instance per member a line names.
  const { grantPlanMerchandise } = await import('./plan-merchandise-grants');
  await confirmationStage('grant_plan_merchandise', () => grantPlanMerchandise(tx, input.gymId, input.productSetId, input.actor ?? SYSTEM_ACTOR));
  return { ...moved, eventsCreated: created, eventsReplaced: replaced };
}

export type { SimulationLine };
