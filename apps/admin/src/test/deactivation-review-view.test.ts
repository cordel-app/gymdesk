import { describe, expect, it } from 'vitest';
import { deactivationReviewGroups } from '../app/[locale]/members/deactivationReviewView';
import type { PurchasedProduct } from '../app/[locale]/members/purchasedProductsView';

// #4283 — which services the Deactivate member review lists.
function product(over: Partial<PurchasedProduct>): PurchasedProduct {
  return {
    id: 1, product_id: 10, status: 'active', product_name: 'Locker', product_type: 'rental',
    billing_frequency: 'month', units: null, amount: 10, currency: 'EUR', purchased_at: null,
    created_at: null, created_by: null, regular_amount: 10, promotion: null, ...over,
  };
}

describe('#4283: deactivation review groups', () => {
  it('lists held recurring Products, current plans and unconsumed services, in that order', () => {
    const groups = deactivationReviewGroups({
      products: [
        product({ id: 1, source: 'recurring', quantity: 2, ends_at: '2027-01-31', product_image_thumbnail_url: 't.webp' }),
        product({ id: 2, source: 'recurring', status: 'in_cart' }),
        product({ id: 3, source: 'one_off' }),
      ],
      plans: [
        { id: 7, plan_name: 'Gold', status: 'active', ends_at: null, is_current: true, is_past: false, plan_image_thumbnail_url: 'p.webp' },
        { id: 8, plan_name: 'Old', status: 'cancelled', ends_at: '2026-01-01', is_current: false, is_past: true },
        { id: 9, plan_name: 'Cart', status: 'in_cart', ends_at: null, is_current: true, is_past: false },
        { id: 10, plan_name: 'Ending', status: 'active_cancel_at_period_end', ends_at: '2027-02-01', is_current: true, is_past: false },
      ],
      wallet: [
        { professional_service_id: 5, name: 'PT', total_items: 3, image_thumbnail_url: 's.webp' },
        { professional_service_id: 6, name: 'Used up', total_items: 0 },
      ],
    });
    expect(groups.map((g) => g.kind)).toEqual(['recurring_product', 'plan', 'professional_service']);
    expect(groups[0].items).toEqual([
      { kind: 'recurring_product', key: 'recurring-1', name: 'Locker', thumbnailUrl: 't.webp', quantity: 2, endsAt: '2027-01-31' },
    ]);
    expect(groups[1].items.map((i) => [i.name, i.endsAt, i.thumbnailUrl])).toEqual([
      ['Gold', null, 'p.webp'],
      ['Ending', '2027-02-01', null],
    ]);
    expect(groups[2].items).toEqual([
      { kind: 'professional_service', key: 'service-5', name: 'PT', thumbnailUrl: 's.webp', quantity: 3, endsAt: null },
    ]);
  });

  it('leaves out an empty group, and answers nothing when nothing is active', () => {
    expect(deactivationReviewGroups({ products: [], plans: [], wallet: [{ professional_service_id: 1, name: 'x', total_items: 0 }] })).toEqual([]);
  });
});
