/**
 * #4033: recognises the API's refusal to activate a Membership Plan or a
 * Promotion that configures an Inactive or Deleted Product
 * (`409 { code: 'inactive_products', products }`) and words it from locale keys.
 * The rule itself is the API's (`domain/productDependencyStatus.ts`); this
 * module only reads the answer.
 */

export interface BlockingProduct { id: number; name: string; status: 'inactive' | 'deleted' }

export function inactiveProductsOf(err: unknown): BlockingProduct[] | null {
  const e = err as { status?: number; body?: { code?: string; products?: unknown } } | null;
  if (!e || e.status !== 409 || e.body?.code !== 'inactive_products') return null;
  const products = e.body.products;
  if (!Array.isArray(products) || products.length === 0) return null;
  return products.filter((p): p is BlockingProduct =>
    !!p && typeof p.name === 'string' && (p.status === 'inactive' || p.status === 'deleted'));
}

type Translate = (key: string, values?: Record<string, string | number>) => string;

/**
 * The toast sentence: `t` is the `dependencies` namespace. Answers null when the
 * error is not that refusal, so the caller falls back to its own message.
 */
export function inactiveProductsMessage(
  err: unknown, entity: 'membership_plan' | 'promotion', t: Translate,
): string | null {
  const products = inactiveProductsOf(err);
  if (!products || products.length === 0) return null;
  const list = products
    .map((p) => t(p.status === 'deleted' ? 'blocking_product_deleted' : 'blocking_product_inactive', { name: p.name }))
    .join(', ');
  return t(entity === 'membership_plan' ? 'activation_blocked_plan' : 'activation_blocked_promotion', { products: list });
}
