// #3641 — the Pricing editor accepts a €0.00 plan price and refuses a negative,
// malformed or empty one; an unpriced plan opens on an explicit 0.00 value.
import { describe, expect, it } from 'vitest';
import { initialPlanPriceInput, parsePlanPriceInput } from '@/app/[locale]/plans/planProfile';

describe('parsePlanPriceInput (#3641)', () => {
  it('accepts zero in every spelling', () => {
    for (const raw of ['0', '0.00', '0,00', ' 0.0 ']) {
      expect(parsePlanPriceInput(raw)).toEqual({ ok: true, price: 0 });
    }
  });

  it('accepts a positive price', () => {
    expect(parsePlanPriceInput('49.90')).toEqual({ ok: true, price: 49.9 });
  });

  it('refuses a negative or malformed price', () => {
    for (const raw of ['-1', '-0.01', 'abc', '1.2.3', '1e3']) {
      expect(parsePlanPriceInput(raw)).toEqual({ ok: false, errorKey: 'error_price' });
    }
  });

  it('refuses an empty field with its own message', () => {
    expect(parsePlanPriceInput('')).toEqual({ ok: false, errorKey: 'error_price_required' });
    expect(parsePlanPriceInput('   ')).toEqual({ ok: false, errorKey: 'error_price_required' });
  });
});

describe('initialPlanPriceInput (#3641)', () => {
  it('opens an unpriced plan on an explicit 0.00, never an empty field', () => {
    expect(initialPlanPriceInput(null)).toBe('0.00');
  });

  it('opens a priced plan on its current price, zero included', () => {
    expect(initialPlanPriceInput('0.00')).toBe('0.00');
    expect(initialPlanPriceInput('60')).toBe('60.00');
  });
});
