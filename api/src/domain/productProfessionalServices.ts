import { db, Tx } from '../infra/db';

/**
 * #546: links Session-type ('type' = 'sessions') Products to one or
 * more Professional Services (#484) via the `product_professional_services`
 * join table (migration 153). Many-to-many: a session package may bundle
 * sessions delivered by different Professional Services. Mirrors the shape
 * of `nutritionLibrary.ts`'s category/quality helpers (#501).
 */

export interface LinkedProfessionalService {
  id: number;
  name: string;
  is_system: number;
  /** #4557: the service's Sharing Type (#4493), from which a sessions Product's reads. */
  sharing_type: string;
}

/** Return linked Professional Services for a set of product IDs, as a map: product_id -> [{id, name, is_system, sharing_type}]. */
export async function loadProfessionalServicesMap(
  productIds: number[],
): Promise<Record<number, LinkedProfessionalService[]>> {
  if (productIds.length === 0) return {};
  const marks = productIds.map(() => '?').join(',');
  const { rows } = await db.query<{ product_id: number; id: number; name: string; is_system: number; sharing_type: string }>(
    `SELECT sips.product_id, ps.id, ps.name, ps.is_system, ps.sharing_type
     FROM product_professional_services sips
     JOIN professional_services ps ON ps.id = sips.professional_service_id
     WHERE sips.product_id IN (${marks}) AND ps.deleted_at IS NULL
     ORDER BY ps.is_system DESC, ps.name ASC`,
    productIds,
  );
  const map: Record<number, LinkedProfessionalService[]> = {};
  for (const row of rows) {
    if (!map[row.product_id]) map[row.product_id] = [];
    map[row.product_id].push({ id: row.id, name: row.name, is_system: row.is_system, sharing_type: row.sharing_type });
  }
  return map;
}

/**
 * Validate that `ids` references Professional Services visible to this gym
 * (a global system row, or a row owned by this gym) and not soft-deleted —
 * the same visibility rule `GET /professional-services` uses. An empty or
 * omitted selection passes here; whether a sessions Product may be saved
 * without one is `professionalServiceRequirement()`'s to decide (#4557).
 */
export async function validateProfessionalServiceIds(
  gymId: string,
  ids: unknown,
  currentIds: number[] = [],
): Promise<{ error: string } | null> {
  if (ids === undefined || ids === null) return null;
  if (!Array.isArray(ids)) return { error: 'professional_service_ids must be an array' };
  if (ids.length === 0) return null;
  // #1827: a Product has at most one Professional Service. A legacy Product that already
  // holds several keeps them only while a request sends back exactly that stored set,
  // so an unrelated edit never fails and no association is silently dropped or chosen.
  const distinct = Array.from(new Set(ids));
  const unchangedLegacy = distinct.length === currentIds.length && distinct.every((id) => currentIds.includes(id as number));
  if (distinct.length > 1 && !unchangedLegacy) {
    return { error: 'A product can have at most one professional service' };
  }
  if (ids.some((id) => typeof id !== 'number' || !Number.isInteger(id) || id <= 0)) {
    return { error: 'professional_service_ids must be positive integers' };
  }
  const uniqueIds = Array.from(new Set(ids));
  const marks = uniqueIds.map(() => '?').join(',');
  // #2440: a service newly linked must be active for this gym (same rule as Activity
  // Types and Calendar Events). A link the Product already holds stays valid when
  // sent back, so deactivating a service never blocks an unrelated edit.
  const { rows } = await db.query<{ id: number }>(
    `SELECT ps.id FROM professional_services ps
     LEFT JOIN gym_professional_services gps
       ON gps.professional_service_id = ps.id AND gps.gym_id = ?
     WHERE ps.id IN (${marks}) AND (ps.gym_id IS NULL OR ps.gym_id = ?) AND ps.deleted_at IS NULL
       AND (COALESCE(gps.status, 'active') = 'active' OR ps.id IN (${currentIds.length ? currentIds.map(() => '?').join(',') : 'NULL'}))`,
    [gymId, ...uniqueIds, gymId, ...currentIds],
  );
  if (rows.length !== uniqueIds.length) {
    return { error: 'One or more professional_service_ids are invalid, inactive for this gym, or do not belong to this gym' };
  }
  return null;
}

/**
 * Replace all Professional Service links for a product inside the
 * caller's transaction, so the join rows are always written atomically
 * alongside the product's own insert/update (#546 requirement 8).
 * Pass an empty array (or call directly) to clear all links, which is what
 * happens when a Product's type changes away from 'sessions'.
 */
export async function replaceProfessionalServices(
  tx: Tx,
  gymId: string,
  productId: number,
  professionalServiceIds: number[],
  createdByMembershipId: number | null,
): Promise<void> {
  await tx.query('DELETE FROM product_professional_services WHERE product_id = ?', [productId]);
  const uniqueIds = Array.from(new Set(professionalServiceIds));
  for (const psId of uniqueIds) {
    await tx.query(
      `INSERT INTO product_professional_services
         (gym_id, product_id, professional_service_id, created_by_membership_id)
       VALUES (?, ?, ?, ?)`,
      [gymId, productId, psId, createdByMembershipId],
    );
  }
}
