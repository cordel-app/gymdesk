import { Tx } from '../infra/db';
import {
  canonicalRows, canonicalTranslations, NUTRITION_CONTENT_COLUMNS, TRAINING_CONTENT_COLUMNS,
} from '../domain/assignedPlanContent';
import { baseTrainingPlanName } from '../domain/trainingPlanVersioning';

/**
 * #3870: the I/O half of `domain/assignedPlanContent.ts` — loads a plan's content tree in the
 * canonical shape the comparison reads. Run inside the activation transaction, so the draft
 * and its source are read as that transaction sees them.
 */

type Exec = Pick<Tx, 'query'>;

/** #4731: a removed workout, block or exercise (soft-deleted) is not content: removing one is a content change. */
export async function loadTrainingPlanContent(exec: Exec, planId: number | string): Promise<unknown> {
  const { rows: workouts } = await exec.query('SELECT * FROM workouts WHERE training_plan_id = ? AND deleted_at IS NULL', [planId]);
  const tree: unknown[] = [];
  for (const w of canonicalRows(workouts, TRAINING_CONTENT_COLUMNS.workouts)) {
    const { rows: names } = await exec.query('SELECT * FROM workout_translations WHERE workout_id = ?', [w.row.id]);
    const { rows: descriptions } = await exec.query('SELECT * FROM workout_description_translations WHERE workout_id = ?', [w.row.id]);
    const { rows: blocks } = await exec.query('SELECT * FROM workout_blocks WHERE workout_id = ? AND deleted_at IS NULL', [w.row.id]);
    const blockTree: unknown[] = [];
    for (const b of canonicalRows(blocks, TRAINING_CONTENT_COLUMNS.blocks)) {
      const { rows: exercises } = await exec.query('SELECT * FROM workout_exercises WHERE workout_block_id = ? AND deleted_at IS NULL', [b.row.id]);
      blockTree.push([b.values, canonicalRows(exercises, TRAINING_CONTENT_COLUMNS.exercises).map((e) => e.values)]);
    }
    tree.push([w.values, canonicalTranslations(names), canonicalTranslations(descriptions), blockTree]);
  }
  return tree;
}

export async function loadNutritionPlanContent(exec: Exec, planId: number | string): Promise<unknown> {
  const { rows: days } = await exec.query('SELECT * FROM member_nutrition_plan_days WHERE member_nutrition_plan_id = ?', [planId]);
  const dayTree: unknown[] = [];
  for (const d of canonicalRows(days, NUTRITION_CONTENT_COLUMNS.days)) {
    const { rows: meals } = await exec.query('SELECT * FROM member_nutrition_plan_meals WHERE member_nutrition_plan_day_id = ?', [d.row.id]);
    const mealTree: unknown[] = [];
    for (const m of canonicalRows(meals, NUTRITION_CONTENT_COLUMNS.meals)) {
      const { rows: items } = await exec.query('SELECT * FROM member_nutrition_plan_meal_items WHERE meal_id = ?', [m.row.id]);
      mealTree.push([m.values, canonicalRows(items, NUTRITION_CONTENT_COLUMNS.items).map((i) => i.values)]);
    }
    dayTree.push([d.values, mealTree]);
  }
  const { rows: restrictions } = await exec.query('SELECT * FROM member_nutrition_plan_restrictions WHERE member_nutrition_plan_id = ?', [planId]);
  // #4699: held on the plan row, but it is content: changing it is a new version, not metadata.
  const { rows: plan } = await exec.query('SELECT restrictions_frequency FROM member_nutrition_plans WHERE id = ?', [planId]);
  const { rows: goals } = await exec.query('SELECT * FROM member_nutrition_plan_goals WHERE member_nutrition_plan_id = ?', [planId]);
  return [
    dayTree,
    canonicalRows(restrictions, NUTRITION_CONTENT_COLUMNS.restrictions).map((r) => r.values),
    canonicalRows(goals, NUTRITION_CONTENT_COLUMNS.goals).map((g) => g.values),
    plan[0]?.restrictions_frequency ?? null,
  ];
}

const NUTRITION_PLAN_TEXT_TRANSLATION_TABLES = [
  'member_nutrition_plan_translations',
  'member_nutrition_plan_description_translations',
  'member_nutrition_plan_member_notes_translations',
] as const;

/**
 * #4665: a plan's own texts — name, description and member notes, in the base language and in
 * every translation — in a canonical shape, so a version Draft can be compared with its source.
 */
export async function loadNutritionPlanTexts(exec: Exec, planId: number | string): Promise<unknown> {
  const { rows } = await exec.query(
    'SELECT name, description, member_notes FROM member_nutrition_plans WHERE id = ?', [planId]);
  const base = rows[0] ? [rows[0].name ?? null, rows[0].description ?? null, rows[0].member_notes ?? null] : null;
  const translations: unknown[] = [];
  for (const table of NUTRITION_PLAN_TEXT_TRANSLATION_TABLES) {
    const { rows: tr } = await exec.query(`SELECT * FROM ${table} WHERE member_nutrition_plan_id = ?`, [planId]);
    translations.push(canonicalTranslations(tr.map(({ member_nutrition_plan_id: _plan, ...rest }: any) => rest)));
  }
  return [base, translations];
}

const TRAINING_PLAN_TEXT_TRANSLATION_TABLES = [
  'training_plan_translations',
  'training_plan_description_translations',
  'training_plan_member_notes_translations',
] as const;

/**
 * #4666: a Training Plan's own texts — name, description and member notes, in the base language
 * and in every translation — in a canonical shape, so a version Draft can be compared with its
 * source. The name is read without its version suffix (`baseTrainingPlanName()`), because the
 * Draft is created with the source's base name.
 */
export async function loadTrainingPlanTexts(exec: Exec, planId: number | string): Promise<unknown> {
  const { rows } = await exec.query(
    'SELECT name, description, member_notes FROM member_training_plans WHERE id = ?', [planId]);
  const base = rows[0]
    ? [baseTrainingPlanName(String(rows[0].name ?? '')), rows[0].description ?? null, rows[0].member_notes ?? null]
    : null;
  const translations: unknown[] = [];
  for (const table of TRAINING_PLAN_TEXT_TRANSLATION_TABLES) {
    const { rows: tr } = await exec.query(`SELECT * FROM ${table} WHERE training_plan_id = ?`, [planId]);
    translations.push(canonicalTranslations(tr.map(({ training_plan_id: _plan, ...rest }: any) => rest)));
  }
  return [base, translations];
}
