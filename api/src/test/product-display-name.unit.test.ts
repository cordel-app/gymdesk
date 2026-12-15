// #4397 stage 2 — the fallback a Product's Name and Description are shown by when the base
// (English) column is empty: English, else the first language with text alphabetically.
import { describe, expect, it } from 'vitest';
import {
  productDescriptionSql, productDisplayName, productFallbackName, productItemNameSql, productNameSql,
} from '../domain/productDisplayName';

describe('productFallbackName', () => {
  it('is English when English has a name', () => {
    expect(productFallbackName('Locker', { es: 'Taquilla', ca: 'Taquilla CA' })).toBe('Locker');
  });
  it('is the first language alphabetically when English is empty', () => {
    expect(productFallbackName('', { es: 'Taquilla', ca: 'Armariet' })).toBe('Armariet');
    expect(productFallbackName(' ', { es: 'Taquilla', ca: '' })).toBe('Taquilla');
  });
  it('is null when no language has a name', () => {
    expect(productFallbackName('', { es: null })).toBeNull();
  });
});

describe('productDisplayName', () => {
  it("is the viewer's language, else the fallback", () => {
    expect(productDisplayName('', { es: 'Taquilla', ca: 'Armariet' }, 'es')).toBe('Taquilla');
    expect(productDisplayName('', { es: 'Taquilla', ca: 'Armariet' }, 'en')).toBe('Armariet');
  });
});

describe('the SQL spelling', () => {
  it('reads product_translations by locale and NULL for a missing row', () => {
    expect(productNameSql('gc')).toContain('product_translations');
    expect(productNameSql('gc')).toContain('ORDER BY pdn_t.locale');
    expect(productNameSql('gc')).toContain('gc.id IS NULL');
    expect(productDescriptionSql('p')).toContain('pdn_t.description');
  });
  it("falls through an empty name to the Charge Type's, then Product #id", () => {
    const sql = productItemNameSql('gc', 'ct');
    expect(sql).toContain(`NULLIF(${productNameSql('gc')}, '')`);
    expect(sql).toContain('ct.name');
    expect(sql).toContain("CONCAT('Product #', gc.id)");
  });
});
