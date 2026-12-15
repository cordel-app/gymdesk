/**
 * #4033: the SQL half of `domain/productDependencyStatus.ts` — which Products a
 * Membership Plan or a Promotion configures (its three benefit sections), and the
 * deactivation a Product delete applies to them, inside the delete's transaction.
 */
import { db } from '../infra/db';
import {
  blockingProducts, type BlockingProduct, type ConfiguredProductRow,
} from '../domain/productDependencyStatus';
import { planNameSql } from '../domain/planDisplayName';
import { productNameSql } from '../domain/productDisplayName';

type Exec = { query: typeof db.query };

const PLAN_PRODUCTS_SQL = `
  SELECT p.id, ${productNameSql('p')} AS name, p.status, p.deleted_at
    FROM products p
   WHERE p.gym_id = ? AND p.id IN (
     SELECT product_id FROM membership_plan_session WHERE membership_plan_id = ?
     UNION SELECT product_id FROM membership_plan_oneoff WHERE membership_plan_id = ?
     UNION SELECT product_id FROM membership_plan_periodical WHERE membership_plan_id = ?)`;

const PROMOTION_PRODUCTS_SQL = `
  SELECT p.id, ${productNameSql('p')} AS name, p.status, p.deleted_at
    FROM products p
   WHERE p.gym_id = ? AND p.id IN (
     SELECT product_id FROM promotion_session WHERE promotion_id = ?
     UNION SELECT product_id FROM promotion_oneoff WHERE promotion_id = ?
     UNION SELECT product_id FROM promotion_periodical WHERE promotion_id = ?)`;

export async function planBlockingProducts(gymId: string, planId: number, exec: Exec = db): Promise<BlockingProduct[]> {
  const { rows } = await exec.query(PLAN_PRODUCTS_SQL, [gymId, planId, planId, planId]);
  return blockingProducts(rows as ConfiguredProductRow[]);
}

export async function promotionBlockingProducts(gymId: string, promotionId: number, exec: Exec = db): Promise<BlockingProduct[]> {
  const { rows } = await exec.query(PROMOTION_PRODUCTS_SQL, [gymId, promotionId, promotionId, promotionId]);
  return blockingProducts(rows as ConfiguredProductRow[]);
}

export interface DeactivatedEntity { id: number; name: string; previous_status: string }

/**
 * Marks Inactive every live Plan configuring the Product that is not already
 * Inactive (enrollment closed, as the Plan's own archive does) and every Active
 * Promotion configuring it. Locks the rows first; answers what moved.
 */
export async function deactivateDependentsOfProduct(
  tx: Exec, gymId: string, productId: number, actor: string | null,
): Promise<{ plans: DeactivatedEntity[]; promotions: DeactivatedEntity[] }> {
  const { rows: plans } = await tx.query(
    `SELECT mp.id, ${planNameSql('mp')} AS name, mp.lifecycle_status AS previous_status
       FROM membership_plans mp
      WHERE mp.gym_id = ? AND mp.deleted_at IS NULL AND mp.lifecycle_status <> 'inactive' AND (
            EXISTS (SELECT 1 FROM membership_plan_session x WHERE x.membership_plan_id = mp.id AND x.product_id = ?)
         OR EXISTS (SELECT 1 FROM membership_plan_oneoff x WHERE x.membership_plan_id = mp.id AND x.product_id = ?)
         OR EXISTS (SELECT 1 FROM membership_plan_periodical x WHERE x.membership_plan_id = mp.id AND x.product_id = ?))
      ORDER BY mp.id FOR UPDATE`,
    [gymId, productId, productId, productId],
  );
  const { rows: promotions } = await tx.query(
    `SELECT pr.id, pr.name, pr.lifecycle_status AS previous_status
       FROM promotions pr
      WHERE pr.gym_id = ? AND pr.lifecycle_status = 'active' AND (
            EXISTS (SELECT 1 FROM promotion_session x WHERE x.promotion_id = pr.id AND x.product_id = ?)
         OR EXISTS (SELECT 1 FROM promotion_oneoff x WHERE x.promotion_id = pr.id AND x.product_id = ?)
         OR EXISTS (SELECT 1 FROM promotion_periodical x WHERE x.promotion_id = pr.id AND x.product_id = ?))
      ORDER BY pr.id FOR UPDATE`,
    [gymId, productId, productId, productId],
  );
  for (const p of plans as DeactivatedEntity[]) {
    await tx.query(
      `UPDATE membership_plans
          SET lifecycle_status = 'inactive', enrollment_status = 'staff_only',
              modified_at = UTC_TIMESTAMP(), modified_by = ?
        WHERE id = ? AND gym_id = ?`,
      [actor, p.id, gymId],
    );
  }
  for (const p of promotions as DeactivatedEntity[]) {
    await tx.query(
      `UPDATE promotions SET lifecycle_status = 'inactive', modified_at = UTC_TIMESTAMP(), modified_by = ?
        WHERE id = ? AND gym_id = ?`,
      [actor, p.id, gymId],
    );
  }
  return { plans: plans as DeactivatedEntity[], promotions: promotions as DeactivatedEntity[] };
}
