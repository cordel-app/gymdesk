// #3618 — a plan snapshot carries every Product the Plan presents, the implicit mandatory ones too.
//
// #893 makes a catalogue-mandatory Product part of every Membership Plan: the Plan's reads merge it
// into its benefit sections (`mergeMandatoryBenefits()`) even when the Plan has no stored
// `membership_plan_*` row for it, and the first save of a section persists it. The snapshot writers
// copied only the stored rows, so a Plan nobody had re-saved since a Product became mandatory was
// frozen into a cart without it (Registration Fee, Insurance Fee) while staff saw it on the Plan.
//
// This is the one place that closes that gap. After a writer has copied the stored rows, it calls
// `insertImplicitMandatoryPlanLines()`, which adds — exactly as the read path presents them — every
// active, non-deleted mandatory Product of the gym that the Plan has no stored row for, in the
// section `classifyProduct()` puts it (via `mandatoryItemsForCategory()`): quantity
// `MANDATORY_BENEFIT_QUANTITY`, the default treatment, Mandatory = Yes, the Product's own session
// Frequency. A stored row always wins (it is not duplicated), and a declined entry never removes one
// of these lines, because a mandatory benefit is not declinable (#1184 — `declinedBenefitsError()`
// already refuses naming one). The plan itself is never written.

import type { Tx } from '../infra/db';
import type { ProductBenefitCategory } from '../domain/productClassification';
import {
  MANDATORY_BENEFIT_QUANTITY, MandatoryProduct, mandatoryItemsForCategory,
} from '../domain/mandatoryPlanBenefits';
import { DEFAULT_BENEFIT_ACTION } from '../domain/productBenefitActions';
import { productSessionFrequency } from '../domain/sessionBenefitFrequency';
import { planBenefitTableForCategory } from '../domain/productClassification';
import { PLAN_LINE_TABLE, PLAN_LINE_CATEGORIES } from './plan-snapshot-lines';
import { isOnlinePlan, mandatoryForPlanLocationSql } from '../domain/planProductLocation';
import { productNameSql } from '../domain/productDisplayName';

interface CandidateRow extends MandatoryProduct {
  currency: string | null;
  charge_type_name: string | null;
}

/**
 * The gym's mandatory-Product candidates for a plan at this location — the same set
 * `loadMandatoryProducts()` reads (#3744 stage 2: `mandatory_online` for an Online plan).
 */
async function loadCandidates(tx: Tx, gymId: string, online: boolean): Promise<CandidateRow[]> {
  const { rows } = await tx.query<CandidateRow>(
    `SELECT gc.id, NULLIF(${productNameSql('gc')}, '') AS name, gc.type, gc.billing_frequency, gc.status, gc.mandatory,
            gc.online_product, gc.mandatory_online,
            gc.amount, gc.currency, ct.name AS charge_type_name
       FROM products gc
       LEFT JOIN charge_types ct ON ct.id = gc.charge_type_id
      WHERE gc.gym_id = ? AND gc.deleted_at IS NULL AND gc.status = 'active'
        AND ${mandatoryForPlanLocationSql('gc', online)}
      ORDER BY gc.name ASC`,
    [gymId],
  );
  return rows;
}

/**
 * Adds the Plan's implicit mandatory Products to a freshly written plan snapshot. Returns how many
 * lines it wrote. Idempotent: a Product the snapshot already holds a line for is skipped.
 */
export async function insertImplicitMandatoryPlanLines(tx: Tx, input: {
  gymId: string;
  planSnapshotId: number;
  membershipPlanId: number;
}): Promise<number> {
  const { gymId, planSnapshotId, membershipPlanId } = input;
  const { rows: planRows } = await tx.query<{ center_access_mode: string | null }>(
    'SELECT center_access_mode FROM membership_plans WHERE id = ? AND gym_id = ?', [membershipPlanId, gymId]);
  const online = isOnlinePlan(planRows[0]?.center_access_mode);
  const candidates = await loadCandidates(tx, gymId, online);
  if (candidates.length === 0) return 0;
  let written = 0;
  for (const category of PLAN_LINE_CATEGORIES as ProductBenefitCategory[]) {
    const items = mandatoryItemsForCategory(candidates, category, online) as CandidateRow[];
    if (items.length === 0) continue;
    const { rows: stored } = await tx.query<{ product_id: number }>(
      `SELECT product_id FROM ${planBenefitTableForCategory(category)}
        WHERE membership_plan_id = ? AND gym_id = ?`, [membershipPlanId, gymId]);
    const { rows: held } = await tx.query<{ product_id: number }>(
      `SELECT product_id FROM ${PLAN_LINE_TABLE[category]} WHERE plan_snapshot_id = ? AND gym_id = ?`,
      [planSnapshotId, gymId]);
    const present = new Set([...stored, ...held].map((r) => Number(r.product_id)));
    const session = category === 'session';
    for (const item of items) {
      if (present.has(Number(item.id))) continue;
      await tx.query(
        `INSERT INTO ${PLAN_LINE_TABLE[category]}
           (gym_id, plan_snapshot_id, product_id, quantity, item_name, item_type, item_billing_frequency,
            unit_price, currency, \`action\`, \`value\`, mandatory${session ? ', frequency' : ''})
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 1${session ? ', ?' : ''})`,
        [
          gymId, planSnapshotId, item.id, MANDATORY_BENEFIT_QUANTITY,
          item.name ?? item.charge_type_name ?? `Product #${item.id}`, item.type ?? 'other',
          item.billing_frequency, item.amount != null ? Number(item.amount) : 0, item.currency,
          DEFAULT_BENEFIT_ACTION,
          ...(session ? [productSessionFrequency(item.billing_frequency)] : []),
        ]);
      written += 1;
    }
  }
  return written;
}
