// #4735 — the Base and Gym Exercise editors show and edit the exercise's name in the
// staff member's profile language, never losing the name in any other language.
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import { NextIntlClientProvider } from 'next-intl';
import en from '../../locales/base/en.json';
import { ExerciseEditor } from '@/components/exercises/ExerciseEditor';
import {
  duplicateExerciseSeed, emptyExerciseForm, exerciseFormFromRow, isExerciseFormValid,
  toExerciseCreatePayload, toExerciseUpdatePayload, withBaseExerciseName, withExerciseNameIn,
  type ExerciseFormValues,
} from '@/components/exercises/exerciseForm';

const row = {
  name: 'Bench Press',
  translations: { es: 'Press de Banca' } as Record<string, string>,
  description: null,
  min_reps_default: null, max_reps_default: null, sets_default: null, rest_default_seconds: null,
  status: 'active',
};
const extras = { muscles: new Map(), resultTypeIds: new Set<number>() };

/** The Name `<input>` as the editor draws it for a staff member whose language is `locale`. */
function nameInput(form: ExerciseFormValues, locale: string, mode: 'create' | 'edit' = 'edit'): string {
  const state = {
    form, setForm: () => {}, muscles: new Map(), setMuscles: () => {}, resultTypeIds: new Set(),
    setResultTypeIds: () => {}, extras, pendingMetricRemoval: null, error: null, saving: false,
  };
  const editor = createElement(ExerciseEditor, {
    mode, idPrefix: 'ex', state, nameLocales: { base: 'en', translatable: ['es', 'ca'] },
    muscleKeys: [], muscleLabel: (k: string) => k, resultTypes: [], media: null,
    onCancel: () => {}, onSave: () => {},
  } as never);
  const html = renderToStaticMarkup(
    createElement(NextIntlClientProvider, { locale, messages: en, timeZone: 'UTC' } as never, editor),
  );
  return html.match(/<input id="ex-name"[^>]*>/)![0];
}

describe('the editor’s Name follows the profile language', () => {
  const form = exerciseFormFromRow(row);

  it('shows the translation of the profile language', () => {
    expect(nameInput(form, 'es')).toContain('value="Press de Banca"');
    expect(nameInput(form, 'en')).toContain('value="Bench Press"');
  });

  it('shows the base name behind an untranslated Name, never a blank control', () => {
    const input = nameInput(form, 'ca');
    expect(input).toContain('value=""');
    expect(input).toContain('placeholder="Bench Press"');
    expect(nameInput(form, 'es')).not.toContain('placeholder');
  });

  it('a duplicate reads as a copy in the language shown', () => {
    const copy = exerciseFormFromRow(duplicateExerciseSeed(row));
    expect(nameInput(copy, 'es', 'create')).toContain('value="Press de Banca - Copy"');
    expect(nameInput(copy, 'ca', 'create')).toContain('placeholder="Bench Press - Copy"');
  });
});

describe('saving keeps every other language', () => {
  const form = exerciseFormFromRow(row);

  it('an untouched edit submits the names it opened with', () => {
    expect(toExerciseUpdatePayload(form, extras)).toMatchObject({ name: 'Bench Press', translations: { es: 'Press de Banca' } });
  });

  it('a Spanish or Catalan edit writes that translation alone; an English one, the base name alone', () => {
    expect(toExerciseUpdatePayload(withExerciseNameIn(form, 'es', 'Press banca'), extras))
      .toMatchObject({ name: 'Bench Press', translations: { es: 'Press banca' } });
    expect(toExerciseUpdatePayload(withExerciseNameIn(form, 'ca', 'Premsa de banca'), extras))
      .toMatchObject({ name: 'Bench Press', translations: { es: 'Press de Banca', ca: 'Premsa de banca' } });
    expect(toExerciseUpdatePayload(withExerciseNameIn(form, null, 'Barbell Bench Press'), extras))
      .toMatchObject({ name: 'Barbell Bench Press', translations: { es: 'Press de Banca' } });
  });
});

describe('creating in the profile language', () => {
  it('fills the required base name from it, and only when it is empty', () => {
    const typed = withExerciseNameIn(emptyExerciseForm(), 'es', 'Sentadilla');
    const values = withBaseExerciseName(typed, 'es');
    expect(isExerciseFormValid(values)).toBe(true);
    expect(toExerciseCreatePayload(values, extras)).toMatchObject({ name: 'Sentadilla', translations: { es: 'Sentadilla' } });
    expect(withBaseExerciseName({ ...typed, name: 'Squat' }, 'es').name).toBe('Squat');
  });

  it('a form named in no language is still refused', () => {
    expect(isExerciseFormValid(withBaseExerciseName(emptyExerciseForm(), 'es'))).toBe(false);
    expect(isExerciseFormValid(withBaseExerciseName(emptyExerciseForm(), 'en'))).toBe(false);
  });
});
