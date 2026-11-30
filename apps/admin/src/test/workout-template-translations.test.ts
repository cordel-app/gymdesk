import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import {
  applyFieldValues, descriptionInLocale, fieldValues, setDescriptionInLocale, textsFromRow, textsPayload,
} from '../app/[locale]/workout-templates/workoutTemplateTranslations';

// #3604 stage 3 — Workout Template names and descriptions are edited in every
// language through the Base Exercises globe, by both Workout Template lists.

const LOCALES = { base: 'en', translatable: ['es', 'ca'] };
const row = {
  name: 'Full Body',
  description: 'Every muscle',
  translations: { es: 'Cuerpo completo' },
  description_translations: { es: { description: 'Todos los músculos' } },
};

describe('fieldValues / applyFieldValues', () => {
  it('puts the base column under the base locale and the maps under theirs', () => {
    const texts = textsFromRow(row);
    expect(fieldValues('name', 'en', texts)).toEqual({ en: 'Full Body', es: 'Cuerpo completo' });
    expect(fieldValues('description', 'en', texts)).toEqual({ en: 'Every muscle', es: 'Todos los músculos' });
  });

  it("the globe's Save keeps the base value and writes every language", () => {
    const next = applyFieldValues('name', LOCALES, textsFromRow(row), { en: 'Full Body', es: 'Cuerpo entero', ca: 'Cos sencer' });
    expect(next.name).toBe('Full Body');
    expect(next.translations).toEqual({ es: 'Cuerpo entero', ca: 'Cos sencer' });
    expect(next.description_translations).toEqual(row.description_translations);
    const d = applyFieldValues('description', LOCALES, textsFromRow(row), { en: 'Base', es: '', ca: 'Tots' });
    expect(d.description).toBe('Base');
    expect(d.description_translations).toEqual({ es: { description: '' }, ca: { description: 'Tots' } });
  });
});

describe('the Description input follows the selected language (Base Exercises, #2385)', () => {
  it('shows the translation, the base text while there is none', () => {
    const texts = textsFromRow(row);
    expect(descriptionInLocale(texts, 'es', LOCALES)).toBe('Todos los músculos');
    expect(descriptionInLocale(texts, 'ca', LOCALES)).toBe('Every muscle');
    expect(descriptionInLocale(texts, 'en', LOCALES)).toBe('Every muscle');
  });

  it('stores what is typed under that language, never over the base text', () => {
    const next = setDescriptionInLocale(textsFromRow(row), 'ca', LOCALES, 'Tots els músculs');
    expect(next.description).toBe('Every muscle');
    expect(next.description_translations.ca).toEqual({ description: 'Tots els músculs' });
    expect(setDescriptionInLocale(textsFromRow(row), 'en', LOCALES, 'New').description).toBe('New');
    // No locales yet: the base column, as before the globe existed.
    expect(setDescriptionInLocale(textsFromRow(row), 'es', null, 'X').description).toBe('X');
  });
});

describe('textsPayload', () => {
  it('sends the stored maps back, so a save never clears a translation', () => {
    expect(textsPayload(textsFromRow(row))).toEqual({
      name: 'Full Body',
      description: 'Every muscle',
      translations: { es: 'Cuerpo completo' },
      description_translations: { es: { description: 'Todos los músculos' } },
    });
  });

  it('a row with no translations seeds empty maps', () => {
    const texts = textsFromRow({ name: 'A', description: null });
    expect(textsPayload(texts)).toEqual({ name: 'A', description: null, translations: {}, description_translations: {} });
  });
});

describe('both lists use the one editor', () => {
  const APP = join(__dirname, '..', 'app', '[locale]');
  const pages = [
    ['gym', readFileSync(join(APP, 'workout-templates', 'page.tsx'), 'utf-8'), "'/workout-templates/locales'"],
    ['base', readFileSync(join(APP, 'cordel', 'workout-templates', 'page.tsx'), 'utf-8'), '`${API_BASE}/locales`'],
  ] as const;
  for (const [name, src, localesPath] of pages) {
    it(`${name}: edit form, read-only globe and locale list come from the shared module`, () => {
      expect(src).toContain('<WorkoutTemplateTextFields');
      expect(src).toContain('<ReadOnlyTranslatedValue field="name"');
      expect(src).toContain('<ReadOnlyTranslatedValue field="description"');
      expect(src).toContain(`useWorkoutTemplateLocales(${localesPath})`);
      expect(src).toContain('textsPayload(');
    });
  }

  it('the globe and the modal are the Base Exercises components', () => {
    const fields = readFileSync(join(APP, 'workout-templates', 'WorkoutTemplateTextFields.tsx'), 'utf-8');
    expect(fields).toContain("from '@/components/exercises/FieldTranslationsModal'");
    expect(fields).toContain('<GlobeButton');
    expect(fields).toContain('<FieldTranslationsModal');
  });
});
