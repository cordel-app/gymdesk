import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { shownProductText, toProductFormValues, type ProductFormRow } from '@/app/[locale]/financials/products/productProfile';
import { pickTextLocale, setTextValue, textValues } from '@/lib/multilingualText';

// #3988: a Product's Name and Description read and open in the staff member's
// language, else English, else the first language with text.
const row = (over: Partial<ProductFormRow> = {}): ProductFormRow => ({
  name: 'Locker', type: 'fee' as any, units: null, description: 'Monthly locker',
  translations: { es: { name: 'Taquilla', description: 'Taquilla mensual' }, ca: { name: 'Taquilla', description: null } },
  amount: null, billing_frequency: null, status: 'active', enrollment_status: 'public', notes: null,
  package_information: null, validity_days: null, tax_rate_id: null, mandatory: 0,
  ...over,
});

describe('shownProductText', () => {
  it('shows the profile language when it has text', () => {
    expect(shownProductText(row(), 'name', 'es')).toBe('Taquilla');
    expect(shownProductText(row(), 'description', 'es')).toBe('Taquilla mensual');
  });

  it('falls back to English when the profile language has no text', () => {
    expect(shownProductText(row(), 'description', 'ca')).toBe('Monthly locker');
    expect(shownProductText(row({ translations: {} }), 'name', 'es')).toBe('Locker');
  });

  it('falls back to the first language with text when neither is available', () => {
    const r = row({ name: '', description: null, translations: { ca: { name: 'Taquilla', description: 'Taquilla mensual' } } });
    expect(shownProductText(r, 'name', 'es')).toBe('Taquilla');
    expect(shownProductText(r, 'description', 'es')).toBe('Taquilla mensual');
  });
});

describe('the edit form opens on the staff language and keeps the others', () => {
  it('edits only the chosen language', () => {
    const form = toProductFormValues(row());
    const locale = pickTextLocale(textValues(form, 'name'), 'es');
    expect(locale).toBe('es');
    const next = setTextValue(form, 'name', locale, 'Taquilla grande');
    expect(next.tr.es.name).toBe('Taquilla grande');
    expect(next.name).toBe('Locker');
    expect(next.tr.ca.name).toBe('Taquilla');
    expect(next.description).toBe('Monthly locker');
  });
});

// #4032: Base Products read and edit their Name and Description by the same
// rule, not by a copy of it — the page shows `shownProductText()` and its form's
// main controls edit the `pickTextLocale()` language.
describe('Base Products use the Products language rule (#4032)', () => {
  const src = readFileSync(join(__dirname, '..', 'app/[locale]/cordel/base-products/page.tsx'), 'utf-8');

  it('shows Name and Description through shownProductText()', () => {
    expect(src).toContain("shownProductText(p, 'name', locale)");
    expect(src).toContain("shownProductText(p, 'description', locale)");
    expect(src).not.toMatch(/globeValue\(p, 'name', p\.name\)/);
    expect(src).not.toMatch(/details\.description \?\?/);
  });

  it('opens the form on the pickTextLocale() language and edits only it', () => {
    expect(src).toContain('pickTextLocale(textValues(next,');
    expect(src).toContain("setTextValue(cur, 'name', textLocale.name");
    expect(src).toContain("setTextValue(cur, 'description', textLocale.description");
  });
});
