// #4158 — the SQL half of `domain/optionalPlanProducts.ts`: the Optional Products of an assignment's
// Membership Plan it does not hold, for the Draft's card to draw with their toggle off.
//
// Only a plan staff are still configuring (`in_cart`) is offered anything: a committed assignment's
// configuration is frozen (#635 §13–§17), so an Optional Product it was agreed without is simply not
// part of it. The rows are the Plan's own lines (quantity, treatment, Direct Discount, renewal
// Frequency) priced as the Plans card prices them (`withPlanBenefitPrices()`), so turning a toggle on
// sends back exactly what the Plan configures. Nothing is written here.

import { db } from '../infra/db';
import { planBenefitTableForCategory, type ProductBenefitCategory } from '../domain/productClassification';
import { optionalOffers } from '../domain/optionalPlanProducts';
import { loadPlanBenefits, withPlanBenefitPrices } from './membership-plans';

const CATEGORIES: ProductBenefitCategory[] = ['session', 'oneoff', 'periodical'];

export type OptionalPlanOffers = Record<ProductBenefitCategory, unknown[]>;

export const NO_OPTIONAL_OFFERS: OptionalPlanOffers = { session: [], oneoff: [], periodical: [] };

interface HeldSections {
  session_benefits: Array<{ product_id: number | string }>;
  oneoff_benefits: Array<{ product_id: number | string }>;
  periodical_benefits: Array<{ product_id: number | string }>;
}

/**
 * The offers per section for a plan of `membershipPlanId` whose configuration holds `held`.
 * Empty unless `inCart`.
 */
export async function loadOptionalPlanOffers(
  gymId: string, membershipPlanId: number | null | undefined, held: HeldSections, inCart: boolean,
): Promise<OptionalPlanOffers> {
  if (!inCart || membershipPlanId == null) return NO_OPTIONAL_OFFERS;
  const result: OptionalPlanOffers = { session: [], oneoff: [], periodical: [] };
  for (const category of CATEGORIES) {
    const rows = await loadPlanBenefits(planBenefitTableForCategory(category), membershipPlanId, gymId);
    if (rows.length === 0) continue;
    const ids = rows.map((r: any) => Number(r.product_id));
    const { rows: live } = await db.query<{ id: number }>(
      `SELECT id FROM products WHERE gym_id = ? AND deleted_at IS NULL AND status = 'active'
          AND id IN (${ids.map(() => '?').join(',')})`,
      [gymId, ...ids]);
    const available = new Set(live.map((p) => Number(p.id)));
    const candidates = rows.map((r: any) => ({
      ...r, product_id: Number(r.product_id), mandatory: r.mandatory === true, product_available: available.has(Number(r.product_id)),
    }));
    const heldIds = held[`${category}_benefits` as keyof HeldSections].map((b) => Number(b.product_id));
    const offers = optionalOffers(candidates, heldIds).map(({ product_available: _a, ...rest }) => rest);
    result[category] = withPlanBenefitPrices(offers as any);
  }
  return result;
}
