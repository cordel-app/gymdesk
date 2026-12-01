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
import { groupUnitAssignees, type MemberAllocation } from '../domain/planLineAllocation';
import { isOnePerMemberFlag, unsplitLineQuantity } from '../domain/planBenefitOnePerMember';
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
  ctx: PlanAssigneeContext, productIds?: ReadonlySet<number>, allocation: 'per_member' | 'legacy' = 'per_member',
): Promise<void> {
  const table = PLAN_LINE_TABLE[category];
  const lines = await loadLines(tx, gymId, snapshotId, category);
  for (const line of lines) {
    if (line.assigned_member_id != null || line.sharing_type === 'shared') continue;
    if (productIds && !productIds.has(line.product_id)) continue;
    const groups = memberGroupsOf(line, ctx, allocation);
    if (groups.length === 0) continue; // no covered member yet; keep the unsplit line for a later join
    const existing = new Map(lines
      .filter((l) => l.product_id === line.product_id && l.assigned_member_id != null)
      .map((l) => [l.assigned_member_id as number, l.id]));
    let reused = false;
    for (const group of groups) {
      const sibling = existing.get(group.memberId);
      if (sibling != null) {
        await tx.query(`UPDATE ${table} SET quantity = ?, unit_assignees = NULL WHERE id = ?`, [group.quantity, sibling]);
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
    const target = new Set(groups.map((g) => g.memberId));
    for (const [memberId, id] of existing) {
      if (!target.has(memberId)) await tx.query(`DELETE FROM ${table} WHERE id = ?`, [id]);
    }
  }
}

/** Each covered member's copy of an Individual line, at the Plan's configured quantity. */
export function memberGroupsOf(
  line: { quantity: number; unit_assignees: unknown; sharing_type: string | null; one_per_member?: unknown },
  ctx: PlanAssigneeContext,
  allocation: 'per_member' | 'legacy' = 'per_member',
): MemberAllocation[] {
  if (line.sharing_type === 'shared') return [];
  if (allocation === 'legacy') {
    const assignees = effectiveUnitAssignees({
      stored: line.unit_assignees, quantity: Number(line.quantity), sharingType: line.sharing_type,
      ownerId: ctx.ownerId, beneficiaryIds: ctx.beneficiaryIds, eligibleIds: ctx.eligible.map((e) => e.member_id),
    }) ?? [];
    return groupUnitAssignees(assignees);
  }
  const memberIds = ctx.beneficiaryIds;
  const quantity = isOnePerMemberFlag(line.one_per_member) ? 1 : Math.max(1, Number(line.quantity));
  return memberIds.map((memberId) => ({ memberId, quantity }));
}

/**
 * Keeps each owned plan snapshot aligned with its covered members. An Individual Product carries
 * its configured quantity per member; a Shared Product keeps one family line. Mandatory controls
 * whether a member may decline a line, not how its quantity is allocated. Lines are split in Drafts
 * so pricing is correct before confirmation; a newly covered member receives each included
 * Individual benefit, while an explicitly declined Optional line stays declined.
 */
export async function syncPlanLineAllocations(
  tx: Tx, gymId: string, productSetId: number, opts: { split?: boolean; addedMemberIds?: readonly number[] } = {},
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
    const target = ctx.beneficiaryIds;
    for (const category of PLAN_LINE_CATEGORIES) {
      const table = PLAN_LINE_TABLE[category];
      // One per Member fixes its quantity to one; catalogue Mandatory does not multiply quantity.
      for (const line of await loadLines(tx, gymId, snapshotId, category)) {
        if (line.assigned_member_id != null) continue;
        const want = unsplitLineQuantity(line, Number(snap.n ?? 0));
        if (want != null && want !== line.quantity) {
          await tx.query(`UPDATE ${table} SET quantity = ? WHERE id = ?`, [want, line.id]);
        }
      }
      // Every Individual Product carries its configured quantity per covered member, regardless
      // of the Plan line's Mandatory flag. Split in the Draft too, so its per-member prices are
      // accurate before confirmation and a later-added member receives the same allowance.
      await splitPlanLines(tx, gymId, snapshotId, category, ctx);

      const lines = await loadLines(tx, gymId, snapshotId, category);
      const individualProducts = [...new Set(lines
        .filter((l) => l.sharing_type !== 'shared' && l.assigned_member_id != null)
        .map((l) => l.product_id))];
      for (const productId of individualProducts) {
        const productLines = lines.filter((l) => l.product_id === productId && l.assigned_member_id != null);
        const source = productLines[0];
        if (!source) continue;
        const quantity = isOnePerMemberFlag(source.one_per_member) ? 1 : source.quantity;
        if (target.length === 0) {
          await tx.query(
            `UPDATE ${table} SET assigned_member_id = NULL, unit_assignees = NULL WHERE id = ?`, [source.id]);
          for (const extra of productLines.slice(1)) await tx.query(`DELETE FROM ${table} WHERE id = ?`, [extra.id]);
          continue;
        }
        const existing = new Map<number, LineRow>();
        for (const line of productLines) {
          const memberId = line.assigned_member_id as number;
          if (existing.has(memberId)) await tx.query(`DELETE FROM ${table} WHERE id = ?`, [line.id]);
          else existing.set(memberId, line);
        }
        const covered = new Set(target);
        const stale: LineRow[] = [];
        for (const [memberId, line] of existing) {
          if (!covered.has(memberId)) {
            existing.delete(memberId);
            stale.push(line);
          }
        }
        const mustCoverEveryMember = Number(source.mandatory) === 1 || isOnePerMemberFlag(source.one_per_member);
        const ensure = mustCoverEveryMember ? target : (opts.addedMemberIds ?? []).filter((id) => target.includes(id));
        for (const memberId of ensure) {
          const current = existing.get(memberId);
          if (current) {
            if (current.quantity !== quantity) {
              await tx.query(`UPDATE ${table} SET quantity = ?, unit_assignees = NULL WHERE id = ?`, [quantity, current.id]);
            }
            existing.delete(memberId);
          } else if (stale.length > 0) {
            const reuse = stale.shift() as LineRow;
            await tx.query(
              `UPDATE ${table} SET assigned_member_id = ?, quantity = ?, unit_assignees = NULL WHERE id = ?`,
              [memberId, quantity, reuse.id]);
          } else {
            await insertSiblingLine(tx, category, source.id, memberId, quantity);
          }
        }
        for (const line of stale) await tx.query(`DELETE FROM ${table} WHERE id = ?`, [line.id]);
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
          AND status IN ('active', 'to_be_canceled', 'paused', 'pending_payment',
                          'active_cancel_at_period_end', 'to_be_reactivated', 'to_be_canceled_immediately')`,
      [gymId, Number(snap[0].owner)]);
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

