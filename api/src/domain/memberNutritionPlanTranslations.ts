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
  NUTRITION_PLAN_TEMPLATE_DESCRIPTIONS,
  NUTRITION_PLAN_TEMPLATE_MEMBER_NOTES,
  NUTRITION_PLAN_TEMPLATE_TRANSLATIONS,
} from './nutritionPlanTemplateTranslations';

/**
 * An Assigned Nutrition Plan's name, description and Member Notes in every
 * supported language (#4014 stage 2, migration 548).
 *
 * The plan is the member's copy of a Nutrition Plan Template, so its
 * translations are the template's three junctions one table over —
 * `trainingPlanTranslations.ts`' relation to the Training Plan Template ones
 * (#4011 stage 3): the plan's own `name` / `description` / `member_notes` stay
 * the base value and the fallback, every other locale is a junction row, and
 * every rule is the shared one (`nameTranslations.ts`, `descriptionTranslations.ts`).
 */
export const MEMBER_NUTRITION_PLAN_NAMES: TranslatedNameConfig = {
  table: 'member_nutrition_plan_translations',
  entityColumn: 'member_nutrition_plan_id',
  subqueryAlias: 'mnpnt',
  // `member_nutrition_plans.name` is VARCHAR(255) (migration 105).
  maxNameLength: 255,
};

export const MEMBER_NUTRITION_PLAN_DESCRIPTIONS: DescriptionTranslationConfig = {
  table: 'member_nutrition_plan_description_translations',
  entityColumn: 'member_nutrition_plan_id',
  subqueryAlias: 'mnpdt',
};

export const MEMBER_NUTRITION_PLAN_MEMBER_NOTES: DescriptionTranslationConfig = {
  table: 'member_nutrition_plan_member_notes_translations',
  entityColumn: 'member_nutrition_plan_id',
  subqueryAlias: 'mnpmn',
  column: 'member_notes',
  field: 'member_notes_translations',
};

/**
 * Every translation projection for a flat SELECT list of one
 * `member_nutrition_plans` row: `display_name`, `translations`,
 * `display_description`, `description_translations`, `display_member_notes`
 * and `member_notes_translations`. The maps read `{}` rather than `NULL` when a
 * plan has none, so every reader gets the contract without a normalizing step.
 */
export function memberNutritionPlanTextColumns(alias: string, locale: SupportedLocale): string {
  const nameMap = translationsAggregateExpr(MEMBER_NUTRITION_PLAN_NAMES, alias, 'x').replace(/ AS x$/, '');
  return [
    translatedNameExpr(MEMBER_NUTRITION_PLAN_NAMES, alias, locale, 'display_name'),
    `COALESCE(${nameMap}, JSON_OBJECT()) AS translations`,
    `${translatedDescriptionSql(MEMBER_NUTRITION_PLAN_DESCRIPTIONS, alias, locale)} AS display_description`,
    `COALESCE(${descriptionTranslationsAggregateSql(MEMBER_NUTRITION_PLAN_DESCRIPTIONS, alias)}, JSON_OBJECT()) AS description_translations`,
    `${translatedDescriptionSql(MEMBER_NUTRITION_PLAN_MEMBER_NOTES, alias, locale)} AS display_member_notes`,
    `COALESCE(${descriptionTranslationsAggregateSql(MEMBER_NUTRITION_PLAN_MEMBER_NOTES, alias)}, JSON_OBJECT()) AS member_notes_translations`,
  ].join(', ');
}

/** `{}` rather than `NULL` (or a JSON string) for every map. */
export function withMemberNutritionPlanTranslations<T>(row: T): T {
  if (!row) return row;
  const named = normalizeDescriptionTranslationsField(normalizeTranslationsField(row as any) as any);
  return normalizeDescriptionTranslationsField(named, MEMBER_NUTRITION_PLAN_MEMBER_NOTES) as T;
}

/**
 * An Assigned Nutrition Plan as the Members App reads it (#4014 stage 3): its
 * `name`, `description` and `member_notes` localized (member's language →
 * English → first stored translation) under the fields' own names, the maps and
 * `display_*` fields dropped — the rule Assigned Training Plans use.
 */
export const localizeMemberNutritionPlanForMember = localizePlanTextsForMember;

export interface MemberNutritionPlanTranslationsInput {
  translations?: Record<string, string>;
  descriptionTranslations?: Record<string, Partial<DescriptionTranslation>>;
  /** Keyed by locale, each `{ member_notes }`. */
  memberNotesTranslations?: Record<string, Partial<DescriptionTranslation>>;
}

/**
 * The three maps a write accepted. A field the request does not mention is
 * `undefined` (the stored rows stay); an explicit `{}` clears them (#967).
 */
export function parseMemberNutritionPlanTranslations(
  body: Record<string, unknown>,
): MemberNutritionPlanTranslationsInput & { error?: string } {
  const out: MemberNutritionPlanTranslationsInput = {};
  if (body && 'translations' in body) {
    const invalid = validateTranslationsPayload(body.translations, MEMBER_NUTRITION_PLAN_NAMES.maxNameLength);
    if (invalid) return { error: invalid.error };
    out.translations = (body.translations ?? {}) as Record<string, string>;
  }
  const desc = parseDescriptionTranslationsField(body ?? {});
  if (desc.error) return { error: desc.error };
  if (desc.descriptionTranslations) out.descriptionTranslations = desc.descriptionTranslations;
  const notes = parseDescriptionTranslationsField(body ?? {}, MEMBER_NUTRITION_PLAN_MEMBER_NOTES);
  if (notes.error) return { error: notes.error };
  if (notes.descriptionTranslations) out.memberNotesTranslations = notes.descriptionTranslations;
  return out;
}

/** Write whatever the request mentioned, inside the caller's transaction. */
export async function writeMemberNutritionPlanTranslations(
  runner: TranslationQueryRunner,
  planId: number | string,
  input: MemberNutritionPlanTranslationsInput,
): Promise<void> {
  if (input.translations) {
    await replaceTranslationsFor(MEMBER_NUTRITION_PLAN_NAMES, runner, planId, input.translations);
  }
  if (input.descriptionTranslations) {
    await replaceDescriptionTranslationsFor(MEMBER_NUTRITION_PLAN_DESCRIPTIONS, runner, planId, input.descriptionTranslations);
  }
  if (input.memberNotesTranslations) {
    await replaceDescriptionTranslationsFor(MEMBER_NUTRITION_PLAN_MEMBER_NOTES, runner, planId, input.memberNotesTranslations);
  }
}

/** Which fields a copy carries; all three when omitted. */
export interface NutritionPlanTranslationFields {
  names?: boolean;
  descriptions?: boolean;
  notes?: boolean;
}

interface TextConfigs {
  names: TranslatedNameConfig;
  descriptions: DescriptionTranslationConfig;
  notes: DescriptionTranslationConfig;
}

const PLAN: TextConfigs = {
  names: MEMBER_NUTRITION_PLAN_NAMES,
  descriptions: MEMBER_NUTRITION_PLAN_DESCRIPTIONS,
  notes: MEMBER_NUTRITION_PLAN_MEMBER_NOTES,
};

const TEMPLATE: TextConfigs = {
  names: NUTRITION_PLAN_TEMPLATE_TRANSLATIONS,
  descriptions: NUTRITION_PLAN_TEMPLATE_DESCRIPTIONS,
  notes: NUTRITION_PLAN_TEMPLATE_MEMBER_NOTES,
};

/** Every locale of each chosen field moves from one entity's junctions to another's, replacing what it held. */
async function copyAll(
  runner: TranslationQueryRunner,
  from: TextConfigs,
  to: TextConfigs,
  sourceId: number | string,
  targetId: number | string,
  fields: NutritionPlanTranslationFields = {},
): Promise<void> {
  if (fields.names !== false) {
    await runner.query(
      `INSERT INTO ${to.names.table} (${to.names.entityColumn}, locale, name)
        SELECT ?, locale, name FROM ${from.names.table} WHERE ${from.names.entityColumn} = ?
        ON DUPLICATE KEY UPDATE name = VALUES(name), modified_at = UTC_TIMESTAMP()`,
      [targetId, sourceId],
    );
  }
  if (fields.descriptions !== false) {
    await copyDescriptionTranslationsBetween(from.descriptions, to.descriptions, runner, sourceId, targetId);
  }
  if (fields.notes !== false) {
    await copyDescriptionTranslationsBetween(from.notes, to.notes, runner, sourceId, targetId);
  }
}

/**
 * Assignment: the plan created from a Nutrition Plan Template takes every
 * language of its fields. A field the assignment gave a text of its own (a
 * custom name, description or member notes) is left out, since the template's
 * translations would then say something else in another language.
 */
export async function copyMemberNutritionPlanTranslationsFromTemplate(
  runner: TranslationQueryRunner,
  templateId: number | string,
  planId: number | string,
  fields?: NutritionPlanTranslationFields,
): Promise<void> {
  await copyAll(runner, TEMPLATE, PLAN, templateId, planId, fields);
}

/** A Duplicate or a new version's Draft: the copy takes every language of the source plan. */
export async function copyMemberNutritionPlanTranslations(
  runner: TranslationQueryRunner,
  sourcePlanId: number | string,
  targetPlanId: number | string,
): Promise<void> {
  await copyAll(runner, PLAN, PLAN, sourcePlanId, targetPlanId);
}

/**
 * #3484 Convert to Template: the working copy takes every language of the
 * plan's texts (a name the conversion had to suffix to keep it unique is left
 * out, as on assignment).
 */
export async function copyMemberNutritionPlanTranslationsToTemplate(
  runner: TranslationQueryRunner,
  planId: number | string,
  templateId: number | string,
  fields?: NutritionPlanTranslationFields,
): Promise<void> {
  await copyAll(runner, PLAN, TEMPLATE, planId, templateId, fields);
}

/**
 * #3870's metadata-only edit: the Draft's texts are written onto the plan it
 * was opened from, so its translations replace the plan's.
 */
export async function replaceMemberNutritionPlanTranslationsFrom(
  runner: TranslationQueryRunner,
  sourcePlanId: number | string,
  targetPlanId: number | string,
): Promise<void> {
  for (const config of [PLAN.names, PLAN.descriptions, PLAN.notes]) {
    await runner.query(`DELETE FROM ${config.table} WHERE ${config.entityColumn} = ?`, [targetPlanId]);
  }
  await copyMemberNutritionPlanTranslations(runner, sourcePlanId, targetPlanId);
}
