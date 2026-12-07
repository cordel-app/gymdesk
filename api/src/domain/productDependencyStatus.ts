/**
 * #4033: a Membership Plan or a Promotion holds its Products only while they are
 * live. This module is the one place that decides it, for both directions:
 *
 *  - activating a Plan or a Promotion is refused while any Product it configures
 *    is Inactive or Deleted (`blockingProducts()`, `inactiveProductsBody()`);
 *  - deleting a Product marks the live Plans that configure it Inactive and
 *    deactivates the Active Promotions that do (`deactivatedByProductDelete()`).
 *
 * Pure: the SQL half is `api/product-dependency-status.ts`.
 */

export type BlockingProductStatus = 'inactive' | 'deleted';

export interface ConfiguredProductRow {
  id: number;
  name: string;
  status: string;
  deleted_at: Date | string | null;
}

export interface BlockingProduct {
  id: number;
  name: string;
  status: BlockingProductStatus;
}

/** The configured Products that stop an activation: Deleted first wins over Inactive. */
export function blockingProducts(rows: ConfiguredProductRow[]): BlockingProduct[] {
  const seen = new Set<number>();
  const out: BlockingProduct[] = [];
  for (const r of rows) {
    const id = Number(r.id);
    if (seen.has(id)) continue;
    seen.add(id);
    if (r.deleted_at != null) out.push({ id, name: r.name, status: 'deleted' });
    else if (r.status !== 'active') out.push({ id, name: r.name, status: 'inactive' });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name) || a.id - b.id);
}

export const INACTIVE_PRODUCTS_CODE = 'inactive_products';

/** The 409 body an activation refused by `blockingProducts()` answers with. */
export function inactiveProductsBody(entity: 'membership_plan' | 'promotion', products: BlockingProduct[]) {
  const list = products.map((p) => `${p.name} (${p.status})`).join(', ');
  const what = entity === 'membership_plan' ? 'plan' : 'promotion';
  return {
    error: `This ${what} cannot be activated because it includes products that are not active: ${list}.`,
    code: INACTIVE_PRODUCTS_CODE,
    entity,
    products,
  };
}

/** Whether a status write is an activation (a row not stored Active asked to become Active). */
export function isActivation(storedStatus: string | null | undefined, requested: unknown): boolean {
  return requested === 'active' && storedStatus !== 'active';
}

/**
 * What a Product delete deactivates. A Plan that is already Inactive is left as
 * it is; a Promotion changes only while it is Active (an Inactive or Expired one
 * undergoes no status change).
 */
export function deactivatedByProductDelete(
  kind: 'membership_plan' | 'promotion', status: string,
): boolean {
  return kind === 'membership_plan' ? status !== 'inactive' : status === 'active';
}
