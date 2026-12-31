import { describe, expect, it } from 'vitest';
import {
  productSetName,
  productSetProductCount,
  productSetStatusKey,
  splitProductSetProducts,
} from '@/app/[locale]/members/productSetView';

const plan = (plan_name: string, plan_snapshot_id = 1) => ({ plan_snapshot_id, membership_plan_id: plan_snapshot_id, plan_name });

// #1463 — the Products tab's pure ProductSet presentation.
describe('productSetView (#1463)', () => {
  it('derives the name from the plan and version, never a stored name', () => {
    expect(productSetName({ plans: [plan('Gold')], id: 3 }, 'Products only')).toBe('Gold — #3');
    // #4881: every plan the version holds, none of them standing for it.
    expect(productSetName({ plans: [plan('Gold'), plan('Duo', 2)], id: 3 }, 'Products only')).toBe('Gold, Duo — #3');
    expect(productSetName({ plans: [], id: 1 }, 'Products only')).toBe('Products only — #1');
  });

  it('maps statuses to keys, an expired draft included', () => {
    expect(productSetStatusKey('in_cart', false)).toBe('product_set_status_in_cart');
    expect(productSetStatusKey('in_cart', true)).toBe('product_set_status_expired');
    expect(productSetStatusKey('active', false)).toBe('product_set_status_active');
    expect(productSetStatusKey('superseded', false)).toBe('product_set_status_superseded');
    expect(productSetStatusKey('weird', false)).toBeNull();
  });

  it('splits one-off/session lines from periodical lines and recurring services', () => {
    const out = splitProductSetProducts({
      services: [
        { id: 9, productId: 4, name: 'Parking', quantity: 1, unitPrice: 20, billingFrequency: 'month', startsOn: '2026-01-01', endsOn: null },
      ],
    }, [{
      planBenefits: [
        { productId: 1, name: 'Locker', category: 'oneoff', quantity: 1, unitPrice: 10, billingFrequency: 'once' },
        { productId: 2, name: 'PT x5', category: 'session', quantity: 1, unitPrice: 50, billingFrequency: 'once' },
        { productId: 3, name: 'Towel', category: 'periodical', quantity: 1, unitPrice: 5, billingFrequency: 'month' },
      ],
    }]);
    expect(out.oneOff.map((l) => l.name)).toEqual(['Locker', 'PT x5']);
    expect(out.recurring.map((l) => l.name)).toEqual(['Towel', 'Parking']);
    expect(splitProductSetProducts(null, null)).toEqual({ oneOff: [], recurring: [] });
  });

  it('lists the Products of every plan of the version, two plans including the same one each on its own line (#4881)', () => {
    const towel = { productId: 3, name: 'Towel', category: 'periodical', quantity: 1, unitPrice: 5, billingFrequency: 'month' };
    const out = splitProductSetProducts({ services: [] }, [
      { planInstanceKey: '7', planBenefits: [towel] }, { planInstanceKey: '8', planBenefits: [towel] },
    ]);
    expect(out.recurring.map((l) => l.name)).toEqual(['Towel', 'Towel']);
    expect(new Set(out.recurring.map((l) => l.key)).size).toBe(2);
  });

  it('counts every product the version carries, one-off and recurring (#1490)', () => {
    const line = (key: string) => ({ key, name: key, quantity: 1, unitPrice: 1, billingFrequency: null });
    expect(productSetProductCount({ oneOff: [line('a')], recurring: [line('b'), line('c')] })).toBe(3);
    expect(productSetProductCount({ oneOff: [], recurring: [] })).toBe(0);
  });
});
