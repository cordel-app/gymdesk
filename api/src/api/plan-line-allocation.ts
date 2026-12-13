// #2657 stage 3 (option A) — the SQL half of `domain/planLineAllocation.ts`: an Individual
// Product line of a Membership Plan is stored once per member.
//
// `syncPlanLineAllocations()` holds a Draft's Individual lines one per covered member at the
// configured quantity each, and its Shared lines once (#3750), on every Draft write (`touch()` in
// `product-set-draft.ts`), when an assignment's Draft is created and when it is committed;
// `splitPlanLines()` is the legacy split of a line under the per-unit distribution (#2657), kept for
// a line committed before stage 3 (`plan-line-split-committed.ts`). Both act on the plan snapshots the set owns: a snapshot another
// Product Set links is immutable to this one (#2125 M4b-1), and a writer that edits it owns it first.

import type { Tx } from '../infra/db';
import type { ProductBenefitCategory } from '../domain/productClassification';
import { effectiveUnitAssignees } from '../domain/planUnitAssignees';
import { groupUnitAssignees, reconcileMandatoryMembers, type MemberAllocation } from '../domain/planLineAllocation';
import { isOnePerMemberFlag, perMemberLineQuantity, unsplitLineQuantity } from '../domain/planBenefitOnePerMember';
import { memberHoldsProduct } from './one-per-member';
import { PLAN_LINE_CATEGORIES, PLAN_LINE_TABLE, planSnapshotSharedSql } from './plan-snapshot-lines';
import { loadPlanAssigneeContext, type PlanAssigneeContext } from './plan-unit-assignees';

/** Every column a sibling line copies from the line it was split from, besides the id, quantity and member. */
const COPIED_COLUMNS: Record<ProductBenefitCategory, string> = {
  session: 'gym_id, plan_snapshot_id, product_id, item_name, item_type, unit_price, item_billing_frequency, currency, `action`, `value`, mandatory, direct_discount_percent, direct_adjustment_action, direct_adjustment_value, frequency',
  oneoff: 'gym_id, plan_snapshot_id, product_id, item_name, item_type, unit_price, item_billing_frequency, currency, `action`, `value`, mandatory, direct_discount_percent, direct_adjustment_action, direct_adjustment_value',
  periodical: 'gym_id, plan_snapshot_id, product_id, item_name, item_type, unit_price, item_billing_frequency, currency, `action`, `value`, mandatory, direct_discount_percent, direct_adjustment_action, direct_adjustment_value, schedule_id',
};

/** Inserts a line for `memberId` copying every agreed fact of `fromLineId` (never its source_id). */
export async function insertSiblingLine(
  tx: Tx, category: ProductBenefitCategory, fromLineId: number, memberId: number | null, quantity: number,
): Promise<number> {
  const table = PLAN_LINE_TABLE[category];
  const cols = COPIED_COLUMNS[category];
  const { insertId } = await tx.query(
    `INSERT INTO ${table} (${cols}, quantity, assigned_member_id)
     SELECT ${cols}, ?, ? FROM ${table} WHERE id = ?`, [quantity, memberId, fromLineId]);
  return Number(insertId);
}

interface LineRow {
  id: number;
  product_id: number;
  quantity: number;
  unit_assignees: unknown;
  assigned_member_id: number | null;
  sharing_type: string | null;
  catalogue_mandatory: number | null;
  one_per_member: number | null;
  already_owned: number | null;
}

async function loadLines(tx: Tx, gymId: string, snapshotId: number, category: ProductBenefitCategory): Promise<LineRow[]> {
  const { rows } = await tx.query<LineRow>(
    `SELECT b.id, b.product_id, b.quantity, b.unit_assignees, b.assigned_member_id, b.already_owned,
            gc.sharing_type, gc.mandatory AS catalogue_mandatory, gc.one_per_member
       FROM ${PLAN_LINE_TABLE[category]} b
       LEFT JOIN products gc ON gc.id = b.product_id AND gc.gym_id = b.gym_id
      WHERE b.plan_snapshot_id = ? AND b.gym_id = ?
      ORDER BY b.id`, [snapshotId, gymId]);
  return rows.map((r) => ({
    ...r,
    id: Number(r.id),
    product_id: Number(r.product_id),
    quantity: Number(r.quantity),
    assigned_member_id: r.assigned_member_id == null ? null : Number(r.assigned_member_id),
  }));
}

/**
 * Splits the unsplit Individual lines of one plan snapshot (optionally only those of `productIds`)
 * into one line per member: the units each member holds under the default distribution, or the
 * stored per-unit override. The first member's line keeps the original line's id, so what refers
 * to the line by id keeps referring to a line of that Product; a member who already has a line of
 * the Product gets the units added to it.
 */
export async function splitPlanLines(
  tx: Tx, gymId: string, snapshotId: number, category: ProductBenefitCategory,
  ctx: PlanAssigneeContext, productIds?: ReadonlySet<number>,
): Promise<void> {
  const table = PLAN_LINE_TABLE[category];
  const lines = await loadLines(tx, gymId, snapshotId, category);
  for (const line of lines) {
    if (line.assigned_member_id != null || line.sharing_type === 'shared') continue;
    if (productIds && !productIds.has(line.product_id)) continue;
    const existing = new Map(lines
      .filter((l) => l.product_id === line.product_id && l.assigned_member_id != null)
      .map((l) => [l.assigned_member_id as number, l.id]));
    let reused = false;
    for (const group of memberGroupsOf(line, ctx)) {
      const sibling = existing.get(group.memberId);
      if (sibling != null) {
        await tx.query(`UPDATE ${table} SET quantity = quantity + ? WHERE id = ?`, [group.quantity, sibling]);
      } else if (!reused) {
        await tx.query(
          `UPDATE ${table} SET assigned_member_id = ?, quantity = ?, unit_assignees = NULL WHERE id = ?`,
          [group.memberId, group.quantity, line.id]);
        reused = true;
      } else {
        await insertSiblingLine(tx, category, line.id, group.memberId, group.quantity);
      }
    }
    if (!reused) await tx.query(`DELETE FROM ${table} WHERE id = ?`, [line.id]);
  }
}

/** The members an unsplit Individual line's units belong to, and how many each holds. */
export function memberGroupsOf(
  line: { quantity: number; unit_assignees: unknown; sharing_type: string | null },
  ctx: PlanAssigneeContext,
): MemberAllocation[] {
  const assignees = effectiveUnitAssignees({
    stored: line.unit_assignees, quantity: Number(line.quantity), sharingType: line.sharing_type,
    ownerId: ctx.ownerId, beneficiaryIds: ctx.beneficiaryIds, eligibleIds: ctx.eligible.map((e) => e.member_id),
  }) ?? [];
  return groupUnitAssignees(assignees);
}

/**
 * Keeps a set's own plan snapshots in step with #3750's allocation rule, decided by the Product's
 * Sharing Type alone (never by a Mandatory flag, catalogue or plan):
 *
 * - a **Shared** (Family) line is one line for the whole plan at its configured quantity (a Shared
 *   One per Member line holds 1) and is never multiplied by the members it covers;
 * - an **Individual** line is one line per covered member (the owner when nobody is covered), each
 *   holding the configured quantity — 3 is 3 units per member — and 1 for a One per Member Product.
 *   A line still carrying no member is split at once (`splitPerMember()`), a covered member with no
 *   line of the Product gets one (agreed on the first line's frozen facts and quantity), and a line
 *   of a member the plan no longer covers is removed.
 *
 * Runs on every Draft write (`touch()` in `product-set-draft.ts`), when an assignment's Draft is
 * created and when a Draft is committed, on the plan snapshots the set owns only: a snapshot
 * another Product Set links is immutable to this one (#2125 M4b-1), so a committed plan is frozen.
 * `split` is kept for its callers; every sync splits now.
 */
export async function syncPlanLineAllocations(
  tx: Tx, gymId: string, productSetId: number, _opts: { split?: boolean } = {},
): Promise<void> {
  const { rows: snaps } = await tx.query<{ id: number }>(
    `SELECT s.id
       FROM product_set_plan_snapshots psj JOIN plan_snapshots s ON s.id = psj.plan_snapshot_id
      WHERE psj.product_set_id = ? AND s.gym_id = ? AND psj.entitlement_only = 0
        AND NOT ${planSnapshotSharedSql('s.id', 'psj.product_set_id')}`,
    [productSetId, gymId]);
  for (const snap of snaps) {
    const snapshotId = Number(snap.id);
    const ctx = await loadPlanAssigneeContext(tx, gymId, snapshotId);
    if (!ctx) continue;
    const target = ctx.beneficiaryIds.length > 0 ? ctx.beneficiaryIds : [ctx.ownerId];
    for (const category of PLAN_LINE_CATEGORIES) {
      const table = PLAN_LINE_TABLE[category];
      for (const line of await loadLines(tx, gymId, snapshotId, category)) {
        if (line.assigned_member_id != null) continue;
        if (line.sharing_type === 'shared') {
          const want = unsplitLineQuantity(line);
          if (want != null && want !== line.quantity) {
            await tx.query(`UPDATE ${table} SET quantity = ? WHERE id = ?`, [want, line.id]);
          }
        }
      }
      await splitPerMember(tx, gymId, snapshotId, category, target);

      const lines = await loadLines(tx, gymId, snapshotId, category);
      const individual = new Set(lines
        .filter((l) => l.assigned_member_id != null && l.sharing_type !== 'shared')
        .map((l) => l.product_id));
      for (const productId of individual) {
        const split = lines.filter((l) => l.product_id === productId && l.assigned_member_id != null);
        const { remove, add } = reconcileMandatoryMembers(split.map((l) => l.assigned_member_id as number), target);
        const kept = split.find((l) => !remove.includes(l.assigned_member_id as number)) ?? split[0];
        const quantity = perMemberLineQuantity(kept, kept.quantity);
        for (const memberId of add) await insertSiblingLine(tx, category, kept.id, memberId, quantity);
        for (const memberId of remove) {
          const line = split.find((l) => l.assigned_member_id === memberId);
          if (line) await tx.query(`DELETE FROM ${table} WHERE id = ?`, [line.id]);
        }
        if (isOnePerMemberFlag(kept.one_per_member)) {
          await tx.query(
            `UPDATE ${table} SET quantity = 1
              WHERE plan_snapshot_id = ? AND gym_id = ? AND product_id = ? AND assigned_member_id IS NOT NULL AND quantity <> 1`,
            [snapshotId, gymId, productId]);
        }
      }
      await markAlreadyOwnedLines(tx, gymId, snapshotId, category);
    }
  }
}

/**
 * #3750 — splits every Individual line of one plan snapshot that carries no member into one line per
 * covered member (`target`), each at the line's per-member quantity (`perMemberLineQuantity()`). The
 * first member without a line of the Product keeps the original line's id; a member who already holds
 * a line of the Product keeps theirs as it is.
 */
async function splitPerMember(
  tx: Tx, gymId: string, snapshotId: number, category: ProductBenefitCategory, target: readonly number[],
): Promise<void> {
  const table = PLAN_LINE_TABLE[category];
  const lines = await loadLines(tx, gymId, snapshotId, category);
  for (const line of lines) {
    if (line.assigned_member_id != null || line.sharing_type === 'shared') continue;
    const holders = new Set(lines
      .filter((l) => l.product_id === line.product_id && l.assigned_member_id != null)
      .map((l) => l.assigned_member_id as number));
    const quantity = perMemberLineQuantity(line, line.quantity);
    let reused = false;
    for (const memberId of target) {
      if (holders.has(memberId)) continue;
      if (!reused) {
        await tx.query(
          `UPDATE ${table} SET assigned_member_id = ?, quantity = ?, unit_assignees = NULL WHERE id = ?`,
          [memberId, quantity, line.id]);
        reused = true;
      } else {
        await insertSiblingLine(tx, category, line.id, memberId, quantity);
      }
      holders.add(memberId);
    }
    if (!reused) await tx.query(`DELETE FROM ${table} WHERE id = ?`, [line.id]);
  }
}

/**
 * #3629 stage 3 — the one writer of `already_owned`: a member's line of a One per Member Product
 * is free when that member already holds the Product under #2607's ownership rules
 * (`memberHoldsProduct()`: a live purchase, a running recurring line, another live plan). Asked
 * per member, so a family member's ownership never frees another's unit, and leaving out the
 * assignment itself and the one it replaces, so a plan never owns its own Products. Runs only on a
 * Draft's own plan snapshots (`syncPlanLineAllocations()`), so the flag is frozen once committed.
 */
export async function markAlreadyOwnedLines(
  tx: Tx, gymId: string, snapshotId: number, category: ProductBenefitCategory,
): Promise<void> {
  const table = PLAN_LINE_TABLE[category];
  // The plan an edit Draft was copied from (⋮ → Edit opens a new assignment beside it) is the same
  // plan too, so its anchor is left out with the Draft's own.
  const { rows: snap } = await tx.query<{
    anchor: number | null; replaces: number | null; source: number | null; replace_all: number; owner: number;
  }>(
    `SELECT s.anchor_plan_snapshot_id AS anchor, s.replaces_assignment_id AS replaces,
            src.anchor_plan_snapshot_id AS source, s.member_id AS owner,
            (s.replace_on_activation = 1 AND s.replaces_assignment_id IS NULL) AS replace_all
       FROM plan_snapshots s LEFT JOIN plan_snapshots src ON src.id = s.copied_from_plan_snapshot_id
      WHERE s.id = ? AND s.gym_id = ?`, [snapshotId, gymId]);
  const excluded = [snap[0]?.anchor, snap[0]?.replaces, snap[0]?.source, snapshotId]
    .filter((v): v is number => v != null).map(Number);
  // A Replace recorded at Save & Pay with no one plan named supersedes every live plan the owner
  // holds at activation, so none of them counts as already holding the Product.
  if (snap[0] && Number(snap[0].replace_all) === 1) {
    const { rows: live } = await tx.query<{ anchor: number }>(
      `SELECT DISTINCT anchor_plan_snapshot_id AS anchor FROM plan_snapshots
        WHERE gym_id = ? AND member_id = ? AND anchor_plan_snapshot_id IS NOT NULL
          AND status IN ('active', 'to_be_canceled', 'paused', 'pending_payment')`, [gymId, Number(snap[0].owner)]);
    for (const r of live) excluded.push(Number(r.anchor));
  }
  const lines = await loadLines(tx, gymId, snapshotId, category);
  for (const line of lines) {
    const memberId = line.assigned_member_id;
    const want = memberId != null && line.sharing_type !== 'shared' && isOnePerMemberFlag(line.one_per_member)
      && await memberHoldsProduct(tx, gymId, memberId, line.product_id, { excludeUserMembershipIds: excluded });
    const owned = want ? 1 : 0;
    if (owned !== Number(line.already_owned ?? 0)) {
      await tx.query(`UPDATE ${table} SET already_owned = ? WHERE id = ?`, [owned, line.id]);
    }
  }
}

