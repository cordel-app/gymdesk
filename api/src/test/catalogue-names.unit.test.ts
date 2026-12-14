import { describe, expect, it } from 'vitest';
import {
  catalogueNameMap, localizeCatalogueNamesInPayload, type CatalogueNameEntry,
} from '../domain/catalogueNames';

// #4386 — Plan and Product names on read-only surfaces, in the viewer's language.
const entries: CatalogueNameEntry[] = [
  { kind: 'product', base: 'Locker', translations: { es: 'Taquilla', ca: 'Armari' } },
  { kind: 'product', base: 'Towel', translations: { ca: 'Tovallola' } },
  { kind: 'product', base: 'Water', translations: { es: '  ' } },
  { kind: 'plan', base: 'Unlimited', translations: { es: 'Ilimitado' } },
];
const opts = (locale: string, kinds: ('product' | 'plan')[] = ['product', 'plan']) =>
  ({ locale, baseLocale: 'en', localeOrder: ['en', 'es', 'ca'], kinds });

describe('catalogueNameMap', () => {
  it('maps each base name to the viewer-language name, falling back to English', () => {
    const map = catalogueNameMap(entries, opts('es'));
    expect(map.get('Locker')).toBe('Taquilla');
    expect(map.get('Unlimited')).toBe('Ilimitado');
    expect(map.has('Towel')).toBe(false); // no Spanish → English base, unchanged
    expect(map.has('Water')).toBe(false); // a blank translation counts as missing
  });

  it('uses another supported language', () => {
    expect(catalogueNameMap(entries, opts('ca')).get('Towel')).toBe('Tovallola');
  });

  it('falls back to the first other language when the base name is blank', () => {
    const map = catalogueNameMap([{ kind: 'product', base: ' ', translations: { ca: 'Armari' } }], opts('es'));
    expect(map.size).toBe(0); // a blank base name is never a key
  });

  it('only localizes the kinds asked', () => {
    const map = catalogueNameMap(entries, opts('es', ['product']));
    expect(map.has('Unlimited')).toBe(false);
  });
});

describe('localizeCatalogueNamesInPayload', () => {
  const map = catalogueNameMap(entries, opts('es'));

  it('rewrites every name field holding a base name, consistently, and leaves the rest', () => {
    const body = {
      plans: [{ plan_name: 'Unlimited', benefits: [{ name: 'Locker' }] }],
      lines: [{ product_id: 1, product_name: 'Locker', quantity: 2 }],
      initial_payment: { lines: [{ item_name: 'Locker', amount: 10 }, { item_name: 'Unlimited' }] },
      note: 'Locker',
      translations: { es: { name: 'Locker' } },
    };
    const out = localizeCatalogueNamesInPayload(body, map);
    expect(out.plans[0].plan_name).toBe('Ilimitado');
    expect(out.plans[0].benefits[0].name).toBe('Taquilla');
    expect(out.lines[0]).toEqual({ product_id: 1, product_name: 'Taquilla', quantity: 2 });
    expect(out.initial_payment.lines.map((l) => l.item_name)).toEqual(['Taquilla', 'Ilimitado']);
    expect(out.note).toBe('Locker');
    expect(out.translations).toBe(body.translations);
    expect(body.lines[0].product_name).toBe('Locker'); // the input is not mutated
  });

  it('touches only the fields asked', () => {
    const out = localizeCatalogueNamesInPayload({ name: 'Unlimited', product_name: 'Locker' }, map, ['product_name']);
    expect(out).toEqual({ name: 'Unlimited', product_name: 'Taquilla' });
  });
});
