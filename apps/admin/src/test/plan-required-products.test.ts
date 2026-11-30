import { describe, expect, it } from 'vitest';
import { planRequiredProductsOf, withoutRequiringPromotions } from '@/lib/planRequiredProducts';

const products = [
  { id: 10, name: 'Locker', required_by: [{ id: 1, name: 'A', description: null, image_url: null, image_thumbnail_url: null }] },
  { id: 11, name: 'Towel', required_by: [{ id: 1, name: 'A', description: null, image_url: null, image_thumbnail_url: null },
    { id: 3, name: 'C', description: null, image_url: null, image_thumbnail_url: null }] },
];

describe('#3651 plan required products', () => {
  it('recognises only the 409 promotion_requires_products answer', () => {
    expect(planRequiredProductsOf({ status: 409, body: { error: 'promotion_requires_products', products } })).toEqual(products);
    expect(planRequiredProductsOf({ status: 409, body: { error: 'active_plan_exists', products } })).toBeNull();
    expect(planRequiredProductsOf({ status: 400, body: { error: 'promotion_requires_products', products } })).toBeNull();
    expect(planRequiredProductsOf({ status: 409, body: { error: 'promotion_requires_products', products: [] } })).toBeNull();
    expect(planRequiredProductsOf(null)).toBeNull();
  });

  it('declining drops every requiring Promotion and keeps the rest', () => {
    expect(withoutRequiringPromotions([1, 2, 3], products)).toEqual([2]);
  });
});
