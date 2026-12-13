import { describe, it, expect } from 'vitest';
import { defaultPlanPromotionId } from '../../../apps/member/src/lib/memberPlanCatalogue';

// #4331 — the Promotion an Add Plan card starts with applied: the first default,
// never one that would first ask the member to add Products.

const promo = (id: number, extra: Record<string, unknown> = {}) => ({
  id, name: `P${id}`, benefit: { action: 'waive', value: null }, duration_months: null, final_price_incl_tax: null, ...extra,
});

describe('defaultPlanPromotionId()', () => {
  it('is null when the plan has no default Promotion', () => {
    expect(defaultPlanPromotionId({ promotions: [promo(1), promo(2)] }, new Set())).toBeNull();
  });

  it('is the first default in the catalogue order', () => {
    expect(defaultPlanPromotionId({
      promotions: [promo(1), promo(2, { apply_by_default: true }), promo(3, { apply_by_default: true })],
    }, new Set())).toBe(2);
  });

  it('skips a default that requires a Product the selection does not hold', () => {
    const plan = {
      benefits: [{ section: 'oneoff' as const, product_id: 9, product_name: 'Towel', mandatory: false }],
      promotions: [
        promo(1, { apply_by_default: true, required_products: [{ product_id: 9, section: 'oneoff', name: 'Towel' }] }),
        promo(2, { apply_by_default: true }),
      ],
    };
    expect(defaultPlanPromotionId(plan, new Set())).toBe(2);
    expect(defaultPlanPromotionId(plan, new Set(['oneoff:9']))).toBe(1);
  });
});
