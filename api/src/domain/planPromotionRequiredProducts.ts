// #3651 — which Products a Membership Plan Promotion obliges an assignment to carry that the plan
// does not, and the plan line each one becomes. Pure — no DB.
//
// A Promotion's grant row (`promotion_{session,oneoff,periodical}`) carries `requirement`
// (`mandatory` | `optional`, #959). For a Plan Promotion, a `mandatory` grant whose Product the
// assignment's plan snapshot holds no line for is a *missing required Product*: staff confirm it and
// it is added to the snapshot as a line, or the Promotion is not applied. Which Products are missing
// and how each is described is `missingMandatoryProducts()` (#2374/#3236's rule for a Product
// Promotion), so the two confirmation dialogs say the same thing; this module only adds what a plan
// line needs on top: its section and its quantity.

import { isOnePerMemberFlag } from './planBenefitOnePerMember';
import {
  missingMandatoryProducts,
  type PromotionGrantRef,
  type RequiredProduct,
} from './promotionRequiredProducts';
import type { ProductBenefitCategory } from './productClassification';

export interface PlanPromotionGrantRef extends PromotionGrantRef {
  /** The grant table the row came from, which is the plan section the line goes in. */
  category: ProductBenefitCategory;
  /** The grant's own number: units for a session/one-off grant, the Duration for a periodical one (#1135). */
  quantity: unknown;
  /** `products.one_per_member` (#3629): such a line is one unit, whatever the grant says. */
  one_per_member?: unknown;
}

export interface PlanRequiredProduct extends RequiredProduct {
  category: ProductBenefitCategory;
  /** The quantity the added plan line is written with. */
  quantity: number;
}

/**
 * The quantity of the plan line a required Product becomes. A session or one-off grant covers that
 * many units, so the line carries as many as the largest requiring grant (a smaller line would leave
 * granted units with nothing to cover); a periodical grant's number is a Duration, never units, so its
 * line is one unit (the engine's own grant-only item, `collectBillableItems()`, already bills it so).
 * A One per Member Product is one unit (#3629).
 */
export function requiredLineQuantity(category: ProductBenefitCategory, grantQuantities: readonly unknown[], onePerMember: unknown): number {
  if (category === 'periodical' || isOnePerMemberFlag(onePerMember)) return 1;
  const largest = Math.max(0, ...grantQuantities.map((q) => Math.trunc(Number(q)) || 0));
  return Math.max(1, largest);
}

/**
 * The mandatory Products of the chosen Plan Promotions the plan snapshot does not hold yet, each
 * once, in grant order, with the section and quantity its line takes. A Product the snapshot holds
 * (`presentProductIds`) is never added again; an optional grant is never listed.
 */
export function missingPlanPromotionProducts(
  grants: readonly PlanPromotionGrantRef[],
  presentProductIds: ReadonlySet<number>,
): PlanRequiredProduct[] {
  const missing = missingMandatoryProducts(grants, -1, presentProductIds);
  return missing.map((product) => {
    const own = grants.filter((g) => Number(g.product_id) === product.id && g.requirement === 'mandatory');
    const category = own[0].category;
    return {
      ...product,
      category,
      quantity: requiredLineQuantity(category, own.filter((g) => g.category === category).map((g) => g.quantity), own[0].one_per_member),
    };
  });
}

/** The 409 a staff assignment answers until the required Products are confirmed. */
export function planRequiredProductsRefusal(products: readonly PlanRequiredProduct[]) {
  return {
    error: 'promotion_requires_products',
    code: 'promotion_requires_products',
    message: 'The selected Promotion requires Products this plan does not include.',
    products,
  };
}
