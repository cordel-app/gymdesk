import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { isPlanGeneralFormValid, toPlanGeneralFormValues } from '@/app/[locale]/plans/planProfile';
import { hasTextInAnyLanguage, profileEditLocale, profileFallbackText, setTextValue, textValues, toMultilingualTexts, toTranslationsPayload } from '@/lib/multilingualText';

// #4362 (stage 1): editing a Membership Plan writes the staff member's own
// language, even when that language has no text yet, and leaves the others alone.
const plan = (over: Record<string, unknown> = {}) => toPlanGeneralFormValues({
  name: 'EFORGE 1 free class', description: 'One trial class', translations: { ca: { name: 'EFORGE 1 classe', description: null } },
  lifecycle_status: 'active', enrollment_status: 'public', recommended: 0, ...over,
} as any);

describe('Membership Plan edit form (#4362)', () => {
  it('a Spanish profile writes Spanish, never English, when Spanish was empty', () => {
    const form = plan();
    const locale = profileEditLocale('es');
    expect(locale).toBe('es');
    const next = setTextValue(setTextValue(form, 'name', locale, 'EFORGE 1 clase gratis'), 'description', locale, 'Una clase');
    expect(next.tr.es).toEqual({ name: 'EFORGE 1 clase gratis', description: 'Una clase' });
    expect(next.name).toBe('EFORGE 1 free class');
    expect(next.description).toBe('One trial class');
    expect(next.tr.ca.name).toBe('EFORGE 1 classe');
    expect(toTranslationsPayload(next.tr).ca).toEqual({ name: 'EFORGE 1 classe', description: null });
  });

  it('an empty profile-language value shows the fallback a reader sees', () => {
    expect(profileFallbackText(textValues(plan(), 'name'), 'es')).toBe('EFORGE 1 free class');
    expect(profileFallbackText(textValues(plan(), 'name'), 'en')).toBeUndefined();
  });

  it('the page opens the edit form on profileEditLocale(), not the fallback language', () => {
    const src = readFileSync(join(__dirname, '..', 'app/[locale]/plans/page.tsx'), 'utf-8');
    expect(src).toContain('profileEditLocale(locale)');
    expect(src).not.toContain('setEditTextLocale(textLocalesFor(');
  });
});

// #4362 stage 3: a new plan is written in the staff member's language, with
// English left empty, and a plan needs a Name in one language, not in English.
describe('Membership Plan create form (#4362 stage 3)', () => {
  it('a Spanish profile writes the typed Name to Spanish and leaves English empty', () => {
    const fresh = toMultilingualTexts('', '', null);
    const next = setTextValue(fresh, 'name', profileEditLocale('es'), 'EFORGE 1 clase gratis');
    expect(next.name).toBe('');
    expect(toTranslationsPayload(next.tr).es).toEqual({ name: 'EFORGE 1 clase gratis', description: null });
    expect(hasTextInAnyLanguage(next, 'name')).toBe(true);
    expect(hasTextInAnyLanguage(fresh, 'name')).toBe(false);
  });

  it('accepts a plan named only in Spanish and refuses one named in no language', () => {
    expect(isPlanGeneralFormValid(plan({ name: '', translations: { es: { name: 'Oro', description: null } } }))).toBe(true);
    expect(isPlanGeneralFormValid(plan({ name: ' ', translations: {} }))).toBe(false);
  });

  it('the page opens the create form on profileEditLocale() and requires a Name in any language', () => {
    const src = readFileSync(join(__dirname, '..', 'app/[locale]/plans/page.tsx'), 'utf-8');
    expect(src).toContain('const createLocale = profileEditLocale(locale);');
    expect(src).toContain("hasTextInAnyLanguage(inlineNew, 'name')");
    expect(src).not.toContain('textLocalesFor(');
  });
});
