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

/**
 * Nutrition Plan Template names, descriptions and member notes in every
 * supported language (#4014 stage 1, migration 547).
 *
 * The configuration of `nameTranslations.ts` and `descriptionTranslations.ts`
 * for `nutrition_plan_templates`, exactly as `trainingPlanTemplateTranslations.ts`
 * is for Training Plan Templates (#4011):
 * the template's own `name` / `description` stay the base value and the
 * fallback, every other locale is a junction row. A Base Nutrition Plan Template
 * and a gym's own are one table, so both routers use this one module.
 */
export const NUTRITION_PLAN_TEMPLATE_TRANSLATIONS: TranslatedNameConfig = {
  table: 'nutrition_plan_template_translations',
  entityColumn: 'nutrition_plan_template_id',
  subqueryAlias: 'nptt',
  // `nutrition_plan_templates.name` is VARCHAR(255) (migration 071).
  maxNameLength: 255,
};

export const NUTRITION_PLAN_TEMPLATE_DESCRIPTIONS: DescriptionTranslationConfig = {
  table: 'nutrition_plan_template_description_translations',
  entityColumn: 'nutrition_plan_template_id',
  subqueryAlias: 'nptdt',
};

/**
 * The Member Notes (migration 491's column), the description module again
 * over its own column. The wire map is `member_notes_translations`, keyed by
 * locale, each `{ member_notes }`.
 */
export const NUTRITION_PLAN_TEMPLATE_MEMBER_NOTES: DescriptionTranslationConfig = {
  table: 'nutrition_plan_template_member_notes_translations',
  entityColumn: 'nutrition_plan_template_id',
  subqueryAlias: 'nptmn',
  column: 'member_notes',
  field: 'member_notes_translations',
};

/**
 * Every translation projection for a SELECT list: `display_name`,
 * `translations`, `display_description` and `description_translations`, and
 * `display_member_notes` and `member_notes_translations`.
 */
export function nutritionPlanTemplateTextColumns(alias: string, locale: SupportedLocale): string {
  return [
    translatedNameExpr(NUTRITION_PLAN_TEMPLATE_TRANSLATIONS, alias, locale, 'display_name'),
    translationsAggregateExpr(NUTRITION_PLAN_TEMPLATE_TRANSLATIONS, alias, 'translations'),
    `${translatedDescriptionSql(NUTRITION_PLAN_TEMPLATE_DESCRIPTIONS, alias, locale)} AS display_description`,
    `${descriptionTranslationsAggregateSql(NUTRITION_PLAN_TEMPLATE_DESCRIPTIONS, alias)} AS description_translations`,
    `${translatedDescriptionSql(NUTRITION_PLAN_TEMPLATE_MEMBER_NOTES, alias, locale)} AS display_member_notes`,
    `${descriptionTranslationsAggregateSql(NUTRITION_PLAN_TEMPLATE_MEMBER_NOTES, alias)} AS member_notes_translations`,
  ].join(', ');
}

/** A name search matching the base name or any translation. Two placeholders: bind `%q%` twice. */
export function nutritionPlanTemplateNameSearchSql(alias: string): string {
  return translatedNameSearchSql(NUTRITION_PLAN_TEMPLATE_TRANSLATIONS, alias);
}

/** `{}` rather than `NULL` for a template with no translations, for every map. */
export function withNutritionPlanTemplateTranslations<T>(row: T): T {
  if (!row) return row;
  const named = normalizeDescriptionTranslationsField(normalizeTranslationsField(row as any) as any);
  return normalizeDescriptionTranslationsField(named, NUTRITION_PLAN_TEMPLATE_MEMBER_NOTES) as T;
}

export interface NutritionPlanTemplateTranslationsInput {
  translations?: Record<string, string>;
  descriptionTranslations?: Record<string, Partial<DescriptionTranslation>>;
  /** Keyed by locale, each `{ member_notes }`. */
  memberNotesTranslations?: Record<string, Partial<DescriptionTranslation>>;
}

/**
 * The two maps a write accepted. A field the request does not mention is
 * `undefined` (the stored rows stay); an explicit `{}` clears them (#967).
 */
export function parseNutritionPlanTemplateTranslations(
  body: Record<string, unknown>,
): NutritionPlanTemplateTranslationsInput & { error?: string } {
  const out: NutritionPlanTemplateTranslationsInput = {};
  if (body && 'translations' in body) {
    const invalid = validateTranslationsPayload(body.translations, NUTRITION_PLAN_TEMPLATE_TRANSLATIONS.maxNameLength);
    if (invalid) return { error: invalid.error };
    out.translations = (body.translations ?? {}) as Record<string, string>;
  }
  const desc = parseDescriptionTranslationsField(body ?? {});
  if (desc.error) return { error: desc.error };
  if (desc.descriptionTranslations) out.descriptionTranslations = desc.descriptionTranslations;
  const notes = parseDescriptionTranslationsField(body ?? {}, NUTRITION_PLAN_TEMPLATE_MEMBER_NOTES);
  if (notes.error) return { error: notes.error };
  if (notes.descriptionTranslations) out.memberNotesTranslations = notes.descriptionTranslations;
  return out;
}

/** Write whatever the request mentioned, inside the caller's transaction. */
export async function writeNutritionPlanTemplateTranslations(
  runner: TranslationQueryRunner,
  templateId: number | string,
  input: NutritionPlanTemplateTranslationsInput,
): Promise<void> {
  if (input.translations) {
    await replaceTranslationsFor(NUTRITION_PLAN_TEMPLATE_TRANSLATIONS, runner, templateId, input.translations);
  }
  if (input.descriptionTranslations) {
    await replaceDescriptionTranslationsFor(NUTRITION_PLAN_TEMPLATE_DESCRIPTIONS, runner, templateId, input.descriptionTranslations);
  }
  if (input.memberNotesTranslations) {
    await replaceDescriptionTranslationsFor(NUTRITION_PLAN_TEMPLATE_MEMBER_NOTES, runner, templateId, input.memberNotesTranslations);
  }
}

/** A copy (Duplicate, Clone, System import) carries every language of every field. */
export async function copyNutritionPlanTemplateTranslations(
  runner: TranslationQueryRunner,
  sourceId: number | string,
  targetId: number | string,
): Promise<void> {
  await copyTranslationsFor(NUTRITION_PLAN_TEMPLATE_TRANSLATIONS, runner, sourceId, targetId);
  await copyDescriptionTranslationsBetween(
    NUTRITION_PLAN_TEMPLATE_DESCRIPTIONS, NUTRITION_PLAN_TEMPLATE_DESCRIPTIONS, runner, sourceId, targetId,
  );
  await copyDescriptionTranslationsBetween(
    NUTRITION_PLAN_TEMPLATE_MEMBER_NOTES, NUTRITION_PLAN_TEMPLATE_MEMBER_NOTES, runner, sourceId, targetId,
  );
}

/**
 * Resync with System: the base name and description moved onto the copy, so the
 * System template's translations replace the copy's.
 */
export async function syncNutritionPlanTemplateTranslationsFromBase(
  runner: TranslationQueryRunner,
  baseId: number | string,
  copyId: number | string,
): Promise<void> {
  await runner.query(`DELETE FROM ${NUTRITION_PLAN_TEMPLATE_TRANSLATIONS.table} WHERE nutrition_plan_template_id = ?`, [copyId]);
  await runner.query(`DELETE FROM ${NUTRITION_PLAN_TEMPLATE_DESCRIPTIONS.table} WHERE nutrition_plan_template_id = ?`, [copyId]);
  // The Member Notes are not a resync field (#3333's rule), so the copy keeps its own.
  await copyTranslationsFor(NUTRITION_PLAN_TEMPLATE_TRANSLATIONS, runner, baseId, copyId);
  await copyDescriptionTranslationsBetween(
    NUTRITION_PLAN_TEMPLATE_DESCRIPTIONS, NUTRITION_PLAN_TEMPLATE_DESCRIPTIONS, runner, baseId, copyId,
  );
}
