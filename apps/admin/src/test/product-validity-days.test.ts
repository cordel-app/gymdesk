import { describe, expect, it } from 'vitest';
import {
  billingFrequencyChange,
  newProductFormValues,
  toProductPayload,
  validityDaysEnabled,
} from '../app/[locale]/financials/products/productProfile';

// #4092 — Validity (days) is a Once Product's alone; the form mirrors the API's rule.

describe('Validity (days) only for a Once Product (#4092)', () => {
  it('is enabled only for Once', () => {
    expect(validityDaysEnabled('once')).toBe(true);
    for (const f of ['', 'month', 'four_weeks', 'year', 'week', 'per_session']) expect(validityDaysEnabled(f)).toBe(false);
  });

  it('a new product has no validity (no expiry)', () => {
    expect(newProductFormValues().validity_days).toBe('');
  });

  it('leaving Once clears a typed validity; choosing Once keeps it', () => {
    expect(billingFrequencyChange('month')).toEqual({ billing_frequency: 'month', validity_days: '' });
    expect(billingFrequencyChange('once')).toEqual({ billing_frequency: 'once' });
  });

  it('sends the validity only for Once', () => {
    const once = { ...newProductFormValues(), name: 'P', billing_frequency: 'once', validity_days: '30' };
    expect(toProductPayload(once, 'sessions').validity_days).toBe(30);
    expect(toProductPayload({ ...once, validity_days: '' }, 'sessions').validity_days).toBeNull();
    expect(toProductPayload({ ...once, billing_frequency: 'month' }, 'sessions').validity_days).toBeNull();
  });
});
