// #3681 — how a Mandatory Products register row reads and where its links go.
import { describe, expect, it } from 'vitest';
import {
  mandatoryExpiryIsOpenEnded, mandatoryPaymentPath, mandatoryPurchasePath, mandatoryRowKey, mandatoryStatusKey, mandatoryStatusTone,
} from '@/app/[locale]/members/mandatoryProductsView';

describe('mandatoryProductsView', () => {
  it('reads each status in its own key, Missing in the failed tone', () => {
    expect(mandatoryStatusTone('active')).toBe('active');
    expect(mandatoryStatusTone('expired')).toBe('expired');
    expect(mandatoryStatusTone('missing')).toBe('failed');
    expect(mandatoryStatusKey('missing')).toBe('mandatory_status_missing');
    // #4875: a coverage that starts later wears the waiting tone, never Expired's.
    expect(mandatoryStatusTone('pending')).toBe('pending');
    expect(mandatoryStatusKey('pending')).toBe('mandatory_status_pending');
    // #3695: Cancels at End Date wears the plan lifecycle's own badge tone.
    expect(mandatoryStatusTone('cancels_on_end_date')).toBe('cancels_on_end_date');
    expect(mandatoryStatusKey('cancels_on_end_date')).toBe('mandatory_status_cancels_on_end_date');
  });

  it('reads a missing expiry as open-ended only while Active (#3695)', () => {
    expect(mandatoryExpiryIsOpenEnded({ status: 'active', expiry: null })).toBe(true);
    expect(mandatoryExpiryIsOpenEnded({ status: 'cancels_on_end_date', expiry: null })).toBe(false);
    expect(mandatoryExpiryIsOpenEnded({ status: 'expired', expiry: null })).toBe(false);
    expect(mandatoryExpiryIsOpenEnded({ status: 'pending', expiry: null })).toBe(false);
    expect(mandatoryExpiryIsOpenEnded({ status: 'active', expiry: '2026-12-06' })).toBe(false);
  });

  it('links to the row\'s own purchase and payment, and to nothing it does not have', () => {
    expect(mandatoryPurchasePath('es', { purchase_id: 12 })).toBe('/es/payments/purchases?id=12');
    expect(mandatoryPurchasePath('es', { purchase_id: null })).toBeNull();
    expect(mandatoryPaymentPath('en', { billing_event_id: 7 })).toBe('/en/payments/billing-events?id=7');
    expect(mandatoryPaymentPath('en', { billing_event_id: null })).toBeNull();
    expect(mandatoryRowKey({ product: { id: 3 } as any, member: { id: 4 } as any })).toBe('3:4');
  });
});
