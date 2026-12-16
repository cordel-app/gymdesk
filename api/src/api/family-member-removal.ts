import { db, Tx } from '../infra/db';
import { entitledAssignmentSql } from '../domain/assignmentStatus';
import {
  analyseFamilyMemberRemoval, type RemovalAnalysis, type RemovalPlan, type RemovalProductLine,
} from '../domain/familyMemberRemoval';
import { analyseFamilyMemberJoin } from '../domain/familyMemberJoin';

type Q = Pick<Tx, 'query'> | typeof db;

/**
 * #4483 stage 1 — the SQL half of `domain/familyMemberRemoval.ts`. Reads, for the family
 * `familyId`, the running plans and the live standalone recurring Product lines of every
 * Active Product Set a member of the family owns, and asks the pure rule what removing
 * `departingMemberId` would block and move. Nothing is written.
 *
 * A running plan is one linked to the Active set whose current state still entitles
 * (`entitledAssignmentSql()`, a plan cancelling at its period end included until that end).
 * A live recurring line is one linked to the Active set that has not ended.
 */
export async function loadFamilyMemberRemoval(
  q: Q, gymId: string, familyId: number, departingMemberId: number,
): Promise<RemovalAnalysis> {
  const items = await loadFamilyItems(q, gymId, familyId);
  return analyseFamilyMemberRemoval({ departingMemberId, ...items });
}

/**
 * #4485 — the same read for a join: the items of `joiningMemberId`'s **current** family (their solo
 * family, #2670), asked of `domain/familyMemberJoin.ts`: what would block the join and what would
 * move to the destination family's owner. Nothing is written.
 */
export async function loadFamilyMemberJoin(
  q: Q, gymId: string, currentFamilyId: number, joiningMemberId: number,
): Promise<RemovalAnalysis> {
  const items = await loadFamilyItems(q, gymId, currentFamilyId);
  return analyseFamilyMemberJoin({ joiningMemberId, ...items });
}

/** The running plans and live standalone recurring lines of the family's Active Product Sets. */
async function loadFamilyItems(
  q: Q, gymId: string, familyId: number,
): Promise<{ plans: RemovalPlan[]; productLines: RemovalProductLine[] }> {
  const { rows: planRows } = await q.query<any>(
    `SELECT s.id AS snapshot_id, COALESCE(s.anchor_plan_snapshot_id, s.id) AS anchor_id,
            ps.id AS product_set_id, ps.owner_member_id, s.membership_plan_id,
            COALESCE(s.plan_name, mp.name) AS name, mp.image_thumbnail_url
       FROM family_members fm
       JOIN product_sets ps ON ps.owner_member_id = fm.member_id AND ps.gym_id = fm.gym_id AND ps.status = 'active'
       JOIN product_set_plan_snapshots j ON j.product_set_id = ps.id
       JOIN plan_snapshots s ON s.id = j.plan_snapshot_id AND s.gym_id = ps.gym_id AND s.deleted_at IS NULL
       LEFT JOIN membership_plans mp ON mp.id = s.membership_plan_id AND mp.gym_id = s.gym_id
      WHERE fm.family_id = ? AND fm.gym_id = ? AND ${entitledAssignmentSql('s')}
      ORDER BY ps.id, j.id`,
    [familyId, gymId]);
  const snapshotIds = planRows.map((r) => Number(r.snapshot_id));
  const beneficiaries = new Map<number, number[]>();
  if (snapshotIds.length > 0) {
    const { rows } = await q.query<{ plan_snapshot_id: number; member_id: number }>(
      `SELECT plan_snapshot_id, member_id FROM plan_snapshot_beneficiaries
        WHERE gym_id = ? AND plan_snapshot_id IN (${snapshotIds.map(() => '?').join(',')})`,
      [gymId, ...snapshotIds]);
    for (const r of rows) {
      const list = beneficiaries.get(Number(r.plan_snapshot_id)) ?? [];
      list.push(Number(r.member_id));
      beneficiaries.set(Number(r.plan_snapshot_id), list);
    }
  }
  // One assignment is listed once, even if a set linked two of its snapshots.
  const seen = new Set<number>();
  const plans: RemovalPlan[] = [];
  for (const r of planRows) {
    const assignmentId = Number(r.anchor_id);
    if (seen.has(assignmentId)) continue;
    seen.add(assignmentId);
    plans.push({
      assignmentId,
      snapshotId: Number(r.snapshot_id),
      productSetId: Number(r.product_set_id),
      productSetOwnerId: Number(r.owner_member_id),
      membershipPlanId: r.membership_plan_id != null ? Number(r.membership_plan_id) : null,
      name: r.name ?? '',
      imageThumbnailUrl: r.image_thumbnail_url ?? null,
      beneficiaryIds: beneficiaries.get(Number(r.snapshot_id)) ?? [],
    });
  }

  const { rows: lineRows } = await q.query<any>(
    `SELECT COALESCE(l.source_id, l.id) AS line_id, l.id AS line_snapshot_id, ps.id AS product_set_id, ps.owner_member_id,
            l.product_id, l.product_name AS name, p.image_thumbnail_url,
            l.assigned_member_id, (p.sharing_type = 'shared') AS shared,
            EXISTS (SELECT 1 FROM product_professional_services pps WHERE pps.product_id = l.product_id) AS linked_ps
       FROM family_members fm
       JOIN product_sets ps ON ps.owner_member_id = fm.member_id AND ps.gym_id = fm.gym_id AND ps.status = 'active'
       JOIN product_set_periodical_snapshots lnk ON lnk.product_set_id = ps.id
       JOIN product_periodical_snapshots l ON l.id = lnk.product_periodical_snapshot_id AND l.gym_id = ps.gym_id
       LEFT JOIN products p ON p.id = l.product_id AND p.gym_id = l.gym_id
      WHERE fm.family_id = ? AND fm.gym_id = ?
        AND l.status <> 'cancelled' AND (l.ends_at IS NULL OR l.ends_at >= UTC_DATE())
      ORDER BY ps.id, l.id`,
    [familyId, gymId]);
  const productLines: RemovalProductLine[] = lineRows.map((r) => ({
    lineId: Number(r.line_id),
    lineSnapshotId: Number(r.line_snapshot_id),
    productSetId: Number(r.product_set_id),
    productSetOwnerId: Number(r.owner_member_id),
    productId: r.product_id != null ? Number(r.product_id) : null,
    name: r.name ?? '',
    imageThumbnailUrl: r.image_thumbnail_url ?? null,
    assignedMemberId: r.assigned_member_id != null ? Number(r.assigned_member_id) : null,
    shared: Number(r.shared) === 1,
    linkedToProfessionalService: Number(r.linked_ps) === 1,
  }));

  return { plans, productLines };
}

/**
 * The API's shape of an analysis (snake_case, the fields the Admin's modals draw).
 * `product_set_owner_member_id` (#4483 stage 3) is the member whose Products tab holds the item,
 * which is where the Admin's modal links a plan or Product to.
 */
export function removalAnalysisJson(a: RemovalAnalysis) {
  const plan = (p: RemovalPlan) => ({
    anchor_plan_snapshot_id: p.assignmentId, product_set_id: p.productSetId, membership_plan_id: p.membershipPlanId,
    product_set_owner_member_id: p.productSetOwnerId,
    name: p.name, image_thumbnail_url: p.imageThumbnailUrl, beneficiary_member_ids: [...p.beneficiaryIds],
  });
  const product = (l: RemovalProductLine) => ({
    line_id: l.lineId, product_set_id: l.productSetId, product_id: l.productId,
    product_set_owner_member_id: l.productSetOwnerId,
    name: l.name, image_thumbnail_url: l.imageThumbnailUrl,
  });
  return {
    can_remove: a.canRemove,
    blocking: { plans: a.blocking.plans.map(plan), products: a.blocking.products.map(product) },
    moving: { plans: a.moving.plans.map(plan), products: a.moving.products.map(product) },
  };
}
