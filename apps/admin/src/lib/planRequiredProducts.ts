// #3651 — the Admin half of a Plan Promotion that requires Products the Plan does not include.
//
// Assigning a plan (or adding one to the cart) with such a Promotion answers
// `409 promotion_requires_products` until staff confirm it; this module only recognises that answer
// and works out what declining leaves selected. What is missing, and the lines it becomes, are the
// server's (`domain/planPromotionRequiredProducts.ts`): nothing here decides them.

import { requiringPromotions, type RequiredProduct } from '@/app/[locale]/members/purchasedProductsView';

/** The Products the 409 names, or `null` for any other failure. */
export function planRequiredProductsOf(err: unknown): RequiredProduct[] | null {
  const e = err as { status?: number; body?: { error?: string; products?: unknown } } | null;
  if (e?.status !== 409 || e.body?.error !== 'promotion_requires_products') return null;
  return Array.isArray(e.body.products) && e.body.products.length > 0 ? (e.body.products as RequiredProduct[]) : null;
}

/** Declining: the selection without every Promotion that requires one of the Products. */
export function withoutRequiringPromotions(selectedIds: readonly number[], products: readonly RequiredProduct[]): number[] {
  const requiring = new Set(requiringPromotions(products).map((p) => p.id));
  return selectedIds.filter((id) => !requiring.has(id));
}
