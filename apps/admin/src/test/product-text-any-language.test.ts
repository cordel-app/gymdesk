import { describe, expect, it } from 'vitest';
import { newProductFormValues, productFormErrorKey, toProductPayload } from '../app/[locale]/financials/products/productProfile';

// #4397 stage 3 — a Product's English Name may be empty: the forms require a Name in any
// language (the API's rule), and an emptied English Name is sent as '' so the API stores it.

describe('Product Name in any language (#4397 stage 3)', () => {
  const base = { ...newProductFormValues(), type: 'merchandise' as const };

  it('accepts a Name given only in Spanish', () => {
    const form = { ...base, name: '', tr: { ...base.tr, es: { name: 'Camiseta', description: '' } } };
    expect(productFormErrorKey(form, { isSystem: false })).toBeNull();
  });

  it('refuses a Product named in no language', () => {
    expect(productFormErrorKey({ ...base, name: '  ' }, { isSystem: false })).toBe('error_name_required');
  });

  it("sends an emptied English Name as ''", () => {
    expect(toProductPayload({ ...base, name: ' ' }, 'sessions').name).toBe('');
  });
});
