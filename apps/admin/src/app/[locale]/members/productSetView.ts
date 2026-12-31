// #1463 — the Products tab's ProductSet presentation, as pure decisions.
//
// Nothing here prices, charges or decides lifecycle: the version's status, its
// configuration and its forecast are the server's (`/product-sets`). This only
// names a version, and splits the Products its configuration carries into the
// two groups the tab shows, so both are assertable without a component harness.

import type { ProductSetSummary } from './membershipConfiguration';

/** #4881 — one Membership Plan of the version with its frozen benefit lines, as `GET /product-sets/:id` reports it (`plans`). */
export interface ProductSetPlanConfigurationLike {
  planInstanceKey?: string | null;
  planName?: string | null;
  membershipFeePrice?: number | null;
  planBenefits?: Array<{
    productId: number; name: string; category: string; quantity: number; unitPrice: number;
    billingFrequency: string | null;
  }>;
}

/** What belongs to the version rather than to a plan of it: its Additional Periodic Services (`configuration`). */
export interface ProductSetConfigurationLike {
  services?: Array<{
    id: number; productId: number; name: string; quantity: number; unitPrice: number;
    billingFrequency: string | null; startsOn: string; endsOn: string | null;
  }>;
}

export interface ProductSetProductLine {
  key: string;
  name: string;
  quantity: number;
  unitPrice: number;
  billingFrequency: string | null;
}

export interface ProductSetProducts {
  oneOff: ProductSetProductLine[];
  recurring: ProductSetProductLine[];
}

/**
 * #4881 — how a version is named after its Membership Plans: all of them, in the order it lists them,
 * since none of them stands for the version. `null` when it holds none.
 */
export function productSetPlanNames(set: Pick<ProductSetSummary, 'plans'>): string | null {
  const names = set.plans.map((p) => p.plan_name).filter((n): n is string => !!n);
  return names.length > 0 ? names.join(', ') : null;
}

/**
 * The derived label of a Product Set: `<Plan names> — #<id>`, or the caller's
 * resolved "Products only" wording for a set that carries no plan. There is
 * no stored name (#1463's default), so every surface composes it here; since
 * #2125 M5d there is no version number either, so the set's own id names it.
 */
export function productSetName(
  set: Pick<ProductSetSummary, 'plans' | 'id'>,
  noPlanLabel: string,
): string {
  return `${productSetPlanNames(set) ?? noPlanLabel} — #${set.id}`;
}

/** The `members` locale key of a status badge; unknown statuses read as the raw value's own key-less fallback (`null`). */
export function productSetStatusKey(status: string, expired: boolean): string | null {
  if (status === 'in_cart' && expired) return 'product_set_status_expired';
  switch (status) {
    case 'in_cart': return 'product_set_status_in_cart';
    case 'pending_payment': return 'product_set_status_pending_payment';
    case 'active': return 'product_set_status_active';
    case 'superseded': return 'product_set_status_superseded';
    default: return null;
  }
}

/**
 * One-off Products are the One-off and Session benefit lines (a
 * Sessions package is bought once); Recurring Products are its Period benefit
 * lines and the Additional Periodic Services attached to the version. Every plan
 * of the version contributes its lines (#4881).
 */
export function splitProductSetProducts(
  config: ProductSetConfigurationLike | null | undefined,
  plans: readonly ProductSetPlanConfigurationLike[] | null | undefined,
): ProductSetProducts {
  const oneOff: ProductSetProductLine[] = [];
  const recurring: ProductSetProductLine[] = [];
  (plans ?? []).forEach((plan, i) => {
    for (const b of plan.planBenefits ?? []) {
      const line = {
        key: `${plan.planInstanceKey ?? i}-${b.category}-${b.productId}`,
        name: b.name, quantity: b.quantity, unitPrice: b.unitPrice, billingFrequency: b.billingFrequency,
      };
      (b.category === 'periodical' ? recurring : oneOff).push(line);
    }
  });
  for (const s of config?.services ?? []) {
    recurring.push({
      key: `service-${s.id}`,
      name: s.name, quantity: s.quantity, unitPrice: s.unitPrice, billingFrequency: s.billingFrequency,
    });
  }
  return { oneOff, recurring };
}

/** #1490 — every Product the version carries (One-off and Recurring), counted from the lines themselves. */
export function productSetProductCount(products: ProductSetProducts): number {
  return products.oneOff.length + products.recurring.length;
}
