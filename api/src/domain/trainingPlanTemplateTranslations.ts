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
 * Training Plan Template names and descriptions in every supported language
 * (#4011 stage 1, migration 544).
 *
 * The configuration of `nameTranslations.ts` and `descriptionTranslations.ts`
 * for `training_plan_templates`, exactly as `workoutTemplateTranslations.ts` and
 * `workoutTemplateDescriptionTranslations.ts` are for Workout Templates (#3604):
 * the template's own `name` / `description` stay the base value and the
 * fallback, every other locale is a junction row. A Base Training Plan Template
 * and a gym's own are one table, so both routers use this one module.
 */
export const TRAINING_PLAN_TEMPLATE_TRANSLATIONS: TranslatedNameConfig = {
  table: 'training_plan_template_translations',
  entityColumn: 'training_plan_template_id',
  subqueryAlias: 'tptt',
  // `training_plan_templates.name` is VARCHAR(200) (migration 038).
  maxNameLength: 200,
};

export const TRAINING_PLAN_TEMPLATE_DESCRIPTIONS: DescriptionTranslationConfig = {
  table: 'training_plan_template_description_translations',
  entityColumn: 'training_plan_template_id',
  subqueryAlias: 'tptdt',
};

/**
 * #4011 stage 2 (migration 545): the Member Notes, the description module again
 * over its own column. The wire map is `member_notes_translations`, keyed by
 * locale, each `{ member_notes }`.
 */
export const TRAINING_PLAN_TEMPLATE_MEMBER_NOTES: DescriptionTranslationConfig = {
  table: 'training_plan_template_member_notes_translations',
  entityColumn: 'training_plan_template_id',
  subqueryAlias: 'tptmn',
  column: 'member_notes',
  field: 'member_notes_translations',
};

/**
 * Every translation projection for a SELECT list: `display_name`,
 * `translations`, `display_description` and `description_translations`, and
 * since stage 2 `display_member_notes` and `member_notes_translations`.
 */
export function trainingPlanTemplateTextColumns(alias: string, locale: SupportedLocale): string {
  return [
    translatedNameExpr(TRAINING_PLAN_TEMPLATE_TRANSLATIONS, alias, locale, 'display_name'),
    translationsAggregateExpr(TRAINING_PLAN_TEMPLATE_TRANSLATIONS, alias, 'translations'),
    `${translatedDescriptionSql(TRAINING_PLAN_TEMPLATE_DESCRIPTIONS, alias, locale)} AS display_description`,
    `${descriptionTranslationsAggregateSql(TRAINING_PLAN_TEMPLATE_DESCRIPTIONS, alias)} AS description_translations`,
    `${translatedDescriptionSql(TRAINING_PLAN_TEMPLATE_MEMBER_NOTES, alias, locale)} AS display_member_notes`,
    `${descriptionTranslationsAggregateSql(TRAINING_PLAN_TEMPLATE_MEMBER_NOTES, alias)} AS member_notes_translations`,
  ].join(', ');
}

/** A name search matching the base name or any translation. Two placeholders: bind `%q%` twice. */
export function trainingPlanTemplateNameSearchSql(alias: string): string {
  return translatedNameSearchSql(TRAINING_PLAN_TEMPLATE_TRANSLATIONS, alias);
}

/** `{}` rather than `NULL` for a template with no translations, for every map. */
export function withTrainingPlanTemplateTranslations<T>(row: T): T {
  if (!row) return row;
  const named = normalizeDescriptionTranslationsField(normalizeTranslationsField(row as any) as any);
  return normalizeDescriptionTranslationsField(named, TRAINING_PLAN_TEMPLATE_MEMBER_NOTES) as T;
}

export interface TrainingPlanTemplateTranslationsInput {
  translations?: Record<string, string>;
  descriptionTranslations?: Record<string, Partial<DescriptionTranslation>>;
  /** Keyed by locale, each `{ member_notes }`. */
  memberNotesTranslations?: Record<string, Partial<DescriptionTranslation>>;
}

/**
 * The two maps a write accepted. A field the request does not mention is
 * `undefined` (the stored rows stay); an explicit `{}` clears them (#967).
 */
export function parseTrainingPlanTemplateTranslations(
  body: Record<string, unknown>,
): TrainingPlanTemplateTranslationsInput & { error?: string } {
  const out: TrainingPlanTemplateTranslationsInput = {};
  if (body && 'translations' in body) {
    const invalid = validateTranslationsPayload(body.translations, TRAINING_PLAN_TEMPLATE_TRANSLATIONS.maxNameLength);
    if (invalid) return { error: invalid.error };
    out.translations = (body.translations ?? {}) as Record<string, string>;
  }
  const desc = parseDescriptionTranslationsField(body ?? {});
  if (desc.error) return { error: desc.error };
  if (desc.descriptionTranslations) out.descriptionTranslations = desc.descriptionTranslations;
  const notes = parseDescriptionTranslationsField(body ?? {}, TRAINING_PLAN_TEMPLATE_MEMBER_NOTES);
  if (notes.error) return { error: notes.error };
  if (notes.descriptionTranslations) out.memberNotesTranslations = notes.descriptionTranslations;
  return out;
}

/** Write whatever the request mentioned, inside the caller's transaction. */
export async function writeTrainingPlanTemplateTranslations(
  runner: TranslationQueryRunner,
  templateId: number | string,
  input: TrainingPlanTemplateTranslationsInput,
): Promise<void> {
  if (input.translations) {
    await replaceTranslationsFor(TRAINING_PLAN_TEMPLATE_TRANSLATIONS, runner, templateId, input.translations);
  }
  if (input.descriptionTranslations) {
    await replaceDescriptionTranslationsFor(TRAINING_PLAN_TEMPLATE_DESCRIPTIONS, runner, templateId, input.descriptionTranslations);
  }
  if (input.memberNotesTranslations) {
    await replaceDescriptionTranslationsFor(TRAINING_PLAN_TEMPLATE_MEMBER_NOTES, runner, templateId, input.memberNotesTranslations);
  }
}

/** A copy (Duplicate, Clone, System import) carries every language of every field. */
export async function copyTrainingPlanTemplateTranslations(
  runner: TranslationQueryRunner,
  sourceId: number | string,
  targetId: number | string,
): Promise<void> {
  await copyTranslationsFor(TRAINING_PLAN_TEMPLATE_TRANSLATIONS, runner, sourceId, targetId);
  await copyDescriptionTranslationsBetween(
    TRAINING_PLAN_TEMPLATE_DESCRIPTIONS, TRAINING_PLAN_TEMPLATE_DESCRIPTIONS, runner, sourceId, targetId,
  );
  await copyDescriptionTranslationsBetween(
    TRAINING_PLAN_TEMPLATE_MEMBER_NOTES, TRAINING_PLAN_TEMPLATE_MEMBER_NOTES, runner, sourceId, targetId,
  );
}

/**
 * Resync with System: the base name and description moved onto the copy, so the
 * System template's translations replace the copy's.
 */
export async function syncTrainingPlanTemplateTranslationsFromBase(
  runner: TranslationQueryRunner,
  baseId: number | string,
  copyId: number | string,
): Promise<void> {
  await runner.query(`DELETE FROM ${TRAINING_PLAN_TEMPLATE_TRANSLATIONS.table} WHERE training_plan_template_id = ?`, [copyId]);
  await runner.query(`DELETE FROM ${TRAINING_PLAN_TEMPLATE_DESCRIPTIONS.table} WHERE training_plan_template_id = ?`, [copyId]);
  // #4011 stage 2: the Member Notes are not a resync field (#3333's rule), so the copy keeps its own.
  await copyTranslationsFor(TRAINING_PLAN_TEMPLATE_TRANSLATIONS, runner, baseId, copyId);
  await copyDescriptionTranslationsBetween(
    TRAINING_PLAN_TEMPLATE_DESCRIPTIONS, TRAINING_PLAN_TEMPLATE_DESCRIPTIONS, runner, baseId, copyId,
  );
}
