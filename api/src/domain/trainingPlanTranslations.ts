import { SupportedLocale } from '../infra/locale';
import { localizePlanTextsForMember } from './memberFacingPlanTexts';
import {
  TranslatedNameConfig,
  TranslationQueryRunner,
  normalizeTranslationsField,
  replaceTranslationsFor,
  translatedNameExpr,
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
import {
  TRAINING_PLAN_TEMPLATE_DESCRIPTIONS,
  TRAINING_PLAN_TEMPLATE_MEMBER_NOTES,
  TRAINING_PLAN_TEMPLATE_TRANSLATIONS,
} from './trainingPlanTemplateTranslations';

/**
 * An Assigned Training Plan's name, description and Member Notes in every
 * supported language (#4011 stage 3, migration 546).
 *
 * The plan is the member's copy of a Training Plan Template, so its
 * translations are the template's three junctions one table over —
 * `workoutTranslations.ts`' relation to the Workout Template ones: the plan's
 * own `name` / `description` / `member_notes` stay the base value and the
 * fallback, every other locale is a junction row, and every rule is the shared
 * one (`nameTranslations.ts`, `descriptionTranslations.ts`).
 */
export const TRAINING_PLAN_NAMES: TranslatedNameConfig = {
  table: 'training_plan_translations',
  entityColumn: 'training_plan_id',
  subqueryAlias: 'tpnt',
  // `member_training_plans.name` is VARCHAR(200) (migration 039).
  maxNameLength: 200,
};

export const TRAINING_PLAN_DESCRIPTIONS: DescriptionTranslationConfig = {
  table: 'training_plan_description_translations',
  entityColumn: 'training_plan_id',
  subqueryAlias: 'tpdt',
};

export const TRAINING_PLAN_MEMBER_NOTES: DescriptionTranslationConfig = {
  table: 'training_plan_member_notes_translations',
  entityColumn: 'training_plan_id',
  subqueryAlias: 'tpmn',
  column: 'member_notes',
  field: 'member_notes_translations',
};

/**
 * Every translation projection for a flat SELECT list of one `member_training_plans`
 * row: `display_name`, `translations`, `display_description`,
 * `description_translations`, `display_member_notes` and
 * `member_notes_translations`. The maps read `{}` rather than `NULL` when a plan
 * has none, so every reader of the plan tree (which answers its rows as they
 * come back) gets the contract without a normalizing step.
 */
export function trainingPlanTextColumns(alias: string, locale: SupportedLocale): string {
  const nameMap = translationsAggregateExpr(TRAINING_PLAN_NAMES, alias, 'x').replace(/ AS x$/, '');
  return [
    translatedNameExpr(TRAINING_PLAN_NAMES, alias, locale, 'display_name'),
    `COALESCE(${nameMap}, JSON_OBJECT()) AS translations`,
    `${translatedDescriptionSql(TRAINING_PLAN_DESCRIPTIONS, alias, locale)} AS display_description`,
    `COALESCE(${descriptionTranslationsAggregateSql(TRAINING_PLAN_DESCRIPTIONS, alias)}, JSON_OBJECT()) AS description_translations`,
    `${translatedDescriptionSql(TRAINING_PLAN_MEMBER_NOTES, alias, locale)} AS display_member_notes`,
    `COALESCE(${descriptionTranslationsAggregateSql(TRAINING_PLAN_MEMBER_NOTES, alias)}, JSON_OBJECT()) AS member_notes_translations`,
  ].join(', ');
}

/** `{}` rather than `NULL` (or a JSON string) for every map. */
export function withTrainingPlanTranslations<T>(row: T): T {
  if (!row) return row;
  const named = normalizeDescriptionTranslationsField(normalizeTranslationsField(row as any) as any);
  return normalizeDescriptionTranslationsField(named, TRAINING_PLAN_MEMBER_NOTES) as T;
}

/**
 * An Assigned Training Plan as the Members App reads it (#4011 stage 4): the
 * shared member-facing rule (`memberFacingPlanTexts.ts`).
 */
export const localizeTrainingPlanForMember = localizePlanTextsForMember;

export interface TrainingPlanTranslationsInput {
  translations?: Record<string, string>;
  descriptionTranslations?: Record<string, Partial<DescriptionTranslation>>;
  /** Keyed by locale, each `{ member_notes }`. */
  memberNotesTranslations?: Record<string, Partial<DescriptionTranslation>>;
}

/**
 * The three maps a write accepted. A field the request does not mention is
 * `undefined` (the stored rows stay); an explicit `{}` clears them (#967).
 */
export function parseTrainingPlanTranslations(
  body: Record<string, unknown>,
): TrainingPlanTranslationsInput & { error?: string } {
  const out: TrainingPlanTranslationsInput = {};
  if (body && 'translations' in body) {
    const invalid = validateTranslationsPayload(body.translations, TRAINING_PLAN_NAMES.maxNameLength);
    if (invalid) return { error: invalid.error };
    out.translations = (body.translations ?? {}) as Record<string, string>;
  }
  const desc = parseDescriptionTranslationsField(body ?? {});
  if (desc.error) return { error: desc.error };
  if (desc.descriptionTranslations) out.descriptionTranslations = desc.descriptionTranslations;
  const notes = parseDescriptionTranslationsField(body ?? {}, TRAINING_PLAN_MEMBER_NOTES);
  if (notes.error) return { error: notes.error };
  if (notes.descriptionTranslations) out.memberNotesTranslations = notes.descriptionTranslations;
  return out;
}

/** Write whatever the request mentioned, inside the caller's transaction. */
export async function writeTrainingPlanTranslations(
  runner: TranslationQueryRunner,
  planId: number | string,
  input: TrainingPlanTranslationsInput,
): Promise<void> {
  if (input.translations) {
    await replaceTranslationsFor(TRAINING_PLAN_NAMES, runner, planId, input.translations);
  }
  if (input.descriptionTranslations) {
    await replaceDescriptionTranslationsFor(TRAINING_PLAN_DESCRIPTIONS, runner, planId, input.descriptionTranslations);
  }
  if (input.memberNotesTranslations) {
    await replaceDescriptionTranslationsFor(TRAINING_PLAN_MEMBER_NOTES, runner, planId, input.memberNotesTranslations);
  }
}

/** Which fields a copy carries; all three when omitted. */
export interface TrainingPlanTranslationFields {
  names?: boolean;
  descriptions?: boolean;
  notes?: boolean;
}

/** Every locale of each chosen field moves to the target, replacing what it held. */
async function copyAll(
  runner: TranslationQueryRunner,
  from: { names: TranslatedNameConfig; descriptions: DescriptionTranslationConfig; notes: DescriptionTranslationConfig },
  sourceId: number | string,
  targetId: number | string,
  fields: TrainingPlanTranslationFields = {},
): Promise<void> {
  if (fields.names !== false) {
    await runner.query(
      `INSERT INTO ${TRAINING_PLAN_NAMES.table} (training_plan_id, locale, name)
        SELECT ?, locale, name FROM ${from.names.table} WHERE ${from.names.entityColumn} = ?
        ON DUPLICATE KEY UPDATE name = VALUES(name), modified_at = UTC_TIMESTAMP()`,
      [targetId, sourceId],
    );
  }
  if (fields.descriptions !== false) {
    await copyDescriptionTranslationsBetween(from.descriptions, TRAINING_PLAN_DESCRIPTIONS, runner, sourceId, targetId);
  }
  if (fields.notes !== false) {
    await copyDescriptionTranslationsBetween(from.notes, TRAINING_PLAN_MEMBER_NOTES, runner, sourceId, targetId);
  }
}

/**
 * Assignment: the plan created from a Training Plan Template takes every
 * language of its fields. A field the assignment gave a text of its own (a
 * custom name or description) is left out, since the template's translations
 * would then say something else in another language.
 */
export async function copyTrainingPlanTranslationsFromTemplate(
  runner: TranslationQueryRunner,
  templateId: number | string,
  planId: number | string,
  fields?: TrainingPlanTranslationFields,
): Promise<void> {
  await copyAll(runner, {
    names: TRAINING_PLAN_TEMPLATE_TRANSLATIONS,
    descriptions: TRAINING_PLAN_TEMPLATE_DESCRIPTIONS,
    notes: TRAINING_PLAN_TEMPLATE_MEMBER_NOTES,
  }, templateId, planId, fields);
}

/** A Duplicate or a new version's Draft: the copy takes every language of the source plan. */
export async function copyTrainingPlanTranslations(
  runner: TranslationQueryRunner,
  sourcePlanId: number | string,
  targetPlanId: number | string,
): Promise<void> {
  await copyAll(runner, {
    names: TRAINING_PLAN_NAMES,
    descriptions: TRAINING_PLAN_DESCRIPTIONS,
    notes: TRAINING_PLAN_MEMBER_NOTES,
  }, sourcePlanId, targetPlanId);
}

/**
 * #3870's metadata-only edit: the Draft's texts are written onto the plan it
 * was opened from, so its translations replace the plan's.
 */
export async function replaceTrainingPlanTranslationsFrom(
  runner: TranslationQueryRunner,
  sourcePlanId: number | string,
  targetPlanId: number | string,
): Promise<void> {
  for (const table of [TRAINING_PLAN_NAMES.table, TRAINING_PLAN_DESCRIPTIONS.table, TRAINING_PLAN_MEMBER_NOTES.table]) {
    await runner.query(`DELETE FROM ${table} WHERE training_plan_id = ?`, [targetPlanId]);
  }
  await copyTrainingPlanTranslations(runner, sourcePlanId, targetPlanId);
}
