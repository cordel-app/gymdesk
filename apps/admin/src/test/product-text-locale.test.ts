import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { toProductFormValues, toTranslationsPayload } from '@/app/[locale]/financials/products/productProfile';
import { profileEditLocale, profileFallbackText, setTextValue, textValues } from '@/lib/multilingualText';

// #4397 (stage 1): editing a Product writes the staff member's own language,
// even when that language has no text yet, and leaves the others alone.
const product = () => toProductFormValues({
  name: 'Locker', description: 'Monthly locker', type: 'fee', units: null,
  translations: { ca: { name: 'Taquilla', description: null } },
  amount: '10.00', billing_frequency: 'month', status: 'active', enrollment_status: 'public',
} as any);

describe('Product edit form (#4397)', () => {
  it('a Spanish profile writes Spanish, never English, when Spanish was empty', () => {
    const form = product();
    const locale = profileEditLocale('es');
    expect(locale).toBe('es');
    const next = setTextValue(setTextValue(form, 'name', locale, 'Taquilla mensual'), 'description', locale, 'Taquilla al mes') as typeof form;
    expect(next.tr.es).toEqual({ name: 'Taquilla mensual', description: 'Taquilla al mes' });
    expect(next.name).toBe('Locker');
    expect(next.description).toBe('Monthly locker');
    expect(toTranslationsPayload(next.tr).ca).toEqual({ name: 'Taquilla', description: null });
  });

  it('an empty profile-language value shows the fallback a reader sees', () => {
    expect(profileFallbackText(textValues(product(), 'name'), 'es')).toBe('Locker');
    expect(profileFallbackText(textValues(product(), 'name'), 'en')).toBeUndefined();
  });

  it('the page opens the edit form on profileEditLocale(), not the fallback language', () => {
    const src = readFileSync(join(__dirname, '..', 'app/[locale]/financials/products/page.tsx'), 'utf-8');
    expect(src).toContain('profileEditLocale(locale)');
    expect(src).not.toContain('setEditTextLocale(textLocalesFor(');
  });
});
