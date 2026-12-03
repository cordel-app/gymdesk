// #3307 stages 3 and 7 — the pure halves of the 24-hour Pending Payment expiry:
// the event's status and the status set the purchase snapshot CHECKs accept.
// Since stage 7 `expired_24h` is no purchase status, no cart line status and no
// snapshot CHECK value (migration 489); since #3864 it is a persisted Billing
// Event and Payment Transaction status.
import { describe, expect, it } from 'vitest';
import { BILLING_EVENT_STATUSES, displayBillingEventStatus } from '../domain/billingEventStatus';
import { shownBillingEventStatus } from '../domain/billingEventPersistedStatus';
import { CART_ITEM_STATUS } from '../domain/purchaseStatus';
import * as purchaseDomain from '../domain/memberProductPurchase';
import { MEMBER_PRODUCT_STATUSES } from '../domain/memberProductPurchase';
import { PENDING_EXPIRY_HOURS } from '../domain/productSet';

describe('24h expiry', () => {
  it('#3864: expired_24h is a status of its own, persisted and shown as stored', () => {
    expect(BILLING_EVENT_STATUSES).toContain('expired_24h');
    expect(shownBillingEventStatus('expired_24h', null)).toBe('expired_24h');
    // A cancellation is never shown as an expiry.
    expect(shownBillingEventStatus('cancelled', null)).toBe('cancelled');
    expect(displayBillingEventStatus('cancelled', null)).toBe('cancelled');
    expect(displayBillingEventStatus('paid', 'full')).toBe('refunded');
  });

  it('expired_24h is not a purchase or cart line status', () => {
    expect((MEMBER_PRODUCT_STATUSES as readonly string[]).includes('expired_24h')).toBe(false);
    expect('EXPIRED_PURCHASE_STATUS' in purchaseDomain).toBe(false);
    expect(CART_ITEM_STATUS.line('expired_24h')).toBeNull();
  });

  it('the snapshot CHECKs accept every purchase status and not expired_24h', () => {
    const statuses: string[] = require('../infra/migrations/489_purchase_expiry_cancels_products.js').PURCHASE_STATUSES;
    expect(statuses).not.toContain('expired_24h');
    expect([...MEMBER_PRODUCT_STATUSES].every((s) => statuses.includes(s))).toBe(true);
  });

  it('the window is 24 hours', () => {
    expect(PENDING_EXPIRY_HOURS).toBe(24);
  });
});
