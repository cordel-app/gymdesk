import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import {
  DUPLICATE_NAME_SUFFIX,
  duplicateExerciseSeed,
  exerciseFormFromRow,
  toExerciseCreatePayload,
} from '@/components/exercises/exerciseForm';

// #4036 — Base Exercises' `⋮ → Duplicate` opens the create editor with an
// in-memory copy named `<name> - Copy`. Nothing is persisted until the create
// card's Save; the original row is never written.

const BASE_PAGE = join(__dirname, '..', 'app', '[locale]', 'cordel', 'exercises', 'page.tsx');
const LOCALES_DIR = join(__dirname, '..', '..', 'locales', 'base');

const original = {
  id: 7,
  name: 'Cable One Arm Tricep Extension',
  translations: { es: 'Extensión de tríceps a una mano en polea' },
  description: 'Long description',
  short_description: 'Short',
  description_translations: { es: { short_description: 'Corta', description: 'Larga' } },
  min_reps_default: 8,
  max_reps_default: 12,
  sets_default: 3,
  rest_default_seconds: 60,
  category: 'strength',
  equipment: 'cable',
  status: 'inactive',
};

describe('duplicateExerciseSeed (#4036)', () => {
  it('appends " - Copy" to the name in every language (#4735) and keeps every other field', () => {
    const seed = duplicateExerciseSeed(original);
    expect(DUPLICATE_NAME_SUFFIX).toBe(' - Copy');
    expect(seed.name).toBe('Cable One Arm Tricep Extension - Copy');
    const form = exerciseFormFromRow(seed);
    expect(form.description).toBe('Long description');
    expect(form.short_description).toBe('Short');
    expect(form.translations).toEqual({ es: 'Extensión de tríceps a una mano en polea - Copy' });
    expect(form.description_translations).toEqual({ es: { short_description: 'Corta', description: 'Larga' } });
    expect(form).toMatchObject({
      min_reps_default: '8', max_reps_default: '12', sets_default: '3', rest_default_seconds: '60',
      category: 'strength', equipment: 'cable', status: 'inactive',
    });
  });

  it('leaves the original untouched, nested maps included', () => {
    const before = JSON.parse(JSON.stringify(original));
    const seed = duplicateExerciseSeed(original);
    seed.translations!.es = 'changed';
    seed.description_translations!.es!.description = 'changed';
    expect(original).toEqual(before);
  });

  it('becomes a create payload carrying the copy name and no id or media', () => {
    const payload = toExerciseCreatePayload(exerciseFormFromRow(duplicateExerciseSeed(original)), {
      muscles: new Map([['triceps', 'principal']]),
      resultTypeIds: new Set([2]),
    });
    expect(payload.name).toBe('Cable One Arm Tricep Extension - Copy');
    expect(payload).not.toHaveProperty('id');
    expect(Object.keys(payload).some((k) => k.includes('image') || k.includes('video'))).toBe(false);
    expect(payload.muscles).toEqual([{ key: 'triceps', role: 'principal' }]);
    expect(payload.allowed_result_type_ids).toEqual([2]);
  });
});

describe('Base Exercises page wiring (#4036)', () => {
  const src = readFileSync(BASE_PAGE, 'utf8');

  it('offers Duplicate in both the list and the card menus, opening the create editor', () => {
    expect(src.match(/onClick: \(\) => openDuplicate\(row\)/g)?.length).toBe(2);
    expect(src).toMatch(/createState\.reset\(duplicateExerciseSeed\(exercise\)\)/);
  });

  it('does not call the API from the Duplicate action', () => {
    const body = src.slice(src.indexOf('function openDuplicate'), src.indexOf('function closeInlineNew'));
    expect(body).not.toMatch(/apiFetch/);
  });

  it('labels the card in every locale', () => {
    for (const loc of ['en', 'es', 'ca']) {
      const msgs = JSON.parse(readFileSync(join(LOCALES_DIR, `${loc}.json`), 'utf8'));
      expect(msgs.exercises.duplicate_exercise).toBeTruthy();
      expect(msgs.exercises.duplicate).toBeTruthy();
    }
  });
});
