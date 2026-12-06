/**
 * #3983 — a Name + Description pair stored the Products way (#2254): the base
 * (English) text on the row and the other languages in a `translations` map
 * (`{ es: { name, description }, ca: { … } }`), edited through the shared
 * `FieldTranslationsModal`. Pure: no React, no `t()`.
 *
 * Which language a form or a read-only value shows first is `pickTextLocale()`:
 *   1. the staff member's language (the Admin's own locale),
 *   2. English, if the first has no text,
 *   3. the first language that has any text,
 * and the base (English) when nothing is filled in yet, since the base Name is the
 * one the API requires.
 */
export const MULTILINGUAL_BASE_LOCALE = 'en' as const;
export const MULTILINGUAL_TRANSLATION_LOCALES = ['es', 'ca'] as const;
export const MULTILINGUAL_LOCALES = [MULTILINGUAL_BASE_LOCALE, ...MULTILINGUAL_TRANSLATION_LOCALES] as const;

export type MultilingualLocale = (typeof MULTILINGUAL_LOCALES)[number];
export type MultilingualTranslationLocale = (typeof MULTILINGUAL_TRANSLATION_LOCALES)[number];
export type MultilingualField = 'name' | 'description';

/** What the API reports and accepts beside the base columns. */
export type TextTranslations = Partial<Record<MultilingualTranslationLocale, { name: string; description: string | null }>>;

/** A form's controlled copy of the pair: never null. */
export interface MultilingualTexts {
  name: string;
  description: string;
  tr: Record<MultilingualTranslationLocale, { name: string; description: string }>;
}

export function toMultilingualTexts(
  name: string | null | undefined,
  description: string | null | undefined,
  translations: TextTranslations | null | undefined,
): MultilingualTexts {
  const tr = {} as MultilingualTexts['tr'];
  for (const l of MULTILINGUAL_TRANSLATION_LOCALES) {
    tr[l] = { name: translations?.[l]?.name ?? '', description: translations?.[l]?.description ?? '' };
  }
  return { name: name ?? '', description: description ?? '', tr };
}

/** One field's value in every language, keyed by locale. */
export function textValues(v: MultilingualTexts, field: MultilingualField): Record<MultilingualLocale, string> {
  const out = { en: v[field] } as Record<MultilingualLocale, string>;
  for (const l of MULTILINGUAL_TRANSLATION_LOCALES) out[l] = v.tr[l][field];
  return out;
}

/** The form patch that applies one field's values from the translations modal. */
export function applyTextValues(
  v: MultilingualTexts, field: MultilingualField, values: Partial<Record<string, string>>,
): MultilingualTexts {
  const tr = { ...v.tr };
  for (const l of MULTILINGUAL_TRANSLATION_LOCALES) tr[l] = { ...v.tr[l], [field]: values[l] ?? '' };
  return { name: field === 'name' ? values.en ?? '' : v.name, description: field === 'description' ? values.en ?? '' : v.description, tr };
}

/** The patch for typing into the main control, which edits the language it shows. */
export function setTextValue(
  v: MultilingualTexts, field: MultilingualField, locale: MultilingualLocale, value: string,
): MultilingualTexts {
  return applyTextValues(v, field, { ...textValues(v, field), [locale]: value });
}

/** The `translations` body of a save: a blank name clears that language (the API's rule). */
export function toTranslationsPayload(tr: MultilingualTexts['tr']) {
  return Object.fromEntries(MULTILINGUAL_TRANSLATION_LOCALES.map((l) => [
    l, { name: tr[l].name.trim(), description: tr[l].description.trim() || null },
  ]));
}

function asMultilingualLocale(locale: string): MultilingualLocale | null {
  const tag = locale.trim().toLowerCase();
  return (MULTILINGUAL_LOCALES as readonly string[]).includes(tag) ? tag as MultilingualLocale : null;
}

/** Which language to show first: the profile's, else English, else the first with text, else the base. */
export function pickTextLocale(values: Partial<Record<string, string | null | undefined>>, profileLocale: string): MultilingualLocale {
  const has = (l: string) => typeof values[l] === 'string' && (values[l] as string).trim() !== '';
  const profile = asMultilingualLocale(profileLocale);
  if (profile && has(profile)) return profile;
  if (has(MULTILINGUAL_BASE_LOCALE)) return MULTILINGUAL_BASE_LOCALE;
  return MULTILINGUAL_LOCALES.find(has) ?? MULTILINGUAL_BASE_LOCALE;
}

/** The text a read-only surface shows for one field, by `pickTextLocale()`; '' when none. */
export function localizedText(values: Partial<Record<string, string | null | undefined>>, profileLocale: string): string {
  return values[pickTextLocale(values, profileLocale)] ?? '';
}

/** One field's values straight from an API row (`name`, `description`, `translations`). */
export function rowTextValues(
  row: { name?: string | null; description?: string | null; translations?: TextTranslations | null },
  field: MultilingualField,
): Record<MultilingualLocale, string> {
  return textValues(toMultilingualTexts(row.name, row.description, row.translations), field);
}
