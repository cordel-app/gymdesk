// #3681 — how a Mandatory Products register row reads and where its links go.
import { describe, expect, it } from 'vitest';
import {
  mandatoryPaymentPath, mandatoryPurchasePath, mandatoryRowKey, mandatoryStatusKey, mandatoryStatusTone,
} from '@/app/[locale]/members/mandatoryProductsView';

describe('mandatoryProductsView', () => {
  it('reads each status in its own key, Missing in the failed tone', () => {
    expect(mandatoryStatusTone('active')).toBe('active');
    expect(mandatoryStatusTone('expired')).toBe('expired');
    expect(mandatoryStatusTone('missing')).toBe('failed');
    expect(mandatoryStatusKey('missing')).toBe('mandatory_status_missing');
  });

  it('links to the row\'s own purchase and payment, and to nothing it does not have', () => {
    expect(mandatoryPurchasePath('es', { purchase_id: 12 })).toBe('/es/payments/purchases?id=12');
    expect(mandatoryPurchasePath('es', { purchase_id: null })).toBeNull();
    expect(mandatoryPaymentPath('en', { billing_event_id: 7 })).toBe('/en/payments/billing-events?id=7');
    expect(mandatoryPaymentPath('en', { billing_event_id: null })).toBeNull();
    expect(mandatoryRowKey({ product: { id: 3 } as any, member: { id: 4 } as any })).toBe('3:4');
  });
});
