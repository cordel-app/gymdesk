// #4200 stage 3 — the Add Plan overview reconciles the applied Promotion's required Products with
// the plan: reused where the plan carries the Product, added once where it does not. Pure.

import { describe, expect, it } from 'vitest';
import { withPromotionRequiredProducts, type MemberPlanOverview, type OverviewPromotionGrant } from '../domain/memberPlanOverview';

const product = (over: Partial<MemberPlanOverview['products'][number]>): MemberPlanOverview['products'][number] => ({
  section: 'oneoff', product_id: 1, name: 'Towel', quantity: 1, frequency: 'once', recurring: false,
  mandatory: true, action: null, value: null, original_price_incl_tax: 5, final_price_incl_tax: 5,
  original_line_price_incl_tax: 5, final_line_price_incl_tax: 5, declined: false, image_url: null,
  image_full_url: null, access: [], first_charge: null, required_by_promotion_ids: [], promotion_only: false, ...over,
});

const overview = (products: MemberPlanOverview['products'], lines: any[] = []): MemberPlanOverview => ({
  billing_duration: { free_periods: 0, paid_periods: 0, prepaid_periods: 0, bonus_periods: 0, billing_interval: 1, billing_unit: 'month', auto_renew: true },
  products, membership_fee: null,
  center_access: { mode: 'all_centers', centers: [], online: false, default_center_name: null },
  prepaid_end_date: null, initial_payment: null, initial_includes_optionals: false, recurring_total_incl_optionals: null,
  simulation: { available: true, tax_included: true, dates: [{ date: '2026-12-10', total: 0, lines } as any] },
});

const grant = (over: Partial<OverviewPromotionGrant>): OverviewPromotionGrant & { category: any; quantity: unknown } => ({
  promotion_id: 3, promotion_name: 'Welcome', product_id: 9, product_name: 'T-shirt', requirement: 'mandatory',
  category: 'oneoff', quantity: 1, product_billing_frequency: 'once', ...over,
} as any);

describe('withPromotionRequiredProducts', () => {
  it('adds a required Product the plan does not carry, priced from the first billing event', () => {
    const out = withPromotionRequiredProducts(overview([product({})], [
      { kind: 'product', product_id: 9, regular_price: 25, actual_charge: 10, benefits: [{ source: 'promotion', name: 'Welcome', action: 'fixed_price', value: 10 }] },
    ]), [grant({})]);
    const added = out.products.find((p) => p.product_id === 9)!;
    expect(added).toMatchObject({
      promotion_only: true, mandatory: false, declined: false, required_by_promotion_ids: [3],
      original_line_price_incl_tax: 25, final_line_price_incl_tax: 10,
    });
    expect(added.first_charge?.adjustments).toEqual([{ source: 'promotion', name: 'Welcome', action: 'fixed_price', value: 10 }]);
  });

  it('reuses a Product the plan already carries, mandatory or optional, and never duplicates it', () => {
    const out = withPromotionRequiredProducts(
      overview([product({ product_id: 9, name: 'T-shirt', mandatory: false, declined: true })]), [grant({})]);
    expect(out.products).toHaveLength(1);
    expect(out.products[0]).toMatchObject({ promotion_only: false, required_by_promotion_ids: [3] });
  });

  it('adds nothing for an optional grant', () => {
    const base = overview([product({})]);
    expect(withPromotionRequiredProducts(base, [grant({ requirement: 'optional' })])).toBe(base);
  });
});
