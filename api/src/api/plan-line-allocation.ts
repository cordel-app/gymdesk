// #2657 stage 3 (option A) — the SQL half of `domain/planLineAllocation.ts`: an Individual
// Product line of a Membership Plan is stored once per member.
//
// `splitPlanLines()` is the one writer that splits a line; `syncPlanLineAllocations()` keeps
// mandatory Individual benefits in step with the plan's beneficiaries on every Draft write
// (`touch()` in `product-set-draft.ts`) and when an assignment's Draft is created, and splits every
// line when a Draft is committed. Both act on the plan snapshots the set owns: a snapshot another
// Product Set links is immutable to this one (#2125 M4b-1), and a writer that edits it owns it first.

import type { Tx } from '../infra/db';
import type { ProductBenefitCategory } from '../domain/productClassification';
import { effectiveUnitAssignees } from '../domain/planUnitAssignees';
import { groupUnitAssignees, reassignStrayLines, reconcileMandatoryMembers, type MemberAllocation } from '../domain/planLineAllocation';
import { isOnePerMemberFlag, isOneUnitPerMemberLine, unsplitLineQuantity } from '../domain/planBenefitOnePerMember';
import { memberHoldsProduct } from './one-per-member';
import { loadMandatoryProductRegister } from './mandatory-product-register';
import { PLAN_LINE_CATEGORIES, PLAN_LINE_TABLE, planSnapshotSharedSql } from './plan-snapshot-lines';
import { loadPlanAssigneeContext, type PlanAssigneeContext } from './plan-unit-assignees';

/** Every column a sibling line copies from the line it was split from, besides the id, quantity and member. */
const COPIED_COLUMNS: Record<ProductBenefitCategory, string> = {
  session: 'gym_id, plan_snapshot_id, product_id, item_name, item_type, unit_price, item_billing_frequency, currency, `action`, `value`, mandatory, direct_discount_percent, frequency',
  oneoff: 'gym_id, plan_snapshot_id, product_id, item_name, item_type, unit_price, item_billing_frequency, currency, `action`, `value`, mandatory, direct_discount_percent',
  periodical: 'gym_id, plan_snapshot_id, product_id, item_name, item_type, unit_price, item_billing_frequency, currency, `action`, `value`, mandatory, direct_discount_percent, schedule_id',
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
  mandatory: number | null;
  sharing_type: string | null;
  catalogue_mandatory: number | null;
  one_per_member: number | null;
  already_owned: number | null;
}

async function loadLines(tx: Tx, gymId: string, snapshotId: number, category: ProductBenefitCategory): Promise<LineRow[]> {
  const { rows } = await tx.query<LineRow>(
    `SELECT b.id, b.product_id, b.quantity, b.unit_assignees, b.assigned_member_id, b.mandatory, b.already_owned,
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
 * Keeps a set's own plan snapshots in step: catalogue-Mandatory lines follow the beneficiaries
 * (#1187), as do plan-Mandatory Individual benefits and One per Member lines (#3629 stage 2,
 * except a Shared one, which holds 1) — a Shared line and a line not split yet hold
 * `max(1, beneficiaries)` units, an Individual
 * Product already held per member is one unit per beneficiary (the owner when nobody is covered) —
 * and, with `split`, every unsplit Individual line is first split per member.
 *
 * A Draft's lines are split when they are committed (`split: true`, at Save & Pay and at activation)
 * or when a write addresses one member's line (`writeBenefitSection()`): until then an unsplit line
 * keeps following the default distribution, so covering a member after the plan was assigned still
 * gives them their unit.
 */
export async function syncPlanLineAllocations(
  tx: Tx, gymId: string, productSetId: number, opts: { split?: boolean } = {},
): Promise<void> {
  const { rows: snaps } = await tx.query<{ id: number; n: number }>(
    `SELECT s.id, (SELECT COUNT(*) FROM plan_snapshot_beneficiaries b WHERE b.plan_snapshot_id = s.id AND b.gym_id = s.gym_id) AS n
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
      // An unsplit catalogue-mandatory or Individual One per Member line holds one unit per
      // beneficiary before it is split; a Shared One per Member line holds 1 (#3629 stage 2).
      for (const line of await loadLines(tx, gymId, snapshotId, category)) {
        if (line.assigned_member_id != null) continue;
        const want = unsplitLineQuantity(line, Number(snap.n ?? 0));
        if (want != null && want !== line.quantity) {
          await tx.query(`UPDATE ${table} SET quantity = ? WHERE id = ?`, [want, line.id]);
        }
      }
      if (opts.split) {
        await splitPlanLines(tx, gymId, snapshotId, category, ctx);
      } else {
        // #3629 stage 3: an Individual One per Member line is held per member from the start, so
        // each member's unit can be priced on its own (already owned → 0) before the commit.
        const individualPerMember = new Set((await loadLines(tx, gymId, snapshotId, category))
          .filter((l) => l.assigned_member_id == null && l.sharing_type !== 'shared'
            && (isOnePerMemberFlag(l.one_per_member) || Number(l.mandatory) === 1))
          .map((l) => l.product_id));
        if (individualPerMember.size > 0) await splitPlanLines(tx, gymId, snapshotId, category, ctx, individualPerMember);
      }

      const lines = await loadLines(tx, gymId, snapshotId, category);
      // Catalogue-mandatory (#1187) and One per Member (#3629) Products hold exactly one unit
      // per beneficiary. A plan-Mandatory Individual benefit also needs a line for every
      // beneficiary, while retaining the Plan line's allocated quantity. Shared benefits keep
      // their single plan-level line.
      const mandatory = new Set(lines
        .filter((l) => isOneUnitPerMemberLine(l) && l.assigned_member_id != null)
        .map((l) => l.product_id));
      for (const productId of mandatory) {
        const split = lines.filter((l) => l.product_id === productId && l.assigned_member_id != null);
        const { remove, add } = reconcileMandatoryMembers(split.map((l) => l.assigned_member_id as number), target);
        for (const memberId of add) await insertSiblingLine(tx, category, split[0].id, memberId, 1);
        for (const memberId of remove) {
          const line = split.find((l) => l.assigned_member_id === memberId);
          if (line) await tx.query(`DELETE FROM ${table} WHERE id = ?`, [line.id]);
        }
        await tx.query(
          `UPDATE ${table} SET quantity = 1
            WHERE plan_snapshot_id = ? AND gym_id = ? AND product_id = ? AND assigned_member_id IS NOT NULL AND quantity <> 1`,
          [snapshotId, gymId, productId]);
      }
      const planMandatory = new Set(lines
        .filter((l) => Number(l.mandatory) === 1 && l.sharing_type !== 'shared' && l.assigned_member_id != null
          && !isOneUnitPerMemberLine(l))
        .map((l) => l.product_id));
      for (const productId of planMandatory) {
        const split = lines.filter((l) => l.product_id === productId && l.assigned_member_id != null);
        const { add } = reconcileMandatoryMembers(split.map((l) => l.assigned_member_id as number), target);
        for (const memberId of add) await insertSiblingLine(tx, category, split[0].id, memberId, 1);
      }
      // #3682: any other Individual Product held per member follows the plan's beneficiaries too,
      // so a line split onto a member the plan no longer covers (the owner, before the Draft's
      // beneficiaries were chosen) moves to a covered member rather than staying with them.
      const afterMandatory = await loadLines(tx, gymId, snapshotId, category);
      const perMember = new Set(afterMandatory
        .filter((l) => l.assigned_member_id != null && l.sharing_type !== 'shared' && !isOneUnitPerMemberLine(l))
        .map((l) => l.product_id));
      for (const productId of perMember) {
        const split = afterMandatory.filter((l) => l.product_id === productId && l.assigned_member_id != null);
        const moves = reassignStrayLines(
          split.map((l) => ({ lineId: l.id, memberId: l.assigned_member_id as number })), target);
        for (const move of moves) {
          const line = split.find((l) => l.id === move.lineId) as LineRow;
          const into = move.merge ? split.find((l) => l.assigned_member_id === move.memberId) : undefined;
          if (into) {
            await tx.query(`UPDATE ${table} SET quantity = quantity + ? WHERE id = ?`, [line.quantity, into.id]);
            await tx.query(`DELETE FROM ${table} WHERE id = ?`, [line.id]);
          } else {
            await tx.query(`UPDATE ${table} SET assigned_member_id = ?, unit_assignees = NULL WHERE id = ?`,
              [move.memberId, line.id]);
          }
        }
      }
      await markAlreadyOwnedLines(tx, gymId, snapshotId, category);
    }
  }
}

/**
 * #3629 stage 3 — the one writer of `already_owned`. Catalogue-Mandatory Products use the same
 * family register evaluation as the Mandatory Products table; other One per Member Products keep
 * their existing holding check. Asked per member, leaving out the assignment itself and the one it
 * replaces, so a plan never owns its own Products. Runs only on a Draft's own plan snapshots.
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
  const mandatoryRows = lines.some((line) => Number(line.catalogue_mandatory) === 1)
    ? await loadMandatoryProductRegister(gymId, Number(snap[0]?.owner), tx, excluded) ?? []
    : [];
  const mandatoryStatus = new Map(mandatoryRows.map((row) => [`${row.product.id}:${row.member.id}`, row.status]));
  for (const line of lines) {
    const memberId = line.assigned_member_id;
    const individual = memberId != null && line.sharing_type !== 'shared';
    const catalogueMandatory = Number(line.catalogue_mandatory) === 1;
    const want = individual && catalogueMandatory
      ? mandatoryStatus.get(`${line.product_id}:${memberId}`) === 'active'
      : individual && isOnePerMemberFlag(line.one_per_member)
        ? await memberHoldsProduct(tx, gymId, memberId, line.product_id, { excludeUserMembershipIds: excluded })
        : false;
    const owned = want ? 1 : 0;
    if (owned !== Number(line.already_owned ?? 0)) {
      await tx.query(`UPDATE ${table} SET already_owned = ? WHERE id = ?`, [owned, line.id]);
    }
  }
}

