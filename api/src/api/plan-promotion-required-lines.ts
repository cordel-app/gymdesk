// #3651 — the SQL half of `domain/planPromotionRequiredProducts.ts`: the grants the chosen Plan
// Promotions carry, the Products a plan snapshot already holds, and the one writer of the lines a
// confirmed requirement adds.
//
// Both staff paths that assign a plan with Promotions (`POST /membership-plans/:id/assign` and the
// cart's `POST /product-sets/:id/plans`) call `ensurePlanPromotionRequiredLines()` inside the
// transaction that writes the plan snapshot, before the Promotions are applied: until staff confirm
// it answers `409 promotion_requires_products` (and the transaction rolls back, so nothing is left
// behind); once confirmed it adds the lines. Optional grants are never added, and a Product the
// snapshot already carries is never duplicated.

import type { Tx } from '../infra/db';
import { DEFAULT_PROMOTION_TARGET } from '../domain/promotionTarget';
import { DEFAULT_BENEFIT_ACTION } from '../domain/productBenefitActions';
import { productSessionFrequency } from '../domain/sessionBenefitFrequency';
import type { ProductBenefitCategory } from '../domain/productClassification';
import {
  missingPlanPromotionProducts,
  planRequiredProductsRefusal,
  type PlanPromotionGrantRef,
  type PlanRequiredProduct,
} from '../domain/planPromotionRequiredProducts';
import { PLAN_LINE_TABLE, PLAN_LINE_CATEGORIES } from './plan-snapshot-lines';
import { productDescriptionSql, productNameSql } from '../domain/productDisplayName';

type Exec = { query: Tx['query'] };

const GRANT_TABLE: Record<ProductBenefitCategory, string> = {
  session: 'promotion_session',
  oneoff: 'promotion_oneoff',
  periodical: 'promotion_periodical',
};

/** Every grant of the chosen Plan Promotions, in section then Product-name order. */
export async function loadPlanPromotionGrants(exec: Exec, gymId: string, promotionIds: readonly number[]): Promise<PlanPromotionGrantRef[]> {
  if (promotionIds.length === 0) return [];
  const marks = promotionIds.map(() => '?').join(',');
  const grants: PlanPromotionGrantRef[] = [];
  for (const category of PLAN_LINE_CATEGORIES) {
    const { rows } = await exec.query<any>(
      `SELECT b.promotion_id, b.product_id, b.quantity, b.requirement, ${productNameSql('pr')} AS product_name,
              pr.one_per_member, ${productDescriptionSql('pr')} AS product_description, pr.image_url AS product_image_url,
              pr.image_thumbnail_url AS product_image_thumbnail_url, pr.billing_frequency AS product_billing_frequency,
              p.name AS promotion_name, p.description AS promotion_description,
              p.image_url AS promotion_image_url, p.image_thumbnail_url AS promotion_image_thumbnail_url
         FROM ${GRANT_TABLE[category]} b
         JOIN promotions p ON p.id = b.promotion_id AND p.gym_id = b.gym_id
         JOIN products pr ON pr.id = b.product_id AND pr.gym_id = b.gym_id
        WHERE b.gym_id = ? AND b.promotion_id IN (${marks}) AND p.applies_to = ? AND pr.deleted_at IS NULL
        ORDER BY pr.name ASC`,
      [gymId, ...promotionIds, DEFAULT_PROMOTION_TARGET],
    );
    for (const r of rows) grants.push({ ...r, category });
  }
  return grants;
}

/** The Products the plan snapshot carries a line for, in any section. */
async function loadPresentProductIds(exec: Exec, gymId: string, planSnapshotId: number): Promise<Set<number>> {
  const ids = new Set<number>();
  for (const category of PLAN_LINE_CATEGORIES) {
    const { rows } = await exec.query<{ product_id: number }>(
      `SELECT product_id FROM ${PLAN_LINE_TABLE[category]} WHERE plan_snapshot_id = ? AND gym_id = ?`,
      [planSnapshotId, gymId]);
    for (const r of rows) ids.add(Number(r.product_id));
  }
  return ids;
}

/** The required Products of `promotionIds` the plan snapshot does not hold yet. */
export async function loadMissingPlanPromotionProducts(
  exec: Exec, gymId: string, planSnapshotId: number, promotionIds: readonly number[],
): Promise<PlanRequiredProduct[]> {
  if (promotionIds.length === 0) return [];
  const grants = await loadPlanPromotionGrants(exec, gymId, promotionIds);
  if (!grants.some((g) => g.requirement === 'mandatory')) return [];
  return missingPlanPromotionProducts(grants, await loadPresentProductIds(exec, gymId, planSnapshotId));
}

/**
 * Writes one plan line per required Product, frozen from the catalogue as every other snapshot
 * line is: the Product's own price, the default treatment (the Promotion's grant is what discounts
 * it, priced by the engine from the application's own snapshot), Optional (a line staff add is
 * Optional, #2624 stage 2), the Product's session Frequency. Who the units are for is decided at
 * commit by `syncPlanLineAllocations()`, as for every line. A Product that is no longer active
 * cannot be added, so the Promotion is refused rather than applied without it.
 */
async function insertRequiredPlanLines(tx: Tx, gymId: string, planSnapshotId: number, products: readonly PlanRequiredProduct[]) {
  for (const product of products) {
    const { rows } = await tx.query<any>(
      `SELECT gc.id, NULLIF(${productNameSql('gc')}, '') AS name, gc.type, gc.billing_frequency, gc.amount, gc.currency, gc.status, ct.name AS charge_type_name
         FROM products gc LEFT JOIN charge_types ct ON ct.id = gc.charge_type_id
        WHERE gc.id = ? AND gc.gym_id = ? AND gc.deleted_at IS NULL`,
      [product.id, gymId]);
    const item = rows[0];
    if (!item || item.status !== 'active') {
      throw Object.assign(new Error(`${product.name} is not available, so the Promotion cannot be applied`), {
        status: 409, body: { error: 'required_product_unavailable', message: `${product.name} is not available, so the Promotion cannot be applied`, product_id: product.id },
      });
    }
    const session = product.category === 'session';
    await tx.query(
      `INSERT INTO ${PLAN_LINE_TABLE[product.category]}
         (gym_id, plan_snapshot_id, product_id, quantity, item_name, item_type, item_billing_frequency,
          unit_price, currency, \`action\`, \`value\`, mandatory${session ? ', frequency' : ''})
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 0${session ? ', ?' : ''})`,
      [
        gymId, planSnapshotId, item.id, product.quantity,
        item.name ?? item.charge_type_name ?? `Product #${item.id}`, item.type ?? 'other',
        item.billing_frequency, item.amount != null ? Number(item.amount) : 0, item.currency,
        DEFAULT_BENEFIT_ACTION,
        ...(session ? [productSessionFrequency(item.billing_frequency)] : []),
      ]);
  }
}

/**
 * The rule both staff assignment paths ask, inside the transaction that wrote the plan snapshot and
 * before the Promotions are applied. Unconfirmed with something missing, it throws the
 * `409 promotion_requires_products` (`status` + `body`), which rolls the whole assignment back;
 * confirmed, it adds the lines and answers them.
 */
export async function ensurePlanPromotionRequiredLines(tx: Tx, input: {
  gymId: string; planSnapshotId: number; promotionIds: readonly number[]; confirmed: boolean;
}): Promise<PlanRequiredProduct[]> {
  const missing = await loadMissingPlanPromotionProducts(tx, input.gymId, input.planSnapshotId, input.promotionIds);
  if (missing.length === 0) return [];
  if (!input.confirmed) {
    const body = planRequiredProductsRefusal(missing);
    throw Object.assign(new Error(body.message), { status: 409, body });
  }
  await insertRequiredPlanLines(tx, input.gymId, input.planSnapshotId, missing);
  return missing;
}
