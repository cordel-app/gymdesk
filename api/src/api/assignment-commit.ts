import { planSnapshotInheritedSql, promotionHolderSql } from './plan-snapshot-lines';
import { confirmationStage } from '../infra/cartConfirmation';
import { assertPlanOnePerMember } from './one-per-member';
import { Tx } from '../infra/db';
import { recordStatusChange } from './billing-events';
import { ConflictResolution, LiveAssignment, addSharesOwnerChain, supersedeStartsAtError } from '../domain/oneActivePlan';
import { findLiveAssignmentsForMembers, supersedeLiveAssignments } from './one-active-plan';
import { importAssignmentAsProductSet } from './product-set-bridge';
import { mergeActiveVersionIntoDraft } from './plan-snapshot-add';
import { ASSIGNMENT_BENEFICIARIES } from '../domain/assignmentBeneficiaries';
import { assignmentReplacementOf, lockAssignmentRecord, lockAssignmentsCovering, writeAssignmentPurchasedAt, writeAssignmentReplacement } from './plan-assignment-sync';
import { assignmentOfLegacyIdSql, editedAssignmentSql, productSetOfLegacyAssignmentSql } from '../domain/planAssignments';
import { writeAssignmentLifecycle } from './assignment-lifecycle-writer';

/**
 * #1108 — the one place an assignment is **committed**.
 *
 * Stage 1 put the `draft → active` transition in `POST /user-memberships/:id/activate`;
 * stage 2 adds the state between the two and three more callers of the same
 * commit, so the transition lives here and every caller runs the very same
 * steps under the very same lock:
 *
 *   - `POST /:id/save-and-pay`   draft → pending_payment  (`submitForPayment`,
 *                                 the point of no return: the configuration is
 *                                 locked and the payment is collected around it)
 *   - the payment webhook        pending_payment → active (card: the provider
 *                                 confirmed the money)
 *   - `POST /:id/record-payment` pending_payment → active (cash: the staff did)
 *   - `POST /:id/activate`       draft → active           (no payment to wait
 *                                 for — a free plan, or a staff shortcut)
 *
 * #956's one-plan rule is enforced on **both** moves out of Draft: Save & Pay
 * asks it (and answers the 409 the replacement dialog is drawn from) so the
 * staff member confirms the replacement *before* the member is asked to pay,
 * and the activation supersedes whatever is still live then with that
 * confirmation taken as given — the money has arrived, and a plan that cannot
 * become the member's would leave them paid-up and planless. Nothing is
 * superseded at Save & Pay time: a payment that never arrives must leave the
 * member's current plan exactly as it was.
 */

export const PENDING_PAYMENT_STATUS = 'pending_payment';
export const DRAFT_STATUS = 'in_cart';

interface CommitInput {
  gymId: string;
  userMembershipId: number | string;
  /** The statuses the row may be in for this move; anything else is `not_committable`. */
  fromStatuses: readonly string[];
  /**
   * #2125: `'replace'` supersedes the member's live plans, `'add'` commits beside
   * them, `null` answers `conflict` instead. A payment settling a Pending Payment
   * row passes `null` and the row's own `replace_on_activation` — recorded at
   * Save & Pay — says what staff chose then.
   */
  resolution: ConflictResolution | null;
  source: string;
  actorUserId: string | null;
  /**
   * #1182: the plain-text actor snapshot (`resolveRequestActor()`, or `System`
   * for the payment webhook) written as the assignment's `modified_by`.
   */
  actor: string | null;
}

export type CommitOutcome =
  | { kind: 'not_found' }
  | { kind: 'not_committable'; status: string }
  | { kind: 'conflict'; conflicts: LiveAssignment[] }
  | { kind: 'pending_conflict'; pendingIds: number[] }
  | { kind: 'bad_date'; message: string }
  | { kind: 'add_unsupported' }
  | { kind: 'committed'; previousStatus: string; memberId: number; superseded: number[] };

async function lockAssignment(tx: Tx, gymId: string, id: number | string) {
  // #2125 M6b-51d-2: the assignment is locked and read on its anchor snapshot, never on user_memberships.
  const row = await lockAssignmentRecord(tx, gymId, id);
  if (!row) return null;
  // #2125 M6b-35: the replacement (whether and which plan) is the assignment's plan snapshot's,
  // read after the anchor is locked so it is the one this transaction's writers left.
  const replacement = await assignmentReplacementOf(tx, gymId, Number(row.id));
  // #4471 stage 3: an `⋮ → Edit` Draft replaces the assignment it is a copy of, and only that one: the
  // other plans of the edited Product Set are live plans of the same owner, but this Draft carries them
  // unchanged, so a Replace must not supersede them. Read off the Draft's lineage (`editedAssignmentSql()`).
  let replaces = replacement.replacesUserMembershipId;
  if (replaces == null) {
    const { rows: edited } = await tx.query<{ id: number | null }>(
      `SELECT ${editedAssignmentSql('?', '?')} AS id`, [Number(row.id), gymId]);
    replaces = edited[0]?.id != null ? Number(edited[0].id) : null;
  }
  return {
    ...row,
    replace_on_activation: replacement.replaceOnActivation ? 1 : 0,
    replaces_user_membership_id: replaces,
  };
}

/**
 * The live plans of **every Member this assignment covers** (#956 Q4), the
 * assignment itself excluded — it is not live, so it never conflicts with
 * itself. The owner is unioned in because a row written before #374's
 * covered-member table may carry no the coverage (`ASSIGNMENT_BENEFICIARIES`) row at all.
 */
async function coveredMemberIds(tx: Tx, gymId: string, row: { id: number; member_id: number }): Promise<number[]> {
  const { rows: coveredRows } = await tx.query<{ member_id: number }>(
    `SELECT member_id FROM ${ASSIGNMENT_BENEFICIARIES} umm WHERE user_membership_id = ? AND gym_id = ?`,
    [row.id, gymId],
  );
  return [...new Set([Number(row.member_id), ...coveredRows.map((r) => Number(r.member_id))])];
}

async function liveConflicts(tx: Tx, gymId: string, row: { id: number; member_id: number }): Promise<LiveAssignment[]> {
  return findLiveAssignmentsForMembers(tx, gymId, await coveredMemberIds(tx, gymId, row), { excludeUserMembershipIds: [Number(row.id)] });
}

/**
 * A **pending** row of another assignment covering one of the same members is
 * a conflict of its own kind: it is never superseded (it is not live), but a
 * second plan committed beside it would meet, at its own activation, a
 * conflict nobody confirmed — so the second commit is refused outright until
 * the pending one is paid or discarded.
 */
async function pendingConflicts(tx: Tx, gymId: string, row: { id: number; member_id: number }): Promise<number[]> {
  const ids = await coveredMemberIds(tx, gymId, row);
  // #2125 M6b-51d-3: locked on the anchor snapshots, never on `user_memberships`.
  const rows = await lockAssignmentsCovering(tx, gymId, ids, [PENDING_PAYMENT_STATUS], { excludeUserMembershipIds: [Number(row.id)] });
  return rows.map((r) => Number(r.id)).sort((a, b) => a - b);
}

/**
 * "Add" (#2125 stage 13): finds the owner's active version and the Draft this assignment is linked
 * to — the Draft a successor of the owner's history — and merges the first into the second. `false` when the shape is not that
 * (no Draft, a Draft outside the owner's chain, no active plan version): the caller refuses the add.
 */
async function mergeOwnerVersionForAdd(
  tx: Tx, gymId: string, row: { id: number; member_id: number }, excludeUserMembershipIds: readonly number[] = [],
): Promise<boolean> {
  const { rows: drafts } = await tx.query<any>(
    `SELECT id, owner_member_id, previous_product_set_id FROM product_sets ps
      WHERE gym_id = ? AND ${productSetOfLegacyAssignmentSql('?')} AND status IN ('in_cart','pending_payment')
      ORDER BY id DESC LIMIT 1 FOR UPDATE`,
    [gymId, row.id]);
  const { rows: actives } = await tx.query<any>(
    `SELECT ps.id FROM product_sets ps
      WHERE ps.gym_id = ? AND ps.owner_member_id = ? AND ps.status = 'active'
        AND EXISTS (SELECT 1 FROM product_set_plan_snapshots j WHERE j.product_set_id = ps.id AND j.entitlement_only = 0)
      FOR UPDATE`,
    [gymId, row.member_id]);
  const draft = drafts[0]; const active = actives[0];
  // #2125 M5d-2: "in the owner's chain" is the Draft's own history — it was opened as the successor of
  // the owner's Active set (`previous_product_set_id`), which only its own activation can supersede.
  if (!draft || !active || Number(draft.owner_member_id) !== Number(row.member_id)
    || draft.previous_product_set_id == null) return false;
  // A Save & Pay merges when it is submitted and the payment's commit comes back here: merging twice
  // would duplicate every plan, so a Draft that already carries inherited snapshots is left as it is.
  const { rows: merged } = await tx.query<any>(
    `SELECT 1 FROM product_set_plan_snapshots psj JOIN plan_snapshots s ON s.id = psj.plan_snapshot_id
      WHERE s.gym_id = ? AND psj.product_set_id = ? AND psj.entitlement_only = 0
        AND ${planSnapshotInheritedSql('s', 'psj.product_set_id')} LIMIT 1`,
    [gymId, draft.id]);
  if (merged.length > 0) return true;
  await mergeActiveVersionIntoDraft(tx, gymId, Number(active.id), Number(draft.id), { excludeUserMembershipIds });
  return true;
}

/**
 * #2125 stage 20 — which live assignments a Replace cancels: the one the Draft was raised to
 * replace (`replaces_user_membership_id`, set by `assign-new-plan`) when it is still live, else —
 * a Draft created another way, or whose target is gone — every one in the way, as before.
 */
export function replacementTargets(found: LiveAssignment[], replacesId: number | null | undefined): LiveAssignment[] {
  if (replacesId != null) {
    const named = found.filter((c) => Number(c.id) === Number(replacesId));
    if (named.length > 0) return named;
  }
  return found;
}

/**
 * #4704 — whether the assignment's own Draft already carries every plan in the way, linked unchanged: a
 * cart *+ Add Membership Plan* opened. Its content is the Add, so there is nothing left to ask.
 */
async function draftCarriesAll(tx: Tx, gymId: string, assignmentId: number, found: LiveAssignment[]): Promise<boolean> {
  const { rows } = await tx.query<{ id: number }>(
    `SELECT s.anchor_plan_snapshot_id AS id
       FROM product_sets ps
       JOIN product_set_plan_snapshots j ON j.product_set_id = ps.id AND j.entitlement_only = 0
       JOIN plan_snapshots s ON s.id = j.plan_snapshot_id AND s.gym_id = ps.gym_id
      WHERE ps.gym_id = ? AND ${productSetOfLegacyAssignmentSql('?')} AND ps.status = 'in_cart'`,
    [gymId, assignmentId]);
  const carried = new Set(rows.map((r) => Number(r.id)));
  return found.every((c) => carried.has(Number(c.id)));
}

/** The owner's own plans that stay live when only `targets` are replaced (they need merging in). */
function survivingOwnPlans(found: LiveAssignment[], targets: LiveAssignment[], ownerMemberId: number): LiveAssignment[] {
  const gone = new Set(targets.map((t) => Number(t.id)));
  return found.filter((c) => !gone.has(Number(c.id)) && Number(c.owner_member_id) === Number(ownerMemberId));
}

/** `draft → active` or `pending_payment → active`, superseding on `confirm`. */
export async function commitAssignment(tx: Tx, input: CommitInput): Promise<CommitOutcome> {
  return confirmationStage('commit_assignment', () => runCommitAssignment(tx, input),
    { gymId: input.gymId, userMembershipId: Number(input.userMembershipId) });
}

async function runCommitAssignment(tx: Tx, input: CommitInput): Promise<CommitOutcome> {
  const row = await lockAssignment(tx, input.gymId, input.userMembershipId);
  if (!row) return { kind: 'not_found' };
  if (!input.fromStatuses.includes(row.status)) return { kind: 'not_committable', status: row.status };
  // #2125: a plan awaiting payment only stands in the way of a *replacement*; adding beside it is fine.
  const pending = (input.resolution ?? (row.replace_on_activation ? 'replace' : null)) === 'replace'
    ? await pendingConflicts(tx, input.gymId, row) : [];
  if (pending.length > 0) return { kind: 'pending_conflict', pendingIds: pending };

  const found = await liveConflicts(tx, input.gymId, row);
  let resolution = input.resolution ?? (Number(row.replace_on_activation) === 1 ? 'replace' : null);
  // #2125 stage 20: a Draft raised from one plan's row replaces that plan, not every one in the way.
  const targets = replacementTargets(found, row.replaces_user_membership_id);
  if (found.length > 0 && !resolution && !(row.status === PENDING_PAYMENT_STATUS)) {
    if (!(await draftCarriesAll(tx, input.gymId, Number(row.id), targets))) return { kind: 'conflict', conflicts: targets };
    resolution = 'add';
  }
  // #2125 stage 13: an explicit 'add' beside the owner's own live plan merges the active version
  // into this assignment's Draft, so activating it supersedes the version without ending any
  // billing it carried (stage 4 refused this).
  if (input.resolution === 'add' && addSharesOwnerChain(found, row.member_id)) {
    const merged = await mergeOwnerVersionForAdd(tx, input.gymId, row);
    if (!merged) return { kind: 'add_unsupported' };
  }
  // A Pending Payment row was asked at Save & Pay; with no recorded choice it was an add.
  const conflicts = resolution === 'replace' ? targets : [];
  // #2607 stage 2: One per Member is asked before a Draft becomes the member's plan (the plans a
  // Replace supersedes do not count); a Pending Payment row was asked at Save & Pay and is never
  // refused once the money has arrived.
  if (row.status === DRAFT_STATUS) {
    await assertPlanOnePerMember(tx, input.gymId, Number(row.id), conflicts.map((c) => Number(c.id)));
  }
  // Replacing some of the owner's plans while others stay: those others are merged into this Draft
  // (without the replaced ones), exactly as an Add does, or activating it would end their billing.
  if (conflicts.length > 0 && survivingOwnPlans(found, conflicts, row.member_id).length > 0) {
    const merged = await mergeOwnerVersionForAdd(tx, input.gymId, row, conflicts.map((c) => c.id));
    if (!merged) return { kind: 'add_unsupported' };
  }
  if (conflicts.length > 0) {
    const dateError = supersedeStartsAtError(row.starts_at, conflicts);
    if (dateError) return { kind: 'bad_date', message: dateError };
    await supersedeLiveAssignments(tx, {
      gymId: input.gymId, conflicts, newStartsAt: row.starts_at,
      source: input.source, actorUserId: input.actorUserId, actor: input.actor,
    });
    // #3629 stage 3: the commit records that it replaced, so the activation's line sync does not
    // count the plans it supersedes as already holding its One per Member Products.
    await writeAssignmentReplacement(tx, input.gymId, Number(row.id), { replaceOnActivation: true });
  }

  const rowCount = await writeAssignmentLifecycle(tx, input.gymId, Number(row.id), {
    status: 'active', from: row.status, actor: input.actor,
  });
  if (rowCount === 0) return { kind: 'not_committable', status: row.status };
  // #2125 M6b-51c-1: the purchase time is the plan snapshot's own.
  await writeAssignmentPurchasedAt(tx, input.gymId, Number(row.id), 'fill');
  await recordStatusChange(tx, {
    gymId: input.gymId, userMembershipId: Number(row.id), memberId: Number(row.member_id),
    previousStatus: row.status, newStatus: 'active',
    source: input.source, actorUserId: input.actorUserId,
  });
  // #1325 PR 3: the committed assignment is handed over to a ProductSet version
  // in this same transaction — from here its obligations are the set's
  // persisted events, which the nightly run executes.
  await importAssignmentAsProductSet(tx, input.gymId, Number(row.id), { actor: input.actor });
  return { kind: 'committed', previousStatus: row.status, memberId: Number(row.member_id), superseded: conflicts.map((c) => c.id) };
}

export type SubmitOutcome =
  | { kind: 'not_found' }
  | { kind: 'not_committable'; status: string }
  | { kind: 'conflict'; conflicts: LiveAssignment[] }
  | { kind: 'pending_conflict'; pendingIds: number[] }
  | { kind: 'bad_date'; message: string }
  | { kind: 'add_unsupported' }
  | { kind: 'submitted'; memberId: number };

/**
 * `draft → pending_payment` — Save & Pay's half. The one-plan rule is asked
 * here so the replacement is confirmed before the member pays, but nothing is
 * superseded yet: that is the activation's, once the money has arrived.
 */
export async function submitForPayment(tx: Tx, input: Omit<CommitInput, 'fromStatuses'>): Promise<SubmitOutcome> {
  return confirmationStage('submit_assignment_for_payment', () => runSubmitForPayment(tx, input),
    { gymId: input.gymId, userMembershipId: Number(input.userMembershipId) });
}

async function runSubmitForPayment(tx: Tx, input: Omit<CommitInput, 'fromStatuses'>): Promise<SubmitOutcome> {
  const row = await lockAssignment(tx, input.gymId, input.userMembershipId);
  if (!row) return { kind: 'not_found' };
  if (row.status !== DRAFT_STATUS) return { kind: 'not_committable', status: row.status };
  // #2487: a Draft reads Promotions from the live `promotions` row, so Save & Pay
  // revalidates each standing application against it. The snapshot (written when
  // the Promotion was applied) is the agreement, not the current eligibility.
  const { rows: ineligible } = await tx.query<any>(
    // #3026 stage 3c-2: the standing applications are the assignment's current plan snapshot's own rows.
    `SELECT p.name FROM plan_snapshots pa
       JOIN plan_promotion_snapshots pps
         ON pps.plan_snapshot_id = ${promotionHolderSql('pa.id')} AND pps.gym_id = pa.gym_id
       JOIN promotions p ON p.id = pps.promotion_id
      WHERE ${assignmentOfLegacyIdSql('?', 'pa')} AND pa.gym_id = ? AND pps.status = 'applied'
        AND (p.lifecycle_status <> 'active'
             OR (p.starts_at IS NOT NULL AND p.starts_at > UTC_TIMESTAMP())
             OR (p.ends_at IS NOT NULL AND p.ends_at < UTC_TIMESTAMP()))`,
    [row.id, input.gymId],
  );
  if (ineligible.length > 0) {
    throw Object.assign(
      new Error(`Promotion no longer applicable: ${ineligible.map((r: any) => r.name).join(', ')}. Remove it to continue.`),
      { status: 409 },
    );
  }

  const pending = input.resolution === 'replace' ? await pendingConflicts(tx, input.gymId, row) : [];
  if (pending.length > 0) return { kind: 'pending_conflict', pendingIds: pending };

  const conflicts = await liveConflicts(tx, input.gymId, row);
  if (conflicts.length > 0) {
    // #2125 stage 20: a Draft raised from one plan's row replaces that plan (see `replacementTargets`).
    const targets = replacementTargets(conflicts, row.replaces_user_membership_id);
    if (!input.resolution && !(await draftCarriesAll(tx, input.gymId, Number(row.id), targets))) {
      return { kind: 'conflict', conflicts: targets };
    }
    // #2125 stage 14: an add merges the active version into the Draft before it is submitted, so the
    // initial charge it writes is the added plan's alone and the payment activates the merged version.
    if (input.resolution === 'add' && addSharesOwnerChain(conflicts, row.member_id)) {
      if (!(await mergeOwnerVersionForAdd(tx, input.gymId, row))) return { kind: 'add_unsupported' };
    }
    if (input.resolution === 'replace') {
      const dateError = supersedeStartsAtError(row.starts_at, targets);
      if (dateError) return { kind: 'bad_date', message: dateError };
      // The plans that stay are merged now, so the initial charge is the new plan's alone.
      if (survivingOwnPlans(conflicts, targets, row.member_id).length > 0) {
        if (!(await mergeOwnerVersionForAdd(tx, input.gymId, row, targets.map((c) => c.id)))) {
          return { kind: 'add_unsupported' };
        }
      }
    }
  }

  // #2607 stage 2: a plan that would give a beneficiary a second One per Member Product is refused
  // here, before the member pays; the plans a Replace will supersede do not count.
  const replaced = input.resolution === 'replace' && conflicts.length > 0
    ? replacementTargets(conflicts, row.replaces_user_membership_id).map((c) => Number(c.id)) : [];
  await assertPlanOnePerMember(tx, input.gymId, Number(row.id), replaced);

  const rowCount = await writeAssignmentLifecycle(tx, input.gymId, Number(row.id), {
    status: PENDING_PAYMENT_STATUS, from: DRAFT_STATUS, actor: input.actor,
  });
  if (rowCount === 0) return { kind: 'not_committable', status: row.status };
  // #2125 M6b-35: the choice the activation reads back (`lockAssignment()`) is the snapshot's.
  await writeAssignmentReplacement(tx, input.gymId, Number(row.id), { replaceOnActivation: input.resolution === 'replace' });
  await recordStatusChange(tx, {
    gymId: input.gymId, userMembershipId: Number(row.id), memberId: Number(row.member_id),
    previousStatus: DRAFT_STATUS, newStatus: PENDING_PAYMENT_STATUS,
    source: input.source, actorUserId: input.actorUserId,
  });
  // #1325 PR 3b: the Pending Payment version exists from here, with its initial
  // Billing Event, so every payment raised for this row is an attempt on it.
  await importAssignmentAsProductSet(tx, input.gymId, Number(row.id), { pending: true, actor: input.actor });
  return { kind: 'submitted', memberId: Number(row.member_id) };
}
