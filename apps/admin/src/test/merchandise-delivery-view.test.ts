import { describe, expect, it } from 'vitest';
import {
  cancelConfirmKind, deliveredOverTotal, deliveryBadgeStatus, deliveryErrorKey, deliveryMenu, deliveryRequestBody,
  deliveryStatusLabelKey, focusPurchaseIdFromSearch, merchandisePurchaseHref,
} from '../lib/merchandiseDelivery';

describe('#4206 stage 2 — merchandise delivery view rules', () => {
  it('words each Delivery Status and nothing else', () => {
    expect(deliveryStatusLabelKey('partially_delivered')).toBe('delivery_status_partially_delivered');
    expect(deliveryStatusLabelKey(null)).toBeNull();
    expect(deliveryStatusLabelKey('active')).toBeNull();
    expect(deliveryBadgeStatus('canceled')).toBe('cancelled');
    expect(deliveryBadgeStatus('closed')).toBe('closed');
  });

  it('offers Deliver while open, disables it once Completed, and nothing after Closed or Canceled', () => {
    expect(deliveryMenu('pending')).toEqual({ deliver: 'enabled', close: true });
    expect(deliveryMenu('partially_delivered')).toEqual({ deliver: 'enabled', close: true });
    expect(deliveryMenu('completed')).toEqual({ deliver: 'disabled', close: false });
    expect(deliveryMenu('closed')).toEqual({ deliver: null, close: false });
    expect(deliveryMenu('canceled')).toEqual({ deliver: null, close: false });
    expect(deliveryMenu(undefined)).toEqual({ deliver: null, close: false });
  });

  it('builds the Deliver body with the delivered count shown, and refuses a bad partial quantity', () => {
    const q = { delivered_quantity: 2, remaining_quantity: 3 };
    expect(deliveryRequestBody('complete', '', q)).toEqual({ ok: true, body: { mode: 'complete', expected_delivered_quantity: 2 } });
    expect(deliveryRequestBody('partial', ' 3 ', q)).toEqual({ ok: true, body: { mode: 'partial', quantity: 3, expected_delivered_quantity: 2 } });
    expect(deliveryRequestBody('partial', '4', q)).toEqual({ ok: false, errorKey: 'delivery_error_exceeds' });
    for (const bad of ['', '0', '-1', '1.5', 'x']) {
      expect(deliveryRequestBody('partial', bad, q)).toEqual({ ok: false, errorKey: 'delivery_error_quantity' });
    }
  });

  it('maps the API refusals to their messages', () => {
    expect(deliveryErrorKey('delivery_changed')).toBe('delivery_error_changed');
    expect(deliveryErrorKey('something_else')).toBe('delivery_error_generic');
  });

  it('asks the Close Delivery confirmation only for a paid one-time purchase still awaiting delivery', () => {
    expect(cancelConfirmKind({ status: 'active', delivery_status: 'pending' })).toBe('close_delivery');
    expect(cancelConfirmKind({ status: 'active', delivery_status: 'partially_delivered' })).toBe('close_delivery');
    expect(cancelConfirmKind({ status: 'active', delivery_status: 'completed' })).toBe('standard');
    expect(cancelConfirmKind({ status: 'active', delivery_status: null })).toBe('standard');
    expect(cancelConfirmKind({ status: 'pending_payment', delivery_status: 'pending' })).toBe('standard');
    expect(cancelConfirmKind({ status: 'active', source: 'recurring', delivery_status: 'pending' })).toBe('standard');
  });

  it('links Home’s View to the purchase on the member’s Products tab and reads it back for that member only', () => {
    const href = merchandisePurchaseHref(7, 42, 'en');
    expect(href).toBe('/en/members?member=7&tab=products_services&purchase=42');
    const search = href.slice(href.indexOf('?'));
    expect(focusPurchaseIdFromSearch(search, 7)).toBe(42);
    expect(focusPurchaseIdFromSearch(search, '7')).toBe(42);
    expect(focusPurchaseIdFromSearch(search, 8)).toBeNull();
    expect(focusPurchaseIdFromSearch('?member=7&purchase=abc', 7)).toBeNull();
    expect(deliveredOverTotal({ delivered_quantity: 3, purchased_quantity: 10 })).toBe('3 / 10');
  });
});
