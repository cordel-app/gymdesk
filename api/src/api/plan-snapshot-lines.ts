import type { Tx } from '../infra/db';
import type { ProductBenefitCategory } from '../domain/productClassification';

/**
 * #2125 stage 16 — the Products a Membership Plan includes are the **plan snapshot's own lines**
 * (`plan_session/oneoff/periodical_snapshots`, keyed by `plan_snapshot_id`); the version-keyed
 * `user_membership_session/oneoff/periodical` tables are gone. A version's editable plan — what a
 * Draft's section writers, the clone and the version-keyed loader mean by "the version's
 * benefits" — is its **primary** plan snapshot: the set's **first link** (the lowest
 * `product_set_plan_snapshots.id`), the plan the version was created with; plans added beside it
 * are linked later. Since M4b-3 a link is the identity of a plan's place in a set: a copy-on-write
 * (`ownPlanSnapshot()`) re-points the existing link at the copy instead of adding a new one, so the
 * primary keeps its place although the copy carries the highest snapshot id. Nothing ranks a set's
 * plans by `plan_snapshots.id` any more.
 */
export const PLAN_LINE_TABLE: Record<ProductBenefitCategory, string> = {
  session: 'plan_session_snapshots',
  oneoff: 'plan_oneoff_snapshots',
  periodical: 'plan_periodical_snapshots',
};

export const PLAN_LINE_CATEGORIES: ProductBenefitCategory[] = ['session', 'oneoff', 'periodical'];

type Exec = { query: Tx['query'] };

/** The version's primary plan snapshot (its first link), or `null` for a plan-less version. */
export async function primaryPlanSnapshotId(exec: Exec, gymId: string, productSetId: number): Promise<number | null> {
  const { rows } = await exec.query<{ id: number }>(
    `SELECT s.id FROM product_set_plan_snapshots psj JOIN plan_snapshots s ON s.id = psj.plan_snapshot_id
      WHERE s.gym_id = ? AND psj.product_set_id = ? AND psj.entitlement_only = 0 ORDER BY psj.id LIMIT 1`, [gymId, productSetId]);
  return rows[0] ? Number(rows[0].id) : null;
}

/**
 * #4881 stage 2 — a write that names no plan of a Product Set holding several. No plan stands for the set,
 * so there is nothing to fall back to: the caller answers `409 plan_required` (`body`) and writes nothing.
 */
export class PlanNotNamedError extends Error {
  readonly status = 409;
  readonly body = {
    error: 'plan_required',
    message: 'This Product Set holds several Membership Plans; name the plan to change.',
  };

  constructor() {
    super('This Product Set holds several Membership Plans; name the plan to change.');
  }
}

/** Every plan snapshot the version bills (entitlement-only links are not its plans). No order is meant by it. */
export async function planSnapshotIdsOfSet(exec: Exec, gymId: string, productSetId: number): Promise<number[]> {
  const { rows } = await exec.query<{ id: number }>(
    `SELECT s.id FROM product_set_plan_snapshots psj JOIN plan_snapshots s ON s.id = psj.plan_snapshot_id
      WHERE s.gym_id = ? AND psj.product_set_id = ? AND psj.entitlement_only = 0 ORDER BY s.id`, [gymId, productSetId]);
  return rows.map((r) => Number(r.id));
}

/**
 * #4881 stage 2 — the plan a write that names none is about: the version's **only** plan, `null` when it
 * has none. A version with several has no answer (`PlanNotNamedError`), whichever was linked first. Every
 * writer of a plan snapshot resolves its default here.
 */
export async function solePlanSnapshotId(exec: Exec, gymId: string, productSetId: number): Promise<number | null> {
  const ids = await planSnapshotIdsOfSet(exec, gymId, productSetId);
  if (ids.length > 1) throw new PlanNotNamedError();
  return ids[0] ?? null;
}

/**
 * The same answer as `primaryPlanSnapshotId()` as a scalar subselect, for a statement that reads or writes the primary snapshot
 * by id: `setExpr` is the set's id and `gymExpr` the gym (the set's own, so another gym's set answers
 * nothing). Never `MIN(plan_snapshot_id)`: after a copy-on-write the primary has the highest id.
 */
export const primaryPlanSnapshotSql = (setExpr: string, gymExpr: string): string =>
  `(SELECT pp_.plan_snapshot_id FROM product_set_plan_snapshots pp_
     JOIN product_sets pset_ ON pset_.id = pp_.product_set_id
    WHERE pp_.product_set_id = ${setExpr} AND pset_.gym_id = ${gymExpr} AND pp_.entitlement_only = 0
    ORDER BY pp_.id LIMIT 1)`;

/**
 * The plan snapshot of `userMembershipId` inside one version (#2125 stage 21): the copy that names the
 * assignment as its contract, else the version's only plan (a Draft not yet linked). #4881 stage 2: a
 * version with several plans, none of them the assignment's, throws `PlanNotNamedError`.
 */
export async function planSnapshotOfAssignment(
  exec: Exec, gymId: string, productSetId: number, userMembershipId: number | null,
): Promise<number | null> {
  if (userMembershipId != null) {
    const { rows } = await exec.query<{ id: number }>(
      `SELECT s.id FROM product_set_plan_snapshots psj JOIN plan_snapshots s ON s.id = psj.plan_snapshot_id
        WHERE s.gym_id = ? AND psj.product_set_id = ? AND s.anchor_plan_snapshot_id = ? AND psj.entitlement_only = 0
        ORDER BY psj.id LIMIT 1`, [gymId, productSetId, userMembershipId]);
    if (rows[0]) return Number(rows[0].id);
  }
  return solePlanSnapshotId(exec, gymId, productSetId);
}

/**
 * Whether a plan's payer is also one of its beneficiaries (#2125 stage 22). Turning it off removes the owner's
 * beneficiary row; turning it on adds it. The flag survives the syncs and every copy of the snapshot.
 */
export async function setOwnerIsBeneficiary(
  exec: Exec, gymId: string, planSnapshotId: number, isBeneficiary: boolean,
): Promise<void> {
  await exec.query('UPDATE plan_snapshots SET owner_is_beneficiary = ? WHERE id = ? AND gym_id = ?',
    [isBeneficiary ? 1 : 0, planSnapshotId, gymId]);
  if (isBeneficiary) {
    await exec.query(
      `INSERT INTO plan_snapshot_beneficiaries (gym_id, plan_snapshot_id, member_id, is_owner)
       SELECT gym_id, id, member_id, 1 FROM plan_snapshots WHERE id = ? AND gym_id = ?
       ON DUPLICATE KEY UPDATE is_owner = 1`, [planSnapshotId, gymId]);
  } else {
    await exec.query(
      `DELETE b FROM plan_snapshot_beneficiaries b JOIN plan_snapshots s ON s.id = b.plan_snapshot_id
        WHERE b.plan_snapshot_id = ? AND b.gym_id = ? AND b.member_id = s.member_id`, [planSnapshotId, gymId]);
  }
}

/**
 * SQL for "this plan snapshot is inherited by the Product Set `setExpr`" (#2125 M4a, M5a): it carries over
 * from the previous Product Set rather than being added by this one. Derived, never stored: the snapshot is
 * linked by the set's `previous_product_set_id` as well (a plan reused unchanged, M4b-3), or it is a copy of
 * a snapshot that was (`copied_from_plan_snapshot_id`, written only by `copyPlanSnapshotToVersion()` when a
 * writer edits a shared plan, so an edited inherited plan stays inherited). `snap` is the plan snapshot
 * alias and `setExpr` an expression for the set's id.
 */
export const planSnapshotInheritedSql = (snap: string, setExpr: string): string =>
  `(${snap}.copied_from_plan_snapshot_id IS NOT NULL OR EXISTS (
      SELECT 1 FROM product_sets cur_ JOIN product_set_plan_snapshots jp_ ON jp_.product_set_id = cur_.previous_product_set_id
       WHERE cur_.id = ${setExpr} AND jp_.plan_snapshot_id = ${snap}.id))`;

/**
 * SQL for "a Product Set other than `setExpr` links the plan snapshot `snapIdExpr`" — a shared snapshot,
 * immutable to every set that links it. `setExpr` may be `NULL` to ask whether anyone else at all links it.
 */
export const planSnapshotSharedSql = (snapIdExpr: string, setExpr: string): string =>
  `EXISTS (SELECT 1 FROM product_set_plan_snapshots sh_
            WHERE sh_.plan_snapshot_id = ${snapIdExpr} AND NOT (sh_.product_set_id <=> ${setExpr}))`;

/** Whether a Product Set other than `productSetId` links the plan snapshot. */
export async function isPlanSnapshotShared(
  tx: Pick<Tx, 'query'>, productSetId: number, planSnapshotId: number,
): Promise<boolean> {
  const { rows } = await tx.query<{ shared: number }>(
    `SELECT ${planSnapshotSharedSql('?', '?')} AS shared`, [planSnapshotId, productSetId]);
  return Number(rows[0]?.shared ?? 0) === 1;
}

/**
 * SQL for the id of the plan snapshot that holds the Promotion snapshots of `snapIdExpr` (#2125 M6b-2,
 * migration 420): its own, unless it is a lifecycle copy, which reuses its source's records rather than
 * copying them (`promotions_plan_snapshot_id`). Every reader of `plan_promotion_snapshots` by plan
 * snapshot asks this, so a paused or cancelling copy prices and reports the Promotions it always had.
 */
export const promotionHolderSql = (snapIdExpr: string): string =>
  `(SELECT COALESCE(ph_.promotions_plan_snapshot_id, ph_.id) FROM plan_snapshots ph_ WHERE ph_.id = ${snapIdExpr})`;
