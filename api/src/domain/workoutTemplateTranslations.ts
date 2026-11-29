import { SupportedLocale } from '../infra/locale';
import {
  TranslatedNameConfig,
  TranslationQueryRunner,
  copyTranslationsFor,
  normalizeTranslationsField,
  replaceTranslationsFor,
  translatedNameExpr,
  translatedNameSearchSql,
  translationsAggregateExpr,
  validateTranslationsPayload,
} from './nameTranslations';
import { withWorkoutTemplateDescriptionTranslations } from './workoutTemplateDescriptionTranslations';

/**
 * Workout Template names in every supported language (#3604 stage 1).
 *
 * The configuration of `domain/nameTranslations.ts` for `workout_templates`,
 * exactly as `domain/exerciseTranslations.ts` is for exercises (the ticket's
 * reference implementation): one row per `(workout_template_id, locale)` in
 * `workout_template_translations` (migration 502), `workout_templates.name`
 * staying the base value and the fallback. A Base Workout Template and a gym's
 * own are one table, so both routers use this one module.
 */
export const WORKOUT_TEMPLATE_TRANSLATIONS: TranslatedNameConfig = {
  table: 'workout_template_translations',
  entityColumn: 'workout_template_id',
  subqueryAlias: 'wtt',
  // `workout_templates.name` is VARCHAR(200) (migration 037).
  maxNameLength: 200,
};

/** `display_name`: the template's name in `locale`, falling back to `name`. */
export function workoutTemplateDisplayNameExpr(alias: string, locale: SupportedLocale, as = 'display_name'): string {
  return translatedNameExpr(WORKOUT_TEMPLATE_TRANSLATIONS, alias, locale, as);
}

/** The row's stored `{ locale: name }` map, projected on every read (#967's rule). */
export function workoutTemplateTranslationsExpr(alias: string, as = 'translations'): string {
  return translationsAggregateExpr(WORKOUT_TEMPLATE_TRANSLATIONS, alias, as);
}

/** Both projections, for a SELECT list. */
export function workoutTemplateNameColumns(alias: string, locale: SupportedLocale): string {
  return `${workoutTemplateDisplayNameExpr(alias, locale)}, ${workoutTemplateTranslationsExpr(alias)}`;
}

/**
 * A name search matching the base name or any translation. Two placeholders —
 * bind the same `%pattern%` twice.
 */
export function workoutTemplateNameSearchSql(alias: string): string {
  return translatedNameSearchSql(WORKOUT_TEMPLATE_TRANSLATIONS, alias);
}

/**
 * `{}` rather than `NULL` for a template with no translations — the name map
 * and, where the read projected it, the description map (#3604 stage 2).
 */
export function withWorkoutTemplateTranslations<T extends { translations?: unknown }>(row: T): T {
  return withWorkoutTemplateDescriptionTranslations(normalizeTranslationsField(row) as any) as T;
}

/** Replace a template's translations inside the caller's transaction. */
export function replaceWorkoutTemplateTranslations(
  runner: TranslationQueryRunner,
  templateId: number | string,
  translations: Record<string, string>,
): Promise<void> {
  return replaceTranslationsFor(WORKOUT_TEMPLATE_TRANSLATIONS, runner, templateId, translations);
}

/** Copy translations onto a copy (Duplicate, Clone, import). */
export function copyWorkoutTemplateTranslations(
  runner: TranslationQueryRunner,
  sourceId: number | string,
  targetId: number | string,
): Promise<void> {
  return copyTranslationsFor(WORKOUT_TEMPLATE_TRANSLATIONS, runner, sourceId, targetId);
}

/**
 * The `translations` a write accepted, or `undefined` when the request did not
 * mention the field (the stored rows stay); an explicit `{}` clears them.
 */
export function parseWorkoutTemplateTranslations(
  body: Record<string, unknown>,
): { translations?: Record<string, string>; error?: string } {
  if (!body || !('translations' in body)) return {};
  const value = body.translations;
  const invalid = validateTranslationsPayload(value, WORKOUT_TEMPLATE_TRANSLATIONS.maxNameLength);
  if (invalid) return { error: invalid.error };
  return { translations: (value ?? {}) as Record<string, string> };
}
