// #4200 stage 3 / #4225 — the Members App's Add Plan card asks before applying a Promotion that
// requires Products the selection does not include, and before removing one an applied Promotion
// requires. The decisions are pure (`lib/memberPlanCatalogue.ts`).

import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  confirmsRequiredProducts, promotionRequirementChanges, promotionsRequiringProduct,
  type MemberPlanOfferBenefit, type MemberPlanOfferPromotion,
} from '../../../apps/member/src/lib/memberPlanCatalogue';

const benefits: MemberPlanOfferBenefit[] = [
  { section: 'oneoff', product_id: 1, mandatory: true } as MemberPlanOfferBenefit,
  { section: 'periodical', product_id: 2, mandatory: false } as MemberPlanOfferBenefit,
];
const promo = (id: number, required: Array<{ product_id: number; name: string }>): MemberPlanOfferPromotion => ({
  id, name: `Promo ${id}`, benefit: { action: null, value: null }, duration_months: null, final_price_incl_tax: null,
  required_products: required.map((r) => ({ ...r, section: 'oneoff' })),
});

describe('promotionRequirementChanges()', () => {
  it('needs nothing for a Product the plan includes as mandatory', () => {
    expect(promotionRequirementChanges(benefits, promo(1, [{ product_id: 1, name: 'Towel' }]), new Set()))
      .toEqual({ select: [], added: [], names: [] });
  });
  it('reuses an optional plan line by selecting it, and asks only while it is not selected', () => {
    expect(promotionRequirementChanges(benefits, promo(1, [{ product_id: 2, name: 'Locker' }]), new Set()))
      .toEqual({ select: ['periodical:2'], added: [], names: ['Locker'] });
    expect(promotionRequirementChanges(benefits, promo(1, [{ product_id: 2, name: 'Locker' }]), new Set(['periodical:2'])).names)
      .toEqual([]);
  });
  it('lets the Promotion bring a Product the plan does not carry', () => {
    expect(promotionRequirementChanges(benefits, promo(1, [{ product_id: 9, name: 'T-shirt' }]), new Set()))
      .toEqual({ select: [], added: ['T-shirt'], names: ['T-shirt'] });
  });
});

describe('promotionsRequiringProduct()', () => {
  it('names only the applied Promotions that require the Product', () => {
    const promotions = [promo(1, [{ product_id: 9, name: 'T-shirt' }]), promo(2, [{ product_id: 9, name: 'T-shirt' }]), promo(3, [])];
    expect(promotionsRequiringProduct(promotions, [1, 3], 9).map((p) => p.id)).toEqual([1]);
    expect(promotionsRequiringProduct(promotions, [], 9)).toEqual([]);
  });
});

describe('confirmsRequiredProducts()', () => {
  it('confirms only when the applied Promotion requires Products', () => {
    expect(confirmsRequiredProducts(promo(1, [{ product_id: 9, name: 'T-shirt' }]))).toBe(true);
    expect(confirmsRequiredProducts(promo(1, []))).toBe(false);
    expect(confirmsRequiredProducts(null)).toBe(false);
  });
});

describe('locale keys', () => {
  const keys = ['promotion_requires_title', 'promotion_requires_body', 'promotion_requires_confirm', 'promotion_requires_cancel',
    'required_remove_title', 'required_remove_body', 'required_remove_confirm', 'required_remove_cancel'];
  for (const locale of ['en', 'es', 'ca']) {
    it(`${locale} carries every confirmation key`, () => {
      const messages = JSON.parse(readFileSync(resolve(__dirname, `../../../apps/member/locales/base/${locale}.json`), 'utf8'));
      for (const k of keys) expect(typeof messages.membership[k]).toBe('string');
    });
  }
});
