import { describe, expect, it } from 'vitest';
import {
  computeValidUntil, decideProductValidityDays, endDateOnCancel, productValidityDaysAllowed, purchaseValidityState,
} from '../domain/productValidity';

describe('computeValidUntil (#1693)', () => {
  it('monthly: Oct 1 → Oct 31, mid-month rolls to the day before', () => {
    expect(computeValidUntil({ purchasedOn: '2026-10-01', validityDays: null, billingFrequency: 'month' })).toBe('2026-10-31');
    expect(computeValidUntil({ purchasedOn: '2026-10-15', validityDays: null, billingFrequency: 'month' })).toBe('2026-11-14');
  });
  it('month boundaries and leap years', () => {
    expect(computeValidUntil({ purchasedOn: '2028-02-01', validityDays: null, billingFrequency: 'month' })).toBe('2028-02-29');
    expect(computeValidUntil({ purchasedOn: '2027-02-01', validityDays: null, billingFrequency: 'month' })).toBe('2027-02-28');
    expect(computeValidUntil({ purchasedOn: '2026-01-31', validityDays: null, billingFrequency: 'month' })).toBe('2026-02-27');
    expect(computeValidUntil({ purchasedOn: '2028-02-29', validityDays: null, billingFrequency: 'year' })).toBe('2029-02-27');
  });
  it('explicit validity_days wins for a Once Product and counts the purchase day', () => {
    expect(computeValidUntil({ purchasedOn: '2026-10-01', validityDays: 30, billingFrequency: 'once' })).toBe('2026-10-30');
  });
  it('#4092: a recurring Product ignores a stored validity_days and follows its period', () => {
    expect(computeValidUntil({ purchasedOn: '2026-10-01', validityDays: 30, billingFrequency: 'month' })).toBe('2026-10-31');
    expect(computeValidUntil({ purchasedOn: '2026-10-01', validityDays: 5, billingFrequency: 'four_weeks' })).toBe('2026-10-28');
    expect(computeValidUntil({ purchasedOn: '2026-10-01', validityDays: 5, billingFrequency: 'year' })).toBe('2027-09-30');
  });
  it('no defined validity → null', () => {
    expect(computeValidUntil({ purchasedOn: '2026-10-01', validityDays: null, billingFrequency: 'once' })).toBeNull();
    expect(computeValidUntil({ purchasedOn: '2026-10-01', validityDays: null, billingFrequency: null })).toBeNull();
  });
});

describe('cancellation vs expiry (#1693)', () => {
  it('cancelling keeps the paid end date; without one it ends today', () => {
    expect(endDateOnCancel('2026-10-31', '2026-10-04')).toBe('2026-10-31');
    expect(endDateOnCancel(null, '2026-10-04')).toBe('2026-10-04');
  });
  it('cancelled is still valid through the end date inclusive, expired after', () => {
    const row = { status: 'active', valid_until: '2026-10-31', cancelled_on: '2026-10-04' };
    expect(purchaseValidityState(row, '2026-10-04')).toBe('cancelled');
    expect(purchaseValidityState(row, '2026-10-31')).toBe('cancelled');
    expect(purchaseValidityState(row, '2026-11-01')).toBe('expired');
  });
  it('pending and failed payments are not purchases', () => {
    expect(purchaseValidityState({ status: 'pending_payment', valid_until: null, cancelled_on: null }, '2026-10-04')).toBe('pending');
    expect(purchaseValidityState({ status: 'cancelled', valid_until: null, cancelled_on: null }, '2026-10-04')).toBe('failed');
  });
  it('a saved draft (#1657 stage 2) is a draft, not a failed payment', () => {
    expect(purchaseValidityState({ status: 'in_cart', valid_until: null, cancelled_on: null }, '2026-10-04')).toBe('in_cart');
  });
});

describe('decideProductValidityDays (#4092)', () => {
  it('is configurable only for Once', () => {
    expect(productValidityDaysAllowed('once')).toBe(true);
    for (const f of ['month', 'four_weeks', 'year', 'week', 'per_session', null, undefined, '']) {
      expect(productValidityDaysAllowed(f)).toBe(false);
    }
  });
  it('Once: absent keeps, null or empty clears, an integer sets', () => {
    expect(decideProductValidityDays({ billingFrequency: 'once', requested: undefined })).toEqual({ ok: true, value: undefined });
    expect(decideProductValidityDays({ billingFrequency: 'once', requested: null })).toEqual({ ok: true, value: null });
    expect(decideProductValidityDays({ billingFrequency: 'once', requested: '' })).toEqual({ ok: true, value: null });
    expect(decideProductValidityDays({ billingFrequency: 'once', requested: 30 })).toEqual({ ok: true, value: 30 });
    expect(decideProductValidityDays({ billingFrequency: 'once', requested: '7' })).toEqual({ ok: true, value: 7 });
  });
  it('any other frequency clears it, whatever was sent', () => {
    expect(decideProductValidityDays({ billingFrequency: 'month', requested: 30 })).toEqual({ ok: true, value: null });
    expect(decideProductValidityDays({ billingFrequency: 'year', requested: undefined })).toEqual({ ok: true, value: null });
    expect(decideProductValidityDays({ billingFrequency: null, requested: 5 })).toEqual({ ok: true, value: null });
  });
  it('refuses a value that is not a non-negative integer', () => {
    for (const bad of [-1, 1.5, 'abc', true]) {
      expect(decideProductValidityDays({ billingFrequency: 'once', requested: bad }).ok).toBe(false);
      expect(decideProductValidityDays({ billingFrequency: 'month', requested: bad }).ok).toBe(false);
    }
  });
});
