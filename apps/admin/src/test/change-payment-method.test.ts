import { describe, expect, it } from 'vitest';
import {
  acceptableMethodChange, changeMethodErrorKey, changeMethodRequest, type EventPaymentMethodOption,
} from '../app/[locale]/payments/billing-events/paymentActions';

// #4896 — when the Change payment method modal may send its one request.
const option = (code: string, available = true): EventPaymentMethodOption => ({
  code, name: code, catalogue_code: code, image_url: null, image_thumbnail_url: null, available, reason: null,
});
const options = [option('automated', false), option('cash'), option('card')];

describe('Change payment method', () => {
  it('accepts another usable method only', () => {
    expect(acceptableMethodChange(options, 'cash', 'card', false)?.code).toBe('card');
    expect(acceptableMethodChange(options, 'cash', '', false)).toBeNull();
    expect(acceptableMethodChange(options, 'cash', 'cash', false)).toBeNull();
    expect(acceptableMethodChange(options, 'cash', 'automated', false)).toBeNull();
  });

  it('accepts nothing while loading or while a request is running', () => {
    expect(acceptableMethodChange([], null, 'card', false)).toBeNull();
    expect(acceptableMethodChange(options, 'cash', 'card', true)).toBeNull();
  });

  it('sends the method and nothing else, and words the two refusals', () => {
    expect(changeMethodRequest(7, 'card')).toEqual({ path: '/payments/billing-events/7/payment-method', body: { payment_method: 'card' } });
    expect(changeMethodErrorKey('billing_event_not_scheduled')).toBe('change_method_not_scheduled');
    expect(changeMethodErrorKey('payment_method_unavailable')).toBe('change_method_unavailable');
    expect(changeMethodErrorKey('other')).toBeNull();
  });
});
