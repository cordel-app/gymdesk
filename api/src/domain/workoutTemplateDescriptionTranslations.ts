import { SupportedLocale, TRANSLATABLE_LOCALES, isSupportedLocale, BASE_LOCALE } from '../infra/locale';
import { localeLiteral, TranslationQueryRunner } from './nameTranslations';
import { DESCRIPTION_MAX } from './exerciseDescriptionTranslations';

/**
 * Workout Template descriptions in every supported language (#3604 stage 2).
 *
 * `workout_templates.description` is the base-locale value and the fallback;
 * every other locale is a row of `workout_template_description_translations`
 * (migration 504). The rules are #1419's for exercise descriptions, the
 * ticket's reference: a locale with no (or a blank) value falls back to the
 * base one, a write that omits `description_translations` leaves the stored
 * rows alone and an explicit `{}` clears them, and the wire shape is the same
 * `{ locale: { description } }` map, so stage 3's editor is the Base Exercises
 * one. It is a sibling of the name junction (`workoutTemplateTranslations.ts`)
 * because that table's `name` is NOT NULL.
 */
export const WORKOUT_TEMPLATE_DESCRIPTION_MAX = DESCRIPTION_MAX;

const TABLE = 'workout_template_description_translations';

export interface WorkoutTemplateDescriptionTranslation {
  description: string;
}

/** `display_description`: the description in `locale`, falling back to the base one. */
export function workoutTemplateDisplayDescriptionExpr(alias: string, locale: SupportedLocale, as = 'display_description'): string {
  const literal = localeLiteral(locale);
  if (!literal) return `${alias}.description AS ${as}`;
  return `COALESCE((SELECT NULLIF(wtdt.description, '') FROM ${TABLE} wtdt
            WHERE wtdt.workout_template_id = ${alias}.id AND wtdt.locale = ${literal}), ${alias}.description) AS ${as}`;
}

/** `{ locale: { description } }`, `NULL` when there are none. */
export function workoutTemplateDescriptionTranslationsExpr(alias: string, as = 'description_translations'): string {
  return `(SELECT JSON_OBJECTAGG(wtdta.locale, JSON_OBJECT('description', wtdta.description))
            FROM ${TABLE} wtdta WHERE wtdta.workout_template_id = ${alias}.id) AS ${as}`;
}

/** Both projections, for a SELECT list. */
export function workoutTemplateDescriptionColumns(alias: string, locale: SupportedLocale): string {
  return `${workoutTemplateDisplayDescriptionExpr(alias, locale)}, ${workoutTemplateDescriptionTranslationsExpr(alias)}`;
}

/** The aggregate's `NULL`-for-none as the `{}` the API contract promises. */
export function withWorkoutTemplateDescriptionTranslations<T extends { description_translations?: unknown }>(row: T): T {
  if (row === null || row === undefined) return row;
  if (!('description_translations' in (row as object))) return row;
  let value: unknown = row.description_translations;
  if (typeof value === 'string') {
    try { value = JSON.parse(value); } catch { value = null; }
  }
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return { ...row, description_translations: value };
  }
  return { ...row, description_translations: {} };
}

/** An object keyed by a supported, non-base locale whose values are `{ description? }`. */
export function validateWorkoutTemplateDescriptionTranslations(value: unknown): { error: string } | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return { error: 'description_translations must be an object keyed by locale' };
  }
  for (const [locale, entry] of Object.entries(value as Record<string, unknown>)) {
    if (!isSupportedLocale(locale)) {
      return { error: `description_translations contains an unsupported locale: ${locale}` };
    }
    if (locale === BASE_LOCALE) {
      return { error: `description_translations must not contain the base locale '${BASE_LOCALE}' — use description` };
    }
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
      return { error: `description_translations.${locale} must be an object` };
    }
    const { description } = entry as Record<string, unknown>;
    if (description !== undefined && description !== null && typeof description !== 'string') {
      return { error: `description_translations.${locale}.description must be a string` };
    }
    if (typeof description === 'string' && description.trim().length > WORKOUT_TEMPLATE_DESCRIPTION_MAX) {
      return { error: `description_translations.${locale}.description must be ${WORKOUT_TEMPLATE_DESCRIPTION_MAX} characters or fewer` };
    }
  }
  return null;
}

/** The accepted map, or `undefined` when the request does not mention the field (rows left alone). */
export function parseWorkoutTemplateDescriptionTranslations(
  body: Record<string, unknown>,
): { descriptionTranslations?: Record<string, Partial<WorkoutTemplateDescriptionTranslation>>; error?: string } {
  if (!body || !('description_translations' in body)) return {};
  const value = body.description_translations;
  const invalid = validateWorkoutTemplateDescriptionTranslations(value);
  if (invalid) return { error: invalid.error };
  return { descriptionTranslations: (value ?? {}) as Record<string, Partial<WorkoutTemplateDescriptionTranslation>> };
}

/** Replace all description translations of one template; a blank locale loses its row. */
export async function replaceWorkoutTemplateDescriptionTranslations(
  runner: TranslationQueryRunner,
  templateId: number | string,
  translations: Record<string, Partial<WorkoutTemplateDescriptionTranslation>>,
): Promise<void> {
  const byLocale = new Map<string, string>();
  for (const [locale, entry] of Object.entries(translations ?? {})) {
    const text = typeof entry?.description === 'string' ? entry.description.trim() : '';
    if (text) byLocale.set(locale.trim().toLowerCase(), text);
  }
  const kept = TRANSLATABLE_LOCALES.filter((l) => byLocale.has(l));
  if (kept.length === 0) {
    await runner.query(`DELETE FROM ${TABLE} WHERE workout_template_id = ?`, [templateId]);
    return;
  }
  await runner.query(
    `DELETE FROM ${TABLE} WHERE workout_template_id = ? AND locale NOT IN (${kept.map(() => '?').join(',')})`,
    [templateId, ...kept],
  );
  for (const locale of kept) {
    await runner.query(
      `INSERT INTO ${TABLE} (workout_template_id, locale, description) VALUES (?, ?, ?)
       ON DUPLICATE KEY UPDATE description = VALUES(description), modified_at = UTC_TIMESTAMP()`,
      [templateId, locale, byLocale.get(locale)!],
    );
  }
}

/** Duplicate / Clone / System import: the descriptions travel with the copy. */
export async function copyWorkoutTemplateDescriptionTranslations(
  runner: TranslationQueryRunner,
  sourceId: number | string,
  targetId: number | string,
): Promise<void> {
  await runner.query(
    `INSERT INTO ${TABLE} (workout_template_id, locale, description)
      SELECT ?, locale, description FROM ${TABLE} WHERE workout_template_id = ?
      ON DUPLICATE KEY UPDATE description = VALUES(description), modified_at = UTC_TIMESTAMP()`,
    [targetId, sourceId],
  );
}

/** Resync: the System description moved onto the copy, so its translations replace the copy's. */
export async function syncWorkoutTemplateDescriptionTranslationsFromBase(
  runner: TranslationQueryRunner,
  baseId: number | string,
  copyId: number | string,
): Promise<void> {
  await runner.query(`DELETE FROM ${TABLE} WHERE workout_template_id = ?`, [copyId]);
  await copyWorkoutTemplateDescriptionTranslations(runner, baseId, copyId);
}
