import { Tx } from '../infra/db';
import { linkedDraftSetFor } from './assignment-draft-set';
import { syncDraftAssignment } from './product-set-projection';
import { reconfigureProjected } from './product-set-bridge';
import { ownPlanSnapshot, ownAssignmentSnapshot } from './plan-snapshot-ownership';
import { productSetCarryingAssignmentSql, productSetOfLegacyAssignmentSql } from '../domain/planAssignments';
import { PlanRepriceBlocker, repriceBlockerOf } from '../domain/planRepriceBlocker';
import { moveSessionLedger } from './plan-assignment-lifecycle';

/**
 * #1325 PR 3e-2 — the Plan's *Apply new price to assigned plans* writes the new
 * regular fee onto the **version** an assignment's configuration is, not onto the
 * assignment row (which is a cache the readers no longer take its fee from):
 *
 *  - a **Draft** version is updated in place and the row re-derived;
 *  - an **Active** version is repriced as a new version (`reconfigureProjected()`:
 *    its future Scheduled events are replaced at the new price, which is what
 *    makes the new fee what is *charged* and not only what is displayed);
 *  - a **Pending Payment** or closed version is left as it was — it is locked by
 *    Save & Pay or is the record of what was billed;
 *  - an assignment with **no version** does not exist since migration 258.
 *
 * #3890: the Active path is ProductSet **and** plan-snapshot versioning. The successor version links
 * the running plan snapshot (M4b-3) and the price write owns a copy of it, so the successor holds its
 * own plan snapshot at the new fee while the previous Product Set and snapshot stay as history
 * (`superseded`). The copy reuses the history snapshot's applied Promotions
 * (`promotions_plan_snapshot_id`) rather than duplicating them, keeps every line and its Direct
 * Discount, and takes over the assignment's Session Benefit ledger (as a lifecycle copy does, M6b-4),
 * so the wallet reads the same balance from the successor. A Pending Payment version, or a refused
 * reconfiguration, is reported as `refused` with its blocker and never counted as applied.
 */

export type RepriceOutcome =
  | { outcome: 'updated' }
  | { outcome: 'skipped' }
  | { outcome: 'refused'; reason: PlanRepriceBlocker };

async function latestLinkedStatus(tx: Tx, gymId: string, userMembershipId: number): Promise<string | null> {
  const { rows } = await tx.query<{ status: string }>(
    `SELECT status FROM product_sets ps WHERE gym_id = ? AND ${productSetOfLegacyAssignmentSql('?')}
      ORDER BY id DESC LIMIT 1`,
    [gymId, userMembershipId],
  );
  return rows[0]?.status ?? null;
}

/** Writes the new regular fee on one plan snapshot the version holds as its own (#4881 stage 2: the caller names it). */
async function writePrice(tx: Tx, gymId: string, planSnapshotId: number, price: number) {
  await tx.query(
    `UPDATE plan_snapshots SET membership_fee_price = ?, base_price = ? WHERE id = ? AND gym_id = ?`,
    [price, price, planSnapshotId, gymId],
  );
}

/** #4471 stage 3 — `active` when an Active Product Set carries the assignment on any of its plans. */
async function activeStatusOfCarriedAssignment(tx: Tx, gymId: string, userMembershipId: number): Promise<string | null> {
  const { rows } = await tx.query<{ status: string }>(
    `SELECT status FROM product_sets ps WHERE gym_id = ? AND status = 'active' AND ${productSetCarryingAssignmentSql('?')} LIMIT 1`,
    [gymId, userMembershipId]);
  return rows[0]?.status ?? null;
}

export async function repriceOnVersion(tx: Tx, input: {
  gymId: string; userMembershipId: number; price: number;
  actor: { name: string | null; type?: string | null };
}): Promise<RepriceOutcome> {
  const { gymId, userMembershipId, price } = input;
  const status = await latestLinkedStatus(tx, gymId, userMembershipId)
    // #4471 stage 3: a further plan of an Active set is repriced through its own assignment too.
    ?? await activeStatusOfCarriedAssignment(tx, gymId, userMembershipId);
  if (status == null) return { outcome: 'skipped' };

  if (status === 'in_cart') {
    const draft = await linkedDraftSetFor(tx, gymId, userMembershipId);
    if (draft?.plan_snapshot_id == null) return { outcome: 'skipped' };
    // #4471 stage 3: the assignment's own plan of the cart, owned before it is written.
    await writePrice(tx, gymId, await ownPlanSnapshot(tx, gymId, draft.id, draft.plan_snapshot_id), price);
    await syncDraftAssignment(tx, gymId, draft.id, { assignmentId: Number(userMembershipId), actor: input.actor.name });
    return { outcome: 'updated' };
  }
  if (status === 'pending_payment') return { outcome: 'refused', reason: 'pending_payment' };
  if (status === 'active') {
    const out = await reconfigureProjected(tx, {
      gymId, userMembershipId, actor: input.actor,
      mutate: async (t, d) => {
        // `reconfigureProjected()` names the plan and has copied it for the new version (#3890: Promotion
        // snapshots reused, Session Benefit ledger moved, below).
        if (d.plan_snapshot_id == null) return { kind: 'not_found' as const };
        await writePrice(t, gymId, d.plan_snapshot_id, price);
        return { ok: true as const };
      },
      ownCopy: { reusePromotions: true },
      afterCopy: (t, from, to) => moveSessionLedger(t, gymId, from, to),
    });
    if (out.kind === 'ok') return { outcome: 'updated' };
    // A refusal (an unresolved payment locks the edit, a version already in flight, …) leaves the
    // assignment as it was: the caller rolls this assignment's transaction back and reports it.
    return { outcome: 'refused', reason: repriceBlockerOf(out.kind) };
  }
  return { outcome: 'skipped' };
}

/**
 * A negotiated fee keeps its agreed price; only `base_price` takes the Plan's
 * new price. It prices only the lapsed-negotiated-fee fallback of
 * `regularMembershipFee()` (#4078's audit), so it is written on whichever
 * version the assignment's configuration is.
 */
export async function refreshPlanPriceReference(tx: Tx, input: {
  gymId: string; userMembershipId: number; price: number;
}): Promise<void> {
  const target = await ownAssignmentSnapshot(tx, input.gymId, input.userMembershipId);
  if (target == null) return;
  await tx.query(
    `UPDATE plan_snapshots SET base_price = ? WHERE id = ? AND gym_id = ?`,
    [input.price, target, input.gymId],
  );
}
