import { assignmentLineVersionId } from './assignment-config';
import { promotionHolderSql } from './plan-snapshot-lines';
import { inList, FamilyWallet } from './family-wallet';
import { db } from '../infra/db';
import { entitlingAssignmentSql, isCurrentAssignmentSnapshotSql } from '../domain/planAssignments';
import { RUNNING_ASSIGNMENT_STATUSES_SQL } from '../domain/assignmentStatus';
import { initialSessionAllowanceSql } from '../domain/sessionBenefitFrequency';
import { planSessionLinesFromSql } from '../domain/memberProfessionalServices';
import { BalanceHistoryEntry, GrantHistoryReason } from '../domain/professionalServiceAdjustments';
import { planNameSql } from '../domain/planDisplayName';
import { productNameSql } from '../domain/productDisplayName';

/**
 * #3734: the grants of a family wallet's balance for one Professional Service, as history
 * entries. Every source the wallet counts (`loadMemberProfessionalServiceGrants()`) is a row that
 * already exists — a paid purchase, a plan Session Benefit line, an applied Promotion, a renewal
 * row of the nightly run — so its history entry is **derived from that row**, never stored: it is
 * written in the very transaction that wrote the grant (atomic by construction) and a rerun of the
 * purchase or the job that writes no second row writes no second entry (idempotent by construction).
 *
 * The plan-derived kinds (initial allowance, Promotion, renewal) are read under the same predicate
 * the renewal entries always used (the assignment's current snapshot, running), so the history and
 * the wallet name the same plans; a purchase stays in the history after it is spent or expired,
 * because the grant happened.
 */
export async function loadGrantHistory(
  gymId: string,
  wallet: FamilyWallet,
  serviceId: number,
): Promise<BalanceHistoryEntry[]> {
  const ids = wallet.memberIds;
  const IN = inList(ids);

  // A one-time Sessions Product once paid (#3646): its units × quantity, to the member it is for.
  const { rows: purchases } = await db.query(
    `SELECT COALESCE(pss.purchased_at, pss.created_at) AS at,
            COALESCE(pss.units, 1) * pss.quantity AS quantity,
            pss.product_name AS source_name, pss.created_by AS actor,
            COALESCE(pss.assigned_member_id, pss.member_id) AS member_id
       FROM product_session_snapshots pss
       JOIN product_professional_services sips
         ON sips.product_id = pss.product_id AND sips.gym_id = pss.gym_id AND sips.professional_service_id = ?
      WHERE pss.gym_id = ? AND pss.source_id IS NOT NULL AND pss.status = 'active'
        AND COALESCE(pss.assigned_member_id, pss.member_id) IN ${IN}
      ORDER BY pss.id ASC`,
    [serviceId, gymId, ...ids],
  );

  // A purchased class package: the sessions it was bought with.
  const { rows: packages } = await db.query(
    `SELECT ucp.purchased_at AS at, cp.number_of_sessions AS quantity,
            COALESCE(NULLIF(${productNameSql('gc')}, ''), cp.name) AS source_name, ucp.created_by AS actor, ucp.member_id
       FROM user_class_packages ucp
       JOIN class_packages cp ON cp.id = ucp.class_package_id
       JOIN products gc
         ON gc.id = (SELECT MIN(gc2.id) FROM products gc2
                     WHERE gc2.class_package_id = ucp.class_package_id AND gc2.gym_id = ucp.gym_id)
       JOIN product_professional_services sips
         ON sips.product_id = gc.id AND sips.gym_id = ucp.gym_id AND sips.professional_service_id = ?
      WHERE ucp.gym_id = ? AND ucp.member_id IN ${IN}
      ORDER BY ucp.id ASC`,
    [serviceId, gymId, ...ids],
  );

  // A recurring Sessions Product line of the plan's Product Set, from the day it started.
  const { rows: lines } = await db.query(
    `SELECT umsv.starts_at AS at, umsv.quantity * COALESCE(gc.units, 1) AS quantity,
            ${productNameSql('gc')} AS source_name, umsv.created_by AS actor, pa.member_id
       FROM plan_snapshots pa
       JOIN product_set_periodical_snapshots umsvl
         ON umsvl.product_set_id = ${assignmentLineVersionId('pa.anchor_plan_snapshot_id')}
       JOIN product_periodical_snapshots umsv
         ON umsv.id = umsvl.product_periodical_snapshot_id AND umsv.gym_id = pa.gym_id
            AND umsv.source_id IS NOT NULL
       JOIN products gc ON gc.id = umsv.product_id AND gc.type = 'sessions'
       JOIN product_professional_services sips
         ON sips.product_id = gc.id AND sips.gym_id = pa.gym_id AND sips.professional_service_id = ?
      WHERE pa.gym_id = ? AND pa.member_id IN ${IN} AND pa.anchor_plan_snapshot_id IS NOT NULL
        AND pa.status IN (${RUNNING_ASSIGNMENT_STATUSES_SQL}) AND ${isCurrentAssignmentSnapshotSql('pa')}
        AND umsv.starts_at <= UTC_DATE()
      ORDER BY umsv.id ASC`,
    [serviceId, gymId, ...ids],
  );

  // A plan's Session Benefit: its first allowance, on the plan's start date (the renewals follow).
  const { rows: allowances } = await db.query(
    `SELECT pa.starts_at AS at,
            ${initialSessionAllowanceSql('pa.starts_at', 'umss.frequency', 'umss.quantity')} AS quantity,
            (SELECT ${planNameSql('mp')} FROM membership_plans mp WHERE mp.id = pa.membership_plan_id) AS source_name,
            pa.created_by AS actor, umm.member_id
     ${planSessionLinesFromSql(IN)}
       AND ps.id = ? AND pa.status IN (${RUNNING_ASSIGNMENT_STATUSES_SQL})`,
    [...ids, gymId, serviceId],
  );

  // A Promotion's session grant applied with the plan.
  const { rows: promotions } = await db.query(
    `SELECT COALESCE(pps.snapshot_confirmed_at, pps.applied_at, pa.starts_at) AS at,
            psn.quantity AS quantity, pr.name AS source_name, pps.created_by AS actor, pa.member_id
       FROM plan_snapshots pa
       JOIN plan_promotion_snapshots pps
         ON pps.plan_snapshot_id = ${promotionHolderSql('pa.id')} AND pps.gym_id = pa.gym_id
        AND pps.status IN ('applied', 'superseded')
       JOIN promotions pr ON pr.id = pps.promotion_id
       JOIN promotion_session psn
         ON psn.promotion_id = pps.promotion_id AND psn.gym_id = pa.gym_id
       JOIN product_professional_services sips
         ON sips.product_id = psn.product_id AND sips.gym_id = pa.gym_id AND sips.professional_service_id = ?
      WHERE pa.gym_id = ? AND pa.member_id IN ${IN} AND ${entitlingAssignmentSql('pa')}
      ORDER BY pps.id ASC`,
    [serviceId, gymId, ...ids],
  );

  // #1227 stage 2: each renewal the nightly run wrote (its own `created_by`, `System`).
  const { rows: renewals } = await db.query(
    `SELECT par.renewal_date AS at, par.quantity, ${planNameSql('mp')} AS source_name, par.created_by AS actor
       FROM plan_allowance_renewals par
       JOIN plan_session_snapshots umss ON umss.id = par.plan_session_snapshot_id
       JOIN plan_snapshots pa ON pa.id = umss.plan_snapshot_id AND pa.gym_id = par.gym_id
       LEFT JOIN membership_plans mp ON mp.id = pa.membership_plan_id
      WHERE par.gym_id = ? AND pa.status IN (${RUNNING_ASSIGNMENT_STATUSES_SQL}) AND ${isCurrentAssignmentSnapshotSql('pa')}
        AND (pa.member_id IN ${IN}
             OR EXISTS (SELECT 1 FROM plan_snapshot_beneficiaries umm
                        WHERE umm.plan_snapshot_id = pa.id AND umm.gym_id = pa.gym_id AND umm.member_id IN ${IN}))
        AND EXISTS (SELECT 1 FROM product_professional_services sips
                     WHERE sips.product_id = umss.product_id AND sips.gym_id = par.gym_id
                       AND sips.professional_service_id = ?)
      ORDER BY par.renewal_date ASC, par.id ASC`,
    [gymId, ...ids, ...ids, serviceId],
  );

  const names = await memberNames(gymId, ids);
  const iso = (v: Date | string) => (v instanceof Date ? v.toISOString() : new Date(v).toISOString());
  const entry = (reason: GrantHistoryReason) => (r: any): BalanceHistoryEntry => {
    const memberId = r.member_id == null ? null : Number(r.member_id);
    return {
      kind: 'grant', at: iso(r.at), quantity: Number(r.quantity), reason,
      balance_before: null, balance_after: null, actor: r.actor ?? null,
      source_name: r.source_name ?? null,
      ...(memberId == null ? {} : { member_id: memberId, member_name: names.get(memberId) ?? null }),
    };
  };
  return [
    ...packages.map(entry('class_package')),
    ...purchases.map(entry('product_purchase')),
    ...allowances.map(entry('plan_allowance')),
    ...promotions.map(entry('promotion')),
    ...lines.map(entry('recurring_product')),
    ...renewals.map(entry('plan_renewal')),
  ].filter((e) => e.quantity > 0);
}

async function memberNames(gymId: string, ids: number[]): Promise<Map<number, string>> {
  const { rows } = await db.query(`SELECT id, name FROM members WHERE gym_id = ? AND id IN ${inList(ids)}`, [gymId, ...ids]);
  return new Map(rows.map((r: any) => [Number(r.id), r.name]));
}
