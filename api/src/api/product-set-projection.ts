import { settlePlanMerchandiseOnCancel } from './plan-merchandise-grants';
import { Tx } from '../infra/db';
import { syncPlanSnapshot } from './plan-snapshot-sync';
import {
  lockAssignmentRecord, moveCheckoutAssignments, openAssignmentOnSet, writeAssignmentPurchasedAt,
} from './plan-assignment-sync';
import { primaryPlanSnapshotId, primaryPlanSnapshotSql } from './plan-snapshot-lines';
import { SYSTEM_ACTOR } from '../domain/auditActor';
import { supersedeApplications } from './one-active-plan';
import { CANCELS_AT_PERIOD_END_STATUS, cancellationStatusFor } from '../domain/assignmentStatus';
import { linkCancellingPlan } from './entitlement-plan-links';
import { assignmentOfLegacyIdSql, productSetOwnPrimaryAssignmentSql } from '../domain/planAssignments';
import { writeAssignmentLifecycle } from './assignment-lifecycle-writer';

/**
 * #1325 PR 3a — the operational assignment an Active ProductSet projects.
 *
 * The assignment (its plan snapshots; `user_memberships` until migration 458) is
 * operational only (validity, access, eligibility, coverage) and a ProductSet is
 * the commercial truth. This is the **one writer** of the assignment — written when a version activates and never edited by
 * anything else. Since PR 3e-4a it writes no benefit, Promotion or service rows
 * of its own: those are the version's, and every reader takes them through the
 * assignment's latest linked version. It is a derived read model, not a second
 * owner:
 *
 *  - `next_billing_date` is left NULL, so the assignment-driven nightly pass
 *    (which selects `next_billing_date IS NOT NULL`) never charges a projected
 *    assignment; the persisted events of the ProductSet are what bill;
 *  - a new version that **changed** its plan opens its own assignment and closes
 *    the previous one (#1995 stage 2), so the predecessor and its Promotion
 *    applications stay as history; one that reuses the predecessor's plan
 *    unchanged — the same snapshot, linked (#2125 M4b-3) — keeps the
 *    predecessor's assignment, since the contract did not move;
 *  - a **plan-less** version has no assignment at all, and a previous one is
 *    closed;
 *  - coverage is each plan snapshot's own beneficiaries (#2125 stage 21).
 *
 * The projection is removed with the legacy commercial columns in the final
 * stage; nothing may start reading it as the commercial owner.
 */

interface SetRow {
  id: number;
  gym_id: string;
  owner_member_id: number;
  previous_product_set_id: number | null;
  membership_plan_id: number | null;
  starts_at: Date | string;
  ends_at: Date | string | null;
  user_membership_id: number | null;
  created_by: string | null;
  membership_fee_price: string | number | null;
  free_periods: number | null;
  paid_periods: number | null;
  bonus_periods: number | null;
  pay_beforehand_periods: number | null;
  auto_renew: number | null;
  personal_fee_benefit_action: string | null;
  personal_fee_benefit_value: string | number | null;
  cadence_interval: number | null;
  cadence_unit: string | null;
  discount_reason: string | null;
  discount_expires_at: Date | string | null;
}

const dateOnly = (v: unknown): string | null =>
  v == null ? null : (v instanceof Date ? v.toISOString() : String(v)).slice(0, 10);

export async function closeAssignment(
  tx: Tx, gymId: string, id: number, endsAt: string, actor: string | null,
  /** `superseded` when a successor takes the plan over, `cancelled` when the member is left with none (#1991). */
  closedAs: 'cancelled' | 'superseded' = 'cancelled',
): Promise<string | null> {
  // #2125 M6b-51d-2: locked and read on the assignment's anchor snapshot.
  const locked = await lockAssignmentRecord(tx, gymId, id,
    { statusIn: ['active', 'to_be_canceled', 'paused', 'pending_payment', 'in_cart'] });
  if (!locked) return null;
  // #2659 stage 2: a member's cancellation keeps the plan running to its last
  // paid day (`ends_at`) as `active_cancel_at_period_end` when that day is today
  // or later; the end-of-period sweep moves it to `cancelled` afterwards.
  const current = dateOnly(locked.ends_at);
  const newEndsAt = current != null && current < endsAt ? current : endsAt;
  const status = closedAs === 'superseded'
    ? 'superseded'
    : cancellationStatusFor(newEndsAt, new Date().toISOString().slice(0, 10));
  await writeAssignmentLifecycle(tx, gymId, id, {
    status, closedAt: 'keep_or_now', endsAt: { set: newEndsAt }, actor,
  });
  if (closedAs === 'superseded') await supersedeApplications(tx, gymId, id, actor);
  // #4206 stage 3: a cancelled plan's Merchandise still awaiting delivery ends with it (a superseded
  // one's grants are carried by its successor, `grantPlanMerchandise()`).
  else await settlePlanMerchandiseOnCancel(tx, gymId, id, actor);
  // A transition is an audit row (#1325 PR 3, A4), whichever path made it.
  const { recordStatusChange } = await import('./billing-events');
  await recordStatusChange(tx, {
    gymId, userMembershipId: id, memberId: Number(locked.member_id),
    previousStatus: locked.status, newStatus: status, source: 'system', actorUserId: null,
  });
  return status;
}

const SET_SELECT = `
  SELECT ps.id, ps.gym_id, ps.owner_member_id, ps.previous_product_set_id,
         ps.membership_plan_id, ps.starts_at, ps.ends_at,
         ${productSetOwnPrimaryAssignmentSql('ps')} AS user_membership_id,
         ps.created_by,
         snap.membership_fee_price, snap.free_periods, snap.paid_periods, snap.bonus_periods,
         snap.pay_beforehand_periods, snap.auto_renew,
         snap.personal_fee_benefit_action, snap.personal_fee_benefit_value,
         snap.discount_reason, snap.discount_expires_at,
         sch.cadence_interval, sch.cadence_unit
    FROM product_sets ps
    LEFT JOIN product_set_plan_snapshots psj ON psj.product_set_id = ps.id AND psj.entitlement_only = 0
    LEFT JOIN plan_snapshots snap ON snap.id = psj.plan_snapshot_id
    LEFT JOIN product_set_schedules sch ON sch.id = snap.schedule_id
   WHERE ps.id = ? AND ps.gym_id = ?`;

async function loadSet(tx: Tx, gymId: string, productSetId: number): Promise<SetRow | null> {
  const { rows } = await tx.query<SetRow>(SET_SELECT, [productSetId, gymId]);
  return rows[0] ?? null;
}

/**
 * Whether the version's primary plan snapshot is the predecessor's own — linked by
 * `previous_product_set_id` too — and the contract of the predecessor's assignment.
 */
async function reusesPredecessorsContract(
  tx: Tx, gymId: string, set: SetRow, previousUmId: number,
): Promise<boolean> {
  if (set.previous_product_set_id == null) return false;
  const primary = await primaryPlanSnapshotId(tx, gymId, Number(set.id));
  if (primary == null) return false;
  const { rows } = await tx.query<{ n: number }>(
    `SELECT COUNT(*) AS n FROM plan_snapshots s
       JOIN product_set_plan_snapshots prev ON prev.plan_snapshot_id = s.id AND prev.product_set_id = ? AND prev.entitlement_only = 0
      WHERE s.id = ? AND s.gym_id = ? AND s.anchor_plan_snapshot_id = ?`,
    [set.previous_product_set_id, primary, gymId, previousUmId]);
  return Number(rows[0]?.n ?? 0) > 0;
}

/** #4471 stage 3 — whether the assignment is the one the version's first plan snapshot names. */
async function isFirstPlanAssignment(tx: Tx, gymId: string, productSetId: number, umId: number): Promise<boolean> {
  const primary = await primaryPlanSnapshotId(tx, gymId, productSetId);
  if (primary == null) return true;
  const { rows } = await tx.query<{ anchor: number | null }>(
    'SELECT anchor_plan_snapshot_id AS anchor FROM plan_snapshots WHERE id = ? AND gym_id = ?', [primary, gymId]);
  return rows[0]?.anchor == null || Number(rows[0].anchor) === umId;
}

/** Projects the (just activated) version onto its operational assignment. */
export async function projectActiveProductSet(
  tx: Tx, gymId: string, productSetId: number, actorArg?: string | null,
  continuesAssignmentId?: number | null,
): Promise<number | null> {
  const actor = actorArg === undefined ? SYSTEM_ACTOR : actorArg;
  const umId = await projectVersionAssignment(tx, gymId, productSetId, actor, continuesAssignmentId);
  // #4471 stage 2: every other plan the version opened as an assignment of its own (a cart's further
  // plans) becomes Active with it; the one projected above, and every running plan, is left alone.
  await moveCheckoutAssignments(tx, gymId, productSetId, { from: ['in_cart', 'pending_payment'], to: 'active' }, { actor });
  return umId;
}

async function projectVersionAssignment(
  tx: Tx, gymId: string, productSetId: number, actorArg: string | null,
  /**
   * #4471 stage 1 — the assignment this version is explicitly the new version of (the bridge's
   * in-place edit of a running plan, whose Draft may have copied the plan's snapshot). Without it the
   * version continues only its own Draft assignment or a predecessor's plan it links unchanged.
   */
  continuesAssignmentId?: number | null,
): Promise<number | null> {
  // #1182: who made the move. Left out means the system did (webhook, run).
  const actor = actorArg;
  const set = await loadSet(tx, gymId, productSetId);
  if (!set) return null;
  if (set.user_membership_id == null && continuesAssignmentId != null) set.user_membership_id = continuesAssignmentId;

  // The assignment of the version this one replaced, if any.
  let previousUmId: number | null = set.user_membership_id != null ? Number(set.user_membership_id) : null;
  let previousPlanId: number | null = null;
  if (previousUmId == null && set.previous_product_set_id != null) {
    // #2125 M6b-43: the predecessor's link is read off its anchor, as the set's own is (SET_SELECT).
    // #4471 stage 12: the version's first plan continues the predecessor's first plan, so the
    // assignment read is the one that plan's own snapshot names (`primaryPlanSnapshotSql()`), never a
    // primary-assignment reader; a further plan of either version is moved by `moveCheckoutAssignments()`
    // or kept by its own link.
    const { rows: prev } = await tx.query<{ user_membership_id: number | null }>(
      `SELECT fp.anchor_plan_snapshot_id AS user_membership_id
         FROM product_sets prev
         JOIN plan_snapshots fp ON fp.id = ${primaryPlanSnapshotSql('prev.id', 'prev.gym_id')}
        WHERE prev.id = ? AND prev.gym_id = ?`,
      [set.previous_product_set_id, gymId]);
    previousUmId = prev[0]?.user_membership_id != null ? Number(prev[0].user_membership_id) : null;
  }
  if (previousUmId != null) {
    // #2125 M6b-51d-2: the predecessor is locked and read on its anchor snapshot.
    const prevAssignment = await lockAssignmentRecord(tx, gymId, previousUmId);
    previousPlanId = prevAssignment?.membership_plan_id ?? null;
  }
  const startsAt = dateOnly(set.starts_at) as string;

  // A plan-less version has no assignment; a previous one is closed.
  if (set.membership_plan_id == null) {
    if (previousUmId != null) {
      const closedAs = await closeAssignment(tx, gymId, previousUmId, startsAt, actor);
      // #2125 M6b-49: a plan still running to its last paid day is carried by this set for entitlement
      // only; linked here because its snapshot does not say it is cancelling until the sync.
      if (closedAs === CANCELS_AT_PERIOD_END_STATUS) await linkCancellingPlan(tx, gymId, productSetId, previousUmId);
    }
    return null;
  }

  // The version's own Draft assignment (the Admin creates it set-first, PR 3e)
  // is activated in place: it is this version's row, not a predecessor's.
  // #2125 M4b-3: so is the predecessor's assignment when this version reuses its
  // plan **unchanged** — the primary plan snapshot is the predecessor's own (a
  // link, never a copy, since `cloneConfiguration()` links) and that snapshot is
  // the contract of the predecessor's assignment. Nothing about the plan moved,
  // so the assignment continues rather than being closed for a same-plan
  // successor; a plan the version edited was copied for it (`ownPlanSnapshot()`),
  // names no predecessor link, and opens its own assignment below as before.
  const continuedUmId = set.user_membership_id == null && previousUmId != null
    && await reusesPredecessorsContract(tx, gymId, set, previousUmId) ? previousUmId : null;
  if (set.user_membership_id != null || continuedUmId != null) {
    const umId = Number(set.user_membership_id ?? continuedUmId);
    // The end date always moves; a plan that is over keeps its status and its purchase time.
    // #4471 stage 3: the version's end date is its first plan's; a further plan the version continues
    // (an edit addressed to it) keeps its own end date.
    if (await isFirstPlanAssignment(tx, gymId, productSetId, umId)) {
      await writeAssignmentLifecycle(tx, gymId, umId, { endsAt: { set: dateOnly(set.ends_at) }, actor });
    }
    await writeAssignmentLifecycle(tx, gymId, umId, {
      status: 'active', actor,
      notFrom: ['active_cancel_at_period_end', 'cancelled', 'expired', 'superseded'],
    });
    // #2125 M6b-51c-1: the purchase time is the plan snapshot's own.
    await writeAssignmentPurchasedAt(tx, gymId, umId, 'fill');
    return umId;
  }

  // #1995 stage 2: every successor opens its own assignment — a same-plan one
  // included — and the predecessor stays behind as history with its own
  // Promotion applications. The predecessor is closed first, so the one-active
  // index is never held by two rows; this runs at activation (payment settled),
  // so a failed or abandoned payment never reaches it.
  if (previousUmId != null) {
    // #2125 M6b-28: the predecessor's start date is its current plan snapshot's.
    const { rows: prev } = await tx.query<{ starts_at: Date | string }>(
      `SELECT pa.starts_at FROM plan_snapshots pa WHERE pa.gym_id = ? AND ${assignmentOfLegacyIdSql('?', 'pa')}`,
      [gymId, previousUmId]);
    let endsAt = startsAt;
    if (previousPlanId === Number(set.membership_plan_id) && prev[0]) {
      // Same plan: both rows must not count as entitled on the same day.
      const day = new Date(`${startsAt}T00:00:00Z`);
      day.setUTCDate(day.getUTCDate() - 1);
      const dayBefore = day.toISOString().slice(0, 10);
      const prevStart = dateOnly(prev[0].starts_at) as string;
      endsAt = dayBefore < prevStart ? prevStart : dayBefore;
    }
    await closeAssignment(tx, gymId, previousUmId, endsAt, actor, 'superseded');
  }
  // #2125 M6b-51c-1: the new assignment keeps its predecessor's purchase time, read off the
  // predecessor's current plan snapshot (never `user_memberships`), else it is bought now. One value,
  // so the legacy dual-write and the snapshot cannot differ by a clock tick.
  const { rows: bought } = await tx.query<{ purchased_at: Date | string }>(
    `SELECT COALESCE((SELECT pa.purchased_at FROM plan_snapshots pa
                       WHERE pa.gym_id = ? AND ${assignmentOfLegacyIdSql('?', 'pa')}), UTC_TIMESTAMP()) AS purchased_at`,
    [gymId, previousUmId]);
  const purchasedAt = bought[0].purchased_at;
  // #3026 stage 3d-2: the plan's Promotion applications are its plan snapshot's own rows, which the
  // assignment reads through that snapshot; there is nothing to attach.
  // #2125 N1: the assignment is opened on the set's plan snapshot; its id is that snapshot's.
  const umId = await openAssignmentOnSet(tx, gymId, productSetId);
  await writeAssignmentPurchasedAt(tx, gymId, umId, purchasedAt);
  return umId;
}

/**
 * #1325 PR 3e — keeps the assignment row of a **Draft** (or Pending Payment)
 * version in step with it. The Admin's Draft assignment is created set-first and
 * every edit of it goes through the Draft writers; the commercial columns and the
 * assignment-keyed copies the readers still use are re-derived from the version
 * here, so the row is a cache of the version and never written by anything else.
 * Unlike `projectActiveProductSet()` it never closes, opens or re-statuses an
 * assignment: the Draft's row already exists and its status is the commit's.
 * The cadence is deliberately not copied: a Draft's Billing frequency is frozen
 * from its Plan at creation and cannot be edited, while the chain's schedule may
 * carry an earlier plan's cadence (a schedule keeps the chain's identity).
 */
export async function syncDraftAssignment(
  tx: Tx, gymId: string, productSetId: number, actor?: string | null,
): Promise<void> {
  const set = await loadSet(tx, gymId, productSetId);
  // #2125 stage 2: every Draft edit ends here, so the plan snapshot is re-derived here.
  await syncPlanSnapshot(tx, gymId, productSetId);
  if (!set || set.user_membership_id == null) return;
  const umId = Number(set.user_membership_id);
  // A caller that passes the actor is an edit of the Draft (recorded as the
  // row's modification); one that does not is re-deriving the cache of a row it
  // has just created, which is not a modification of anything.
  const touched = actor !== undefined;
  await writeAssignmentLifecycle(tx, gymId, umId, {
    endsAt: { set: dateOnly(set.ends_at) },
    actor: touched ? (actor ?? null) : undefined,
  });
}
