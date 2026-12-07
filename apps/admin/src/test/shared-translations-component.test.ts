import { describe, it, expect } from 'vitest';
import { existsSync, readdirSync, readFileSync, statSync } from 'fs';
import { join } from 'path';
import {
  applyGoalFieldTranslations, emptyGoalForm, goalFieldTranslationValues,
} from '@/components/goalLibrary/goalProfile';
import { MULTILINGUAL_LOCALES } from '@/lib/multilingualText';
import { PRODUCT_TRANSLATION_LOCALES } from '@/app/[locale]/financials/products/productProfile';

/**
 * #4013 — every multilingual field is edited through the one shared
 * `FieldTranslationsModal` + `GlobeButton`, showing the base language beside
 * every translated one, and no screen keeps a language list of its own.
 */
const SRC = join(__dirname, '..');

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return name === 'test' ? [] : sources(p);
    return /\.(ts|tsx)$/.test(name) ? [p] : [];
  });
}

describe('Goal translations through the shared modal (#4013)', () => {
  const goal = {
    name: 'Hydration', description: 'Drink water',
    translations: { es: { name: 'Hidratación', description: null }, ca: { name: 'Hidratació', description: 'Beure aigua' } },
  };

  it('opens on the base language and every translatable one, not on Catalan and Spanish alone', () => {
    expect(goalFieldTranslationValues('name', 'en', ['es', 'ca'], goal))
      .toEqual({ en: 'Hydration', es: 'Hidratación', ca: 'Hidratació' });
    expect(goalFieldTranslationValues('description', 'en', ['es', 'ca'], goal))
      .toEqual({ en: 'Drink water', es: '', ca: 'Beure aigua' });
  });

  it('writes the base value to the goal column and keeps the other field of each translation', () => {
    const form = { ...emptyGoalForm(), name: 'Hydration', description: 'Drink water',
      translations: { es: { name: 'Hidratación', description: 'Beber agua' } } };
    const next = applyGoalFieldTranslations(form, 'name', 'en', ['es', 'ca'],
      { en: 'Water', es: 'Agua', ca: 'Aigua' });
    expect(next.name).toBe('Water');
    expect(next.description).toBe('Drink water');
    expect(next.translations).toEqual({
      es: { name: 'Agua', description: 'Beber agua' },
      ca: { name: 'Aigua', description: '' },
    });
  });

  it('the Goal library renders the shared modal and the divergent copy is gone', () => {
    expect(existsSync(join(SRC, 'components/goalLibrary/GoalTranslationsModal.tsx'))).toBe(false);
    const section = readFileSync(join(SRC, 'components/goalLibrary/GoalLibrarySection.tsx'), 'utf8');
    expect(section).toContain('<FieldTranslationsModal');
    expect(section).toContain('<GlobeButton');
  });
});

describe('one language declaration in the Admin app (#4013)', () => {
  it('the app-level list is the app\'s own locale files', () => {
    const files = readdirSync(join(__dirname, '..', '..', 'locales', 'base'))
      .filter((f) => f.endsWith('.json')).map((f) => f.replace('.json', '')).sort();
    expect([...MULTILINGUAL_LOCALES].sort()).toEqual(files);
    expect([...PRODUCT_TRANSLATION_LOCALES]).toEqual(MULTILINGUAL_LOCALES.slice(1));
  });

  it('no screen spells a language list or labels a language by its tag', () => {
    const offenders: string[] = [];
    for (const file of sources(SRC)) {
      // The declaration itself, the labels, and next-intl's routing config.
      if (/(lib\/multilingualText|lib\/localeLabels|src\/middleware)\.ts$/.test(file)) continue;
      const text = readFileSync(file, 'utf8');
      if (/\[\s*'(en|es|ca)'\s*,\s*'(en|es|ca)'/.test(text)) offenders.push(`${file}: locale list literal`);
      if (/locales=\{[^}]*\.toUpperCase\(\)/.test(text)) offenders.push(`${file}: tag as label`);
    }
    expect(offenders).toEqual([]);
  });
});
