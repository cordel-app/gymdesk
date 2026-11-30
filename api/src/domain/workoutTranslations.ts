import { SupportedLocale } from '../infra/locale';
import {
  TranslatedNameConfig,
  TranslationQueryRunner,
  normalizeTranslationsField,
  replaceTranslationsFor,
  translatedNameSql,
  validateTranslationsPayload,
} from './nameTranslations';
import {
  DescriptionTranslation,
  DescriptionTranslationConfig,
  copyDescriptionTranslationsBetween,
  descriptionTranslationsAggregateSql,
  normalizeDescriptionTranslationsField,
  parseDescriptionTranslationsField,
  replaceDescriptionTranslationsFor,
  translatedDescriptionSql,
} from './descriptionTranslations';
import { WORKOUT_TEMPLATE_TRANSLATIONS } from './workoutTemplateTranslations';
import { WORKOUT_TEMPLATE_DESCRIPTIONS } from './workoutTemplateDescriptionTranslations';

/**
 * An assigned Workout's name and description in every supported language
 * (#3604 stage 4, migration 505).
 *
 * The Workout is the member's copy of a Workout Template, so its translations
 * are the template's two junctions one table over: `workouts.name` /
 * `workouts.description` stay the base value and the fallback, other locales
 * are rows of `workout_translations` / `workout_description_translations`, and
 * every rule is the shared one (`nameTranslations.ts`, `descriptionTranslations.ts`).
 */
export const WORKOUT_NAMES: TranslatedNameConfig = {
  table: 'workout_translations',
  entityColumn: 'workout_id',
  subqueryAlias: 'wkt',
  // `workouts.name` is VARCHAR(200) (migration 039).
  maxNameLength: 200,
};

export const WORKOUT_DESCRIPTIONS: DescriptionTranslationConfig = {
  table: 'workout_description_translations',
  entityColumn: 'workout_id',
  subqueryAlias: 'wkdt',
};

/** The Workout's name in `locale`, falling back to `name` (no `AS`). */
export function workoutDisplayNameSql(alias: string, locale: SupportedLocale): string {
  return translatedNameSql(WORKOUT_NAMES, alias, locale);
}

/** `{ locale: name }`, `{}` when there are none (no `AS`, safe inside JSON_OBJECT). */
export function workoutNameTranslationsSql(alias: string): string {
  const t = `${WORKOUT_NAMES.subqueryAlias}_all`;
  return `COALESCE((SELECT JSON_OBJECTAGG(${t}.locale, ${t}.name) FROM ${WORKOUT_NAMES.table} ${t}
            WHERE ${t}.workout_id = ${alias}.id), JSON_OBJECT())`;
}

/** The Workout's description in `locale`, falling back to `description` (no `AS`). */
export function workoutDisplayDescriptionSql(alias: string, locale: SupportedLocale): string {
  return translatedDescriptionSql(WORKOUT_DESCRIPTIONS, alias, locale);
}

/** `{ locale: { description } }`, `{}` when there are none (no `AS`). */
export function workoutDescriptionTranslationsSql(alias: string): string {
  return `COALESCE(${descriptionTranslationsAggregateSql(WORKOUT_DESCRIPTIONS, alias)}, JSON_OBJECT())`;
}

/** The four projections for a flat SELECT list of one `workouts` row. */
export function workoutTranslationColumns(alias: string, locale: SupportedLocale): string {
  return `${workoutDisplayNameSql(alias, locale)} AS display_name, ${workoutNameTranslationsSql(alias)} AS translations,
          ${workoutDisplayDescriptionSql(alias, locale)} AS display_description,
          ${workoutDescriptionTranslationsSql(alias)} AS description_translations`;
}

/** mysql2 may hand a JSON column back as a string: parse both maps. */
export function withWorkoutTranslations<T extends { translations?: unknown; description_translations?: unknown }>(row: T): T {
  if (!row) return row;
  return normalizeDescriptionTranslationsField(normalizeTranslationsField(row) as T);
}

/**
 * The name and description maps a write accepted, each `undefined` when the
 * request did not mention it (stored rows stay); an explicit `{}` clears.
 */
export function parseWorkoutTranslations(body: Record<string, unknown>): {
  translations?: Record<string, string>;
  descriptionTranslations?: Record<string, Partial<DescriptionTranslation>>;
  error?: string;
} {
  let translations: Record<string, string> | undefined;
  if (body && 'translations' in body) {
    const invalid = validateTranslationsPayload(body.translations, WORKOUT_NAMES.maxNameLength);
    if (invalid) return { error: invalid.error };
    translations = (body.translations ?? {}) as Record<string, string>;
  }
  const desc = parseDescriptionTranslationsField(body);
  if (desc.error) return { error: desc.error };
  return { translations, descriptionTranslations: desc.descriptionTranslations };
}

/** Write what `parseWorkoutTranslations()` accepted, inside the caller's transaction. */
export async function writeWorkoutTranslations(
  runner: TranslationQueryRunner,
  workoutId: number | string,
  parsed: ReturnType<typeof parseWorkoutTranslations>,
): Promise<void> {
  if (parsed.translations) await replaceTranslationsFor(WORKOUT_NAMES, runner, workoutId, parsed.translations);
  if (parsed.descriptionTranslations) {
    await replaceDescriptionTranslationsFor(WORKOUT_DESCRIPTIONS, runner, workoutId, parsed.descriptionTranslations);
  }
}

async function copyNames(
  from: TranslatedNameConfig,
  runner: TranslationQueryRunner,
  sourceId: number | string,
  targetId: number | string,
): Promise<void> {
  await runner.query(
    `INSERT INTO ${WORKOUT_NAMES.table} (workout_id, locale, name)
      SELECT ?, locale, name FROM ${from.table} WHERE ${from.entityColumn} = ?
      ON DUPLICATE KEY UPDATE name = VALUES(name), modified_at = UTC_TIMESTAMP()`,
    [targetId, sourceId],
  );
}

/** Assignment: the Workout created from a Workout Template takes its translations. */
export async function copyWorkoutTranslationsFromTemplate(
  runner: TranslationQueryRunner,
  templateId: number | string,
  workoutId: number | string,
): Promise<void> {
  await copyNames(WORKOUT_TEMPLATE_TRANSLATIONS, runner, templateId, workoutId);
  await copyDescriptionTranslationsBetween(WORKOUT_TEMPLATE_DESCRIPTIONS, WORKOUT_DESCRIPTIONS, runner, templateId, workoutId);
}

/** A plan copy, a new version's Draft or a Duplicate: the copy takes the Workout's translations. */
export async function copyWorkoutTranslations(
  runner: TranslationQueryRunner,
  sourceWorkoutId: number | string,
  targetWorkoutId: number | string,
): Promise<void> {
  await copyNames(WORKOUT_NAMES, runner, sourceWorkoutId, targetWorkoutId);
  await copyDescriptionTranslationsBetween(WORKOUT_DESCRIPTIONS, WORKOUT_DESCRIPTIONS, runner, sourceWorkoutId, targetWorkoutId);
}

/**
 * #3604 stage 5: a plan tree as the Members App reads it. A read-only consumer
 * takes the localized value under the field's own name (#967), so each
 * Workout's `name` / `description` become `display_name` / `display_description`
 * and the stored maps are dropped. A tree with no translations reads unchanged.
 */
export function localizeWorkoutsForMember<T extends { workouts?: unknown }>(plan: T): T {
  if (!plan) return plan;
  const raw = plan.workouts;
  const workouts = typeof raw === 'string' ? JSON.parse(raw) : raw;
  if (!Array.isArray(workouts)) return plan;
  return {
    ...plan,
    workouts: workouts.map((w: any) => {
      const { display_name, display_description, translations, description_translations, ...rest } = w ?? {};
      return {
        ...rest,
        name: display_name || rest.name,
        description: display_description ?? rest.description ?? null,
      };
    }),
  };
}
