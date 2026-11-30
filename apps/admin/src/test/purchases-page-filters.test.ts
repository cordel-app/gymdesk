// #3613 — Payments & Billing → Purchases sends the Billing Events filters to the purchases read.
import { describe, expect, it } from 'vitest';
import { EMPTY_BILLING_EVENT_FILTERS } from '@/app/[locale]/payments/billing-events/billingEventFilters';
import { appendPurchaseApiFilters, purchaseStatuses } from '@/app/[locale]/payments/purchases/purchaseFilters';

describe('appendPurchaseApiFilters (#3613)', () => {
  it('sends the ID as a purchase id and every other filter under the Billing Events names', () => {
    const p = new URLSearchParams();
    appendPurchaseApiFilters(p, {
      ...EMPTY_BILLING_EVENT_FILTERS, id: '#42', memberId: 7, memberName: 'Ana', product: ' Towel ',
      processedBy: 'Staff', paymentMethod: 'cash', from: '2026-11-01', to: '2026-11-30',
      amountMin: '10,5', amountMax: 'x', status: ['completed', 'paid', 'in_cart'],
    });
    expect(Object.fromEntries(p)).toEqual({
      purchase_id: '42', member_id: '7', product: 'Towel', processed_by: 'Staff', payment_method: 'cash',
      from: '2026-11-01', to: '2026-11-30', amount_min: '10.5', status: 'completed,in_cart',
    });
  });

  it('sends nothing for empty filters or an ID no purchase can have', () => {
    const p = new URLSearchParams();
    appendPurchaseApiFilters(p, { ...EMPTY_BILLING_EVENT_FILTERS, id: 'abc' });
    expect(p.toString()).toBe('');
    expect(purchaseStatuses(['failed', 'pending'])).toEqual([]);
  });
});
