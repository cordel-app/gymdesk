// #3620 — the SQL half of `domain/promotionEnrollment.ts`: the Promotion ↔ Product
// lines the rule reads, and the three writes that can introduce a conflict (a
// Promotion's enrollment status or target, a Promotion's Product lines, a
// Product's enrollment status). Each answers the conflicts the write would add;
// the route refuses with `staffOnlyMandatoryConflictBody()` when there are any.

import { db } from '../infra/db';
import {
  introducedConflicts,
  type PromotionEnrollmentLine,
  type StaffOnlyMandatoryConflict,
} from '../domain/promotionEnrollment';
import { productNameSql } from '../domain/productDisplayName';

const GRANT_TABLES = ['promotion_session', 'promotion_oneoff', 'promotion_periodical'] as const;
type GrantTable = (typeof GRANT_TABLES)[number];

interface StoredLine extends PromotionEnrollmentLine { grant_table: GrantTable }

async function loadLines(gymId: string, where: 'promotion' | 'product', id: number): Promise<StoredLine[]> {
  const column = where === 'promotion' ? 'b.promotion_id' : 'b.product_id';
  const arms = GRANT_TABLES.map((table) => `
    SELECT '${table}' AS grant_table, p.id AS promotion_id, p.name AS promotion_name,
           p.applies_to AS promotion_applies_to, p.enrollment_status AS promotion_enrollment_status,
           b.product_id, ${productNameSql('pr')} AS product_name, pr.enrollment_status AS product_enrollment_status,
           b.requirement
      FROM ${table} b
      JOIN promotions p ON p.id = b.promotion_id AND p.gym_id = b.gym_id
      JOIN products pr ON pr.id = b.product_id AND pr.gym_id = b.gym_id
     WHERE b.gym_id = ? AND ${column} = ? AND p.lifecycle_status != 'deleted' AND pr.deleted_at IS NULL`);
  const { rows } = await db.query<StoredLine>(arms.join(' UNION ALL '), GRANT_TABLES.flatMap(() => [gymId, id]));
  return rows.map((r) => ({ ...r, promotion_id: Number(r.promotion_id), product_id: Number(r.product_id) }));
}

/** Conflicts a change of the Promotion's own `applies_to` / `enrollment_status` would add. */
export async function conflictsFromPromotionChange(
  gymId: string,
  promotionId: number,
  next: { applies_to?: string | null; enrollment_status?: string | null },
): Promise<StaffOnlyMandatoryConflict[]> {
  if (next.applies_to == null && next.enrollment_status == null) return [];
  const before = await loadLines(gymId, 'promotion', promotionId);
  const after = before.map((line) => ({
    ...line,
    promotion_applies_to: next.applies_to ?? line.promotion_applies_to,
    promotion_enrollment_status: next.enrollment_status ?? line.promotion_enrollment_status,
  }));
  return introducedConflicts(before, after);
}

/** Conflicts a replace-all of one grant section would add. `requirement` is the one the line will be stored with. */
export async function conflictsFromPromotionLines(
  gymId: string,
  promotionId: number,
  table: string,
  items: readonly { product_id: number; requirement: string }[],
): Promise<StaffOnlyMandatoryConflict[]> {
  const { rows: promos } = await db.query<any>(
    'SELECT id, name, applies_to, enrollment_status FROM promotions WHERE id = ? AND gym_id = ?',
    [promotionId, gymId],
  );
  const promo = promos[0];
  if (!promo || items.length === 0) return [];
  const before = await loadLines(gymId, 'promotion', promotionId);
  const ids = [...new Set(items.map((i) => i.product_id))];
  const { rows: products } = await db.query<any>(
    `SELECT p.id, ${productNameSql('p')} AS name, p.enrollment_status FROM products p WHERE p.gym_id = ? AND p.id IN (${ids.map(() => '?').join(',')})`,
    [gymId, ...ids],
  );
  const byId = new Map(products.map((p: any) => [Number(p.id), p]));
  const after: PromotionEnrollmentLine[] = [
    ...before.filter((line) => line.grant_table !== table),
    ...items.flatMap((item) => {
      const product = byId.get(item.product_id);
      return product ? [{
        promotion_id: Number(promo.id), promotion_name: promo.name,
        promotion_applies_to: promo.applies_to, promotion_enrollment_status: promo.enrollment_status,
        product_id: item.product_id, product_name: product.name,
        product_enrollment_status: product.enrollment_status, requirement: item.requirement,
      }] : [];
    }),
  ];
  return introducedConflicts(before, after);
}

/** Conflicts a change of a Product's `enrollment_status` would add, across every Promotion carrying it. */
export async function conflictsFromProductChange(
  gymId: string,
  productId: number,
  nextEnrollmentStatus: string | null | undefined,
): Promise<StaffOnlyMandatoryConflict[]> {
  if (nextEnrollmentStatus == null) return [];
  const before = await loadLines(gymId, 'product', productId);
  const after = before.map((line) => ({ ...line, product_enrollment_status: nextEnrollmentStatus }));
  return introducedConflicts(before, after);
}

/** Which of `promotionIds` are Staff Only — refused on a member's own request. */
export async function staffOnlyPromotionIds(gymId: string, promotionIds: readonly number[]): Promise<number[]> {
  if (promotionIds.length === 0) return [];
  const { rows } = await db.query<{ id: number }>(
    `SELECT id FROM promotions WHERE gym_id = ? AND enrollment_status = 'staff_only'
        AND id IN (${promotionIds.map(() => '?').join(',')})`,
    [gymId, ...promotionIds],
  );
  return rows.map((r) => Number(r.id));
}
