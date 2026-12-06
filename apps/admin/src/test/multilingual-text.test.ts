// #3983 — which language a multilingual Name / Description shows first, and how
// typing into that one control and the translations modal reach the payload.
import { describe, expect, it } from 'vitest';
import {
  applyTextValues, localizedText, pickTextLocale, setTextValue, textValues, toMultilingualTexts, toTranslationsPayload,
} from '../lib/multilingualText';
import { toPlanGeneralFormValues, toPlanGeneralUpdatePayload } from '../app/[locale]/plans/planProfile';

describe('pickTextLocale', () => {
  it("shows the staff member's language when it has text", () => {
    expect(pickTextLocale({ en: 'Unlimited', es: 'Ilimitado', ca: '' }, 'es')).toBe('es');
  });
  it('falls back to English, then to the first language with text', () => {
    expect(pickTextLocale({ en: 'Unlimited', es: '', ca: 'Il·limitat' }, 'es')).toBe('en');
    expect(pickTextLocale({ en: '', es: '', ca: 'Només matins' }, 'es')).toBe('ca');
    expect(pickTextLocale({ en: ' ', es: 'Sólo mañanas', ca: 'Només matins' }, 'fr')).toBe('es');
  });
  it('starts an empty form on the base language, the one the API requires', () => {
    expect(pickTextLocale({ en: '', es: '', ca: '' }, 'ca')).toBe('en');
    expect(localizedText({ en: '', es: '', ca: '' }, 'ca')).toBe('');
  });
});

describe('editing one language', () => {
  const texts = toMultilingualTexts('Unlimited', null, { es: { name: 'Ilimitado', description: null } });

  it('typing into the main control writes the language it shows', () => {
    const next = setTextValue(texts, 'name', 'es', 'Ilimitada');
    expect(next.name).toBe('Unlimited');
    expect(next.tr.es.name).toBe('Ilimitada');
  });

  it('the modal applies every language of one field and leaves the other field', () => {
    const next = applyTextValues(texts, 'description', { en: 'Any day', es: 'Cualquier día', ca: 'Qualsevol dia' });
    expect(textValues(next, 'description')).toEqual({ en: 'Any day', es: 'Cualquier día', ca: 'Qualsevol dia' });
    expect(textValues(next, 'name')).toEqual({ en: 'Unlimited', es: 'Ilimitado', ca: '' });
    expect(toTranslationsPayload(next.tr)).toEqual({
      es: { name: 'Ilimitado', description: 'Cualquier día' },
      ca: { name: '', description: 'Qualsevol dia' },
    });
  });

  it("the Plan's PUT body carries the translations beside the base columns", () => {
    const values = toPlanGeneralFormValues({
      name: 'Unlimited', description: 'Any day', lifecycle_status: 'active', enrollment_status: 'public', member_limit: '1',
      translations: { ca: { name: 'Il·limitat', description: null } },
    });
    const body = toPlanGeneralUpdatePayload(values);
    expect(body.name).toBe('Unlimited');
    expect(body.translations).toEqual({ es: { name: '', description: null }, ca: { name: 'Il·limitat', description: null } });
  });
});
