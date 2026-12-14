// #4393 — the Professional Service texts are shown and edited in the profile language.
import { describe, expect, it } from 'vitest';
import { editLocaleFor, formFor, localizedText, toPayload, type PsRow } from '../components/professionalServices/psModel';

const row: PsRow = {
  id: 7, name: 'Massage', description: null, max_capacity: null,
  display_name: 'Massage', display_description: null,
  created_at: null, created_by: null, modified_at: null, modified_by: null,
  translations: { es: { name: 'Masaje', description: 'Tejido profundo' } },
};

describe('profile-language texts (#4393)', () => {
  it('edits the profile language when the service supports it, else English', () => {
    expect(editLocaleFor('es')).toBe('es');
    expect(editLocaleFor('ca')).toBe('ca');
    expect(editLocaleFor('en')).toBe('en');
    expect(editLocaleFor('fr')).toBe('en');
    expect(editLocaleFor(undefined)).toBe('en');
  });

  it('resolves each field on its own: profile language, English, then the first other language', () => {
    const texts = formFor(row).texts;
    expect(localizedText(texts, 'name', 'es')).toBe('Masaje');
    expect(localizedText(texts, 'name', 'ca')).toBe('Massage');
    expect(localizedText(texts, 'description', 'ca')).toBe('Tejido profundo');
    expect(localizedText(texts, 'description', 'en')).toBe('Tejido profundo');
  });

  it('a Spanish edit changes the Spanish translation and leaves the English base unchanged', () => {
    const f = formFor(row);
    f.texts.es = { name: 'Masaje relajante', description: 'Suave' };
    const p = toPayload(f);
    expect(p.name).toBe('Massage');
    expect(p.description).toBeNull();
    expect(p.translations.es).toEqual({ name: 'Masaje relajante', description: 'Suave' });
  });
});
