/**
 * #3604 stage 3: a Workout Template's Name and Description in every language,
 * as the Admin edits them. Pure: both Workout Template lists (a gym's own and
 * Cordel's Base one) and the inline create row read these rules, so the two
 * pages cannot store a translation two ways.
 *
 * The rules are Base Exercises' (#967, #2300, #2385), the issue's reference:
 * - `name` is the base value (the API's `base_locale`) and the fallback; other
 *   languages are the `translations` map. The Name input edits the base value.
 * - the Description input edits the **selected application language**: the
 *   base column when that is the base locale, else that language's row of
 *   `description_translations`, showing the base text while it has none.
 * - the globe opens the field in every language; a blank language is dropped
 *   by the API and falls back to the base value.
 */

export type WorkoutTemplateTextField = 'name' | 'description';

/** The languages the API offers (`GET /workout-templates/locales`). */
export interface WorkoutTemplateLocales {
  base: string;
  translatable: string[];
}

export interface WorkoutTemplateTexts {
  name: string;
  description: string;
  translations: Record<string, string>;
  description_translations: Record<string, { description?: string | null }>;
}

/** The texts a stored row seeds a form with (`⋮ → Edit`); a row with no maps gets empty ones. */
export function textsFromRow(row: {
  name: string;
  description: string | null;
  translations?: Record<string, string> | null;
  description_translations?: Record<string, { description?: string | null }> | null;
}): WorkoutTemplateTexts {
  return {
    name: row.name ?? '',
    description: row.description ?? '',
    translations: { ...(row.translations ?? {}) },
    description_translations: { ...(row.description_translations ?? {}) },
  };
}

export const EMPTY_TEXTS: WorkoutTemplateTexts = { name: '', description: '', translations: {}, description_translations: {} };

/** `{ locale: value }` for one field, the base locale's being the template's own column. */
export function fieldValues(field: WorkoutTemplateTextField, base: string, src: WorkoutTemplateTexts): Record<string, string> {
  const out: Record<string, string> = { [base]: src[field] ?? '' };
  if (field === 'name') {
    for (const [loc, v] of Object.entries(src.translations ?? {})) if (loc !== base) out[loc] = v ?? '';
  } else {
    for (const [loc, v] of Object.entries(src.description_translations ?? {})) if (loc !== base) out[loc] = v?.description ?? '';
  }
  return out;
}

/** What the globe's Save writes back into the form. */
export function applyFieldValues(
  field: WorkoutTemplateTextField,
  locales: WorkoutTemplateLocales,
  src: WorkoutTemplateTexts,
  values: Record<string, string>,
): WorkoutTemplateTexts {
  const next: WorkoutTemplateTexts = {
    ...src,
    translations: { ...src.translations },
    description_translations: { ...src.description_translations },
  };
  next[field] = values[locales.base] ?? '';
  for (const loc of locales.translatable) {
    if (field === 'name') next.translations[loc] = values[loc] ?? '';
    else next.description_translations[loc] = { description: values[loc] ?? '' };
  }
  return next;
}

/** The Description the inline input shows in `viewLocale` (#2385: the base text as its fallback). */
export function descriptionInLocale(src: WorkoutTemplateTexts, viewLocale: string, locales: WorkoutTemplateLocales | null): string {
  if (locales && locales.translatable.includes(viewLocale)) {
    return src.description_translations[viewLocale]?.description || src.description || '';
  }
  return src.description ?? '';
}

/** Typing into the Description input: stored under `viewLocale` when it is a translation. */
export function setDescriptionInLocale(
  src: WorkoutTemplateTexts,
  viewLocale: string,
  locales: WorkoutTemplateLocales | null,
  value: string,
): WorkoutTemplateTexts {
  if (locales && locales.translatable.includes(viewLocale)) {
    return { ...src, description_translations: { ...src.description_translations, [viewLocale]: { description: value } } };
  }
  return { ...src, description: value };
}

/**
 * The text fields a `POST` / `PUT` sends. The two maps are always sent from a
 * form seeded with the stored ones, so a save never clears a translation it did
 * not show (#967's omit-keeps / `{}`-clears rule, from the API side).
 */
export function textsPayload(src: WorkoutTemplateTexts): {
  name: string;
  description: string | null;
  translations: Record<string, string>;
  description_translations: Record<string, { description: string }>;
} {
  const translations: Record<string, string> = {};
  for (const [loc, v] of Object.entries(src.translations ?? {})) translations[loc] = (v ?? '').trim();
  const description_translations: Record<string, { description: string }> = {};
  for (const [loc, v] of Object.entries(src.description_translations ?? {})) {
    description_translations[loc] = { description: (v?.description ?? '').trim() };
  }
  return { name: src.name.trim(), description: src.description.trim() || null, translations, description_translations };
}
