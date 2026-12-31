import { settlePlanMerchandiseOnCancel } from './plan-merchandise-grants';
import { Tx } from '../infra/db';
import { syncPlanSnapshot } from './plan-snapshot-sync';
import {
  lockAssignmentRecord, moveCheckoutAssignments, openAssignmentOnSet, writeAssignmentPurchasedAt,
} from './plan-assignment-sync';
import { planSnapshotSharedSql } from './plan-snapshot-lines';
import { SYSTEM_ACTOR } from '../domain/auditActor';
import { supersedeApplications } from './one-active-plan';
import { CANCELS_AT_PERIOD_END_STATUS, cancellationStatusFor } from '../domain/assignmentStatus';
import { linkCancellingPlan } from './entitlement-plan-links';
import { assignmentOfLegacyIdSql, setOwnsAssignmentRowSql } from '../domain/planAssignments';
import { writeAssignmentLifecycle } from './assignment-lifecycle-writer';

/**
 * #1325 PR 3a — the operational assignments an Active ProductSet projects, one per plan it holds.
 * #4881 stage 1: every plan of the version is resolved on its own, from its own plan snapshot; no plan
 * stands for the set, and the order the set links them in decides nothing.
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
 *  - a plan whose snapshot names an assignment **continues** it, whether the
 *    version links the predecessor's snapshot unchanged (#2125 M4b-3) or holds
 *    its own copy of it: the copy is a new version of the same assignment;
 *  - a plan **frozen on this version** opens its own assignment and closes the
 *    ones the version left out (#1995 stage 2), which stay as history with
 *    their Promotion applications. `⋮ → Edit` opens its Draft assignment
 *    itself (`openEditedAssignmentCopy()`), and the commit supersedes the edited one;
 *  - a **plan-less** version has no assignment at all, and every one its
 *    predecessor held is closed;
 *  - coverage is each plan snapshot's own beneficiaries (#2125 stage 21).
 *
 * The projection is removed with the legacy commercial columns in the final
 * stage; nothing may start reading it as the commercial owner.
 */

interface SetRow {
  id: number;
  previous_product_set_id: number | null;
  starts_at: Date | string;
}

/** One plan of a version, as the projection reads it: its snapshot and how the version holds it. */
interface VersionPlan {
  snapshot_id: number;
  /** The assignment the snapshot names; NULL for a plan frozen on this version and not opened yet. */
  assignment_id: number | null;
  membership_plan_id: number | null;
  ends_at: Date | string | null;
  /** Another Product Set links the very same snapshot: nothing about the plan changed. */
  shared: number;
  /** The version opened the assignment itself (`setOwnsAssignmentRowSql()`): what a Draft's sync writes. */
  own: number;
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

async function loadSet(tx: Tx, gymId: string, productSetId: number): Promise<SetRow | null> {
  const { rows } = await tx.query<SetRow>(
    'SELECT id, previous_product_set_id, starts_at FROM product_sets WHERE id = ? AND gym_id = ?', [productSetId, gymId]);
  return rows[0] ?? null;
}

/** Every plan the version bills (entitlement-only links are not its plans). */
async function plansOfVersion(tx: Tx, gymId: string, productSetId: number): Promise<VersionPlan[]> {
  const { rows } = await tx.query<VersionPlan>(
    `SELECT s.id AS snapshot_id, s.anchor_plan_snapshot_id AS assignment_id, s.membership_plan_id, s.ends_at,
            ${planSnapshotSharedSql('s.id', 'j.product_set_id')} AS shared,
            (s.anchor_plan_snapshot_id IS NOT NULL AND ${setOwnsAssignmentRowSql('j', 'ps')}) AS own
       FROM product_sets ps
       JOIN product_set_plan_snapshots j ON j.product_set_id = ps.id AND j.entitlement_only = 0
       JOIN plan_snapshots s ON s.id = j.plan_snapshot_id AND s.gym_id = ps.gym_id
      WHERE ps.id = ? AND ps.gym_id = ?
      ORDER BY s.id`, [productSetId, gymId]);
  return rows;
}

/** The assignments the predecessor billed that the version links in no way (neither billed nor carried). */
async function assignmentsLeftBehind(tx: Tx, gymId: string, set: SetRow): Promise<number[]> {
  if (set.previous_product_set_id == null) return [];
  const { rows } = await tx.query<{ id: number }>(
    `SELECT DISTINCT s.anchor_plan_snapshot_id AS id
       FROM product_set_plan_snapshots j
       JOIN plan_snapshots s ON s.id = j.plan_snapshot_id AND s.gym_id = ?
      WHERE j.product_set_id = ? AND j.entitlement_only = 0 AND s.anchor_plan_snapshot_id IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM product_set_plan_snapshots cj JOIN plan_snapshots cs ON cs.id = cj.plan_snapshot_id
                         WHERE cj.product_set_id = ? AND cs.anchor_plan_snapshot_id = s.anchor_plan_snapshot_id)
      ORDER BY id`, [gymId, set.previous_product_set_id, set.id]);
  return rows.map((r) => Number(r.id));
}

/** Projects every plan of the (just activated) version onto its own operational assignment. */
export async function projectActiveProductSet(
  tx: Tx, gymId: string, productSetId: number, actorArg?: string | null,
): Promise<void> {
  // #1182: who made the move. Left out means the system did (webhook, run).
  const actor = actorArg === undefined ? SYSTEM_ACTOR : actorArg;
  const set = await loadSet(tx, gymId, productSetId);
  if (!set) return;
  const startsAt = dateOnly(set.starts_at) as string;
  const plans = await plansOfVersion(tx, gymId, productSetId);
  const leftBehind = await assignmentsLeftBehind(tx, gymId, set);

  // A plan-less version has no assignment; every one its predecessor held is closed.
  if (plans.length === 0) {
    for (const id of leftBehind) {
      const closedAs = await closeAssignment(tx, gymId, id, startsAt, actor);
      // #2125 M6b-49: a plan still running to its last paid day is carried by this set for entitlement
      // only; linked here because its snapshot does not say it is cancelling until the sync.
      if (closedAs === CANCELS_AT_PERIOD_END_STATUS) await linkCancellingPlan(tx, gymId, productSetId, id);
    }
    return;
  }

  // A snapshot that names an assignment is a version of that assignment (`anchor_plan_snapshot_id`), and
  // the assignment runs on under it: opened by this version, copied by an edit, or linked unchanged.
  // The very snapshot another version holds (#2125 M4b-3) moves nothing at all; the version's own one
  // states the plan's end date. No plan's status is touched here: a paused plan stays paused.
  for (const plan of plans) {
    if (plan.assignment_id == null || Number(plan.shared) === 1) continue;
    const id = Number(plan.assignment_id);
    await writeAssignmentLifecycle(tx, gymId, id, { endsAt: { set: dateOnly(plan.ends_at) }, actor });
    // #2125 M6b-51c-1: the purchase time is the plan snapshot's own.
    await writeAssignmentPurchasedAt(tx, gymId, id, 'fill');
  }

  // Plans frozen on this version open their own assignments. They replace what the predecessor held and
  // this version left out; a version that opens none closes nothing here, because whoever took a plan
  // out of it closes that plan on its own terms (a cancellation, a move to another payer).
  const fresh = plans.filter((p) => p.assignment_id == null);
  const replaced = new Set(fresh.length > 0 ? leftBehind : []);
  for (const plan of fresh) {
    const predecessors = await predecessorsOf(tx, gymId, plan, [...replaced], fresh.length);
    for (const id of predecessors) replaced.delete(id);
    await openSuccessor(tx, gymId, productSetId, plan, predecessors, startsAt, actor);
  }
  for (const id of replaced) await closeAssignment(tx, gymId, id, startsAt, actor, 'superseded');

  // #4471 stage 2: every plan the version opened itself becomes Active with it, each with its audit row;
  // one a caller already moved, and every running plan, is left alone.
  await moveCheckoutAssignments(tx, gymId, productSetId, { from: ['in_cart', 'pending_payment'], to: 'active' }, { actor });
}

/**
 * Which of the assignments the version left out a freshly frozen plan takes over: the one of its own
 * Membership Plan, or the only one there is when it is the only new plan. Otherwise none in particular.
 */
async function predecessorsOf(
  tx: Tx, gymId: string, plan: VersionPlan, candidates: number[], freshPlans: number,
): Promise<number[]> {
  if (candidates.length === 0) return [];
  if (candidates.length === 1 && freshPlans === 1) return candidates;
  const { rows } = await tx.query<{ id: number }>(
    `SELECT id FROM plan_snapshots WHERE gym_id = ? AND id IN (${candidates.map(() => '?').join(',')})
        AND anchor_plan_snapshot_id = id AND membership_plan_id = ? ORDER BY id LIMIT 1`,
    [gymId, ...candidates, plan.membership_plan_id]);
  return rows.map((r) => Number(r.id));
}

/**
 * #1995 stage 2 — opens a plan's own assignment, closing the ones it takes over first (so two rows never
 * hold the plan at once). It runs at activation, so a failed or abandoned payment never reaches it.
 */
async function openSuccessor(
  tx: Tx, gymId: string, productSetId: number, plan: VersionPlan, predecessors: number[], startsAt: string, actor: string | null,
): Promise<void> {
  let purchasedAt: Date | string | null = null;
  for (const id of predecessors) {
    // #2125 M6b-51d-2: the predecessor is locked and read on its anchor snapshot.
    const previous = await lockAssignmentRecord(tx, gymId, id);
    if (!previous) continue;
    let endsAt = startsAt;
    if (previous.membership_plan_id != null && previous.membership_plan_id === Number(plan.membership_plan_id)) {
      // Same plan: both rows must not count as entitled on the same day.
      const day = new Date(`${startsAt}T00:00:00Z`);
      day.setUTCDate(day.getUTCDate() - 1);
      const dayBefore = day.toISOString().slice(0, 10);
      endsAt = dayBefore < previous.starts_at ? previous.starts_at : dayBefore;
    }
    await closeAssignment(tx, gymId, id, endsAt, actor, 'superseded');
    // #2125 M6b-51c-1: the new assignment keeps its predecessor's purchase time, read off the
    // predecessor's current plan snapshot; else it is bought now.
    const { rows } = await tx.query<{ purchased_at: Date | string | null }>(
      `SELECT pa.purchased_at FROM plan_snapshots pa WHERE pa.gym_id = ? AND ${assignmentOfLegacyIdSql('?', 'pa')}`, [gymId, id]);
    purchasedAt = rows[0]?.purchased_at ?? purchasedAt;
  }
  // #3026 stage 3d-2: the plan's Promotion applications are its plan snapshot's own rows, which the
  // assignment reads through that snapshot; there is nothing to attach. A snapshot another version links
  // too is copied for this one first (`ownPlanSnapshot()`): a shared snapshot is never written.
  const { ownPlanSnapshot } = await import('./plan-snapshot-ownership');
  const snapshotId = await ownPlanSnapshot(tx, gymId, productSetId, Number(plan.snapshot_id));
  // #2125 N1: the assignment's id is its snapshot's.
  const umId = await openAssignmentOnSet(tx, gymId, productSetId, snapshotId);
  await writeAssignmentPurchasedAt(tx, gymId, umId, purchasedAt ?? 'fill');
}

/**
 * #1325 PR 3e — keeps the assignments a **Draft** (or Pending Payment) version opened in step with it.
 * Every edit of a Draft goes through the Draft writers, which write the version and its plan snapshots;
 * each assignment's end date is re-derived here from its own snapshot (#4881 stage 1), so the row is a
 * cache of the version and never written by anything else. Unlike `projectActiveProductSet()` it never
 * closes, opens or re-statuses an assignment: the Draft's rows already exist and their status is the
 * commit's.
 *
 * `edit` names who edited which assignment, and only that one records a modification; a caller that
 * leaves it out is re-deriving the cache, which is not a modification of anything.
 */
export async function syncDraftAssignment(
  tx: Tx, gymId: string, productSetId: number, edit?: { assignmentId: number; actor: string | null },
): Promise<void> {
  // #2125 stage 2: every Draft edit ends here, so the plan snapshot is re-derived here.
  await syncPlanSnapshot(tx, gymId, productSetId);
  for (const plan of await plansOfVersion(tx, gymId, productSetId)) {
    if (Number(plan.own) !== 1) continue;
    const id = Number(plan.assignment_id);
    await writeAssignmentLifecycle(tx, gymId, id, {
      endsAt: { set: dateOnly(plan.ends_at) },
      actor: edit?.assignmentId === id ? edit.actor : undefined,
    });
  }
}
