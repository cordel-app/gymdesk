import { SupportedLocale } from '../infra/locale';
import { TranslationQueryRunner } from './nameTranslations';
import {
  DESCRIPTION_TRANSLATION_MAX,
  DescriptionTranslation,
  DescriptionTranslationConfig,
  copyDescriptionTranslationsBetween,
  descriptionTranslationsAggregateSql,
  normalizeDescriptionTranslationsField,
  parseDescriptionTranslationsField,
  replaceDescriptionTranslationsFor,
  translatedDescriptionSql,
  validateDescriptionTranslationsPayload,
} from './descriptionTranslations';

/**
 * Workout Template descriptions in every supported language (#3604 stage 2).
 *
 * `workout_templates.description` is the base-locale value and the fallback;
 * every other locale is a row of `workout_template_description_translations`
 * (migration 504). The rules are #1419's for exercise descriptions and live in
 * `descriptionTranslations.ts` (stage 4 moved them there so assigned Workouts
 * share them); this module is the Workout Template configuration of it.
 */
export const WORKOUT_TEMPLATE_DESCRIPTION_MAX = DESCRIPTION_TRANSLATION_MAX;

export const WORKOUT_TEMPLATE_DESCRIPTIONS: DescriptionTranslationConfig = {
  table: 'workout_template_description_translations',
  entityColumn: 'workout_template_id',
  subqueryAlias: 'wtdt',
};

export type WorkoutTemplateDescriptionTranslation = DescriptionTranslation;

/** `display_description`: the description in `locale`, falling back to the base one. */
export function workoutTemplateDisplayDescriptionExpr(alias: string, locale: SupportedLocale, as = 'display_description'): string {
  return `${translatedDescriptionSql(WORKOUT_TEMPLATE_DESCRIPTIONS, alias, locale)} AS ${as}`;
}

/** `{ locale: { description } }`, `NULL` when there are none. */
export function workoutTemplateDescriptionTranslationsExpr(alias: string, as = 'description_translations'): string {
  return `${descriptionTranslationsAggregateSql(WORKOUT_TEMPLATE_DESCRIPTIONS, alias)} AS ${as}`;
}

/** Both projections, for a SELECT list. */
export function workoutTemplateDescriptionColumns(alias: string, locale: SupportedLocale): string {
  return `${workoutTemplateDisplayDescriptionExpr(alias, locale)}, ${workoutTemplateDescriptionTranslationsExpr(alias)}`;
}

/** The aggregate's `NULL`-for-none as the `{}` the API contract promises. */
export function withWorkoutTemplateDescriptionTranslations<T extends { description_translations?: unknown }>(row: T): T {
  return normalizeDescriptionTranslationsField(row);
}

/** An object keyed by a supported, non-base locale whose values are `{ description? }`. */
export function validateWorkoutTemplateDescriptionTranslations(value: unknown): { error: string } | null {
  return validateDescriptionTranslationsPayload(value);
}

/** The accepted map, or `undefined` when the request does not mention the field (rows left alone). */
export function parseWorkoutTemplateDescriptionTranslations(
  body: Record<string, unknown>,
): { descriptionTranslations?: Record<string, Partial<WorkoutTemplateDescriptionTranslation>>; error?: string } {
  return parseDescriptionTranslationsField(body);
}

/** Replace all description translations of one template; a blank locale loses its row. */
export function replaceWorkoutTemplateDescriptionTranslations(
  runner: TranslationQueryRunner,
  templateId: number | string,
  translations: Record<string, Partial<WorkoutTemplateDescriptionTranslation>>,
): Promise<void> {
  return replaceDescriptionTranslationsFor(WORKOUT_TEMPLATE_DESCRIPTIONS, runner, templateId, translations);
}

/** Duplicate / Clone / System import: the descriptions travel with the copy. */
export function copyWorkoutTemplateDescriptionTranslations(
  runner: TranslationQueryRunner,
  sourceId: number | string,
  targetId: number | string,
): Promise<void> {
  return copyDescriptionTranslationsBetween(WORKOUT_TEMPLATE_DESCRIPTIONS, WORKOUT_TEMPLATE_DESCRIPTIONS, runner, sourceId, targetId);
}

/** Resync: the System description moved onto the copy, so its translations replace the copy's. */
export async function syncWorkoutTemplateDescriptionTranslationsFromBase(
  runner: TranslationQueryRunner,
  baseId: number | string,
  copyId: number | string,
): Promise<void> {
  await runner.query(`DELETE FROM ${WORKOUT_TEMPLATE_DESCRIPTIONS.table} WHERE workout_template_id = ?`, [copyId]);
  await copyWorkoutTemplateDescriptionTranslations(runner, baseId, copyId);
}
