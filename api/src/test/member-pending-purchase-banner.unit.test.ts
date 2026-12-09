import { describe, expect, it } from 'vitest';
import {
  pendingPurchaseItems,
  pendingStandalonePurchases,
} from '../../../apps/member/src/lib/memberCart';

// #4120 — a standalone purchase awaiting payment is surfaced in the Members App cart (Home and the top
// of My Products) from the Purchases tab's own read: only what the API lets the member settle.

const purchase = (over: Partial<{
  id: number; status: string; can_pay: boolean; plans: unknown[]; billing_events: { id: number }[];
  products: { name: string | null; quantity: number }[];
}> = {}) => ({
  id: 1,
  status: 'pending_payment',
  can_pay: true,
  plans: [] as unknown[],
  billing_events: [{ id: 10 }],
  products: [{ name: 'Towel', quantity: 1 }],
  ...over,
});

describe('pendingStandalonePurchases', () => {
  it('keeps a settleable standalone purchase awaiting payment', () => {
    expect(pendingStandalonePurchases([purchase()]).map((p) => p.id)).toEqual([1]);
  });

  it('leaves out completed, cancelled and in-cart purchases', () => {
    const items = ['completed', 'cancelled', 'in_cart'].map((status, i) => purchase({ id: i + 2, status }));
    expect(pendingStandalonePurchases(items)).toEqual([]);
  });

  it('leaves out what the API does not let the member settle (a Product Set, another owner)', () => {
    expect(pendingStandalonePurchases([purchase({ can_pay: false })])).toEqual([]);
  });

  it('leaves out a purchase carrying a plan', () => {
    expect(pendingStandalonePurchases([purchase({ plans: [{}] })])).toEqual([]);
  });

  it('never shows a payment twice: an event payment card already draws its Billing Event', () => {
    expect(pendingStandalonePurchases([purchase()], [{ billing_event_id: 10 }])).toEqual([]);
    expect(pendingStandalonePurchases([purchase()], [{ billing_event_id: 11 }])).toHaveLength(1);
  });
});

describe('pendingPurchaseItems', () => {
  it('lists each Product, with its quantity when more than one', () => {
    const items = pendingPurchaseItems(purchase({
      products: [{ name: 'Towel', quantity: 1 }, { name: '10 sessions', quantity: 2 }, { name: null, quantity: 1 }],
    }));
    expect(items.map((i) => i.name)).toEqual(['Towel', '10 sessions × 2', '—']);
    expect(new Set(items.map((i) => i.key)).size).toBe(3);
  });
});
