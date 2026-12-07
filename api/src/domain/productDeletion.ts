/**
 * #3992 — which Products a gym may delete, decided in one place.
 *
 * A Product the gym created itself (`is_system = 0`) has always been
 * deletable. A Product that came from a System Product template — imported
 * through Import System Products, or seeded from one at gym creation — records
 * that template in `base_product_id` (#1851) and is deletable too: it is the
 * gym's own copy, and importing the template again creates a new one (the live
 * keys of migration 543). A System Product with no template (a charge type
 * seeded with the column defaults, or a pre-#1851 row the backfill could not
 * match) has nothing to be imported again from and stays undeletable.
 *
 * Deleting is always the soft delete `products` has carried since #949
 * (`deleted_at`, `deleted_by`); a deleted Product is restored through the
 * Recycle Bin, which asks this same rule.
 */

export interface ProductDeletionFacts {
  is_system: number | boolean | null | undefined;
  base_product_id: number | null | undefined;
}

export function isDeletableProduct(p: ProductDeletionFacts): boolean {
  return !Number(p.is_system) || (p.base_product_id !== null && p.base_product_id !== undefined);
}

/** The same rule as a SQL predicate over a `products` alias. */
export function deletableProductSql(alias: string): string {
  return `(${alias}.is_system = 0 OR ${alias}.base_product_id IS NOT NULL)`;
}
