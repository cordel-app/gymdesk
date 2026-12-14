import { BASE_PS_TRANSLATION_LOCALES, parseBaseDescription } from './baseProfessionalServices';

/**
 * #4395 — what a `translations` body of `POST`/`PUT /spaces` may say.
 *
 * The Products shape (`{ es: { name, description }, ca: { … } }`, #2254), with
 * one difference: a Space's Name and Description are translated independently,
 * so a language may carry a Description and no Name (the junction's `name` is
 * nullable, migration 567). A language with neither is not provided — on a
 * `PUT` it is cleared (`clearedLocales()`). An unknown locale, a non-object
 * entry, a non-string value or an over-long one is a 400, never a coercion.
 */
export const SPACE_NAME_MAX_LENGTH = 120;

export type SpaceTranslations = Record<string, { name: string | null; description: string | null }>;

export function parseSpaceTranslations(value: unknown): { value: SpaceTranslations } | { error: string } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return { error: 'translations must be an object keyed by locale' };
  }
  const input = value as Record<string, unknown>;
  for (const key of Object.keys(input)) {
    if (!(BASE_PS_TRANSLATION_LOCALES as readonly string[]).includes(key)) return { error: `Unsupported locale: ${key}` };
  }
  const out: SpaceTranslations = {};
  for (const locale of BASE_PS_TRANSLATION_LOCALES) {
    const entry = input[locale];
    if (entry === undefined || entry === null) continue;
    if (typeof entry !== 'object' || Array.isArray(entry)) return { error: `translations.${locale} must be an object` };
    const raw = entry as Record<string, unknown>;
    let name: string | null = null;
    if (raw.name !== undefined && raw.name !== null) {
      if (typeof raw.name !== 'string') return { error: `translations.${locale}.name must be a string` };
      name = raw.name.trim() || null;
      if (name && name.length > SPACE_NAME_MAX_LENGTH) {
        return { error: `translations.${locale}.name must be at most ${SPACE_NAME_MAX_LENGTH} characters` };
      }
    }
    const description = parseBaseDescription(raw.description);
    if ('error' in description) return { error: `translations.${locale}.${description.error}` };
    if (name === null && description.value === null) continue;
    out[locale] = { name, description: description.value };
  }
  return { value: out };
}
