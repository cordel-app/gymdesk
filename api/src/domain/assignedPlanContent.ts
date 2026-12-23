/**
 * #3870: whether an edit of an Assigned Training or Nutrition Plan changed what the plan
 * prescribes, or only its metadata (name, description, notes). Pure — the loaders are
 * api/src/api/assigned-plan-content.ts and the one caller is each plan type's activation
 * (`activateDraftTrainingPlanTx()`, `activateDraftNutritionPlanTx()`).
 *
 * A plan's **content** is its tree: a Training Plan's workouts (with their translations),
 * blocks and exercises; a Nutrition Plan's days, meals, meal items, restrictions and goals.
 * Each row is reduced to the columns declared here and ordered by position, so ids, the
 * plan/parent links, audit columns and gaps in the position numbering never count as a
 * change, while a reorder does. Everything a row carries beyond those columns is not
 * compared, so a column added to a content table later must be declared here too or an
 * edit of it alone would be published in place (`assigned-plan-content.unit.test.ts`).
 */

export const TRAINING_CONTENT_COLUMNS = {
  workouts: ['name', 'description', 'scheduled_weekday', 'numbered_day'],
  blocks: ['name', 'description', 'type', 'rounds', 'duration_seconds', 'work_seconds', 'rest_seconds', 'is_optional', 'notes', 'result_unit'],
  exercises: ['exercise_id', 'base_exercise_id', 'min_reps', 'max_reps', 'sets', 'rest_seconds', 'tempo', 'notes', 'result_type_id', 'target_value', 'min_value', 'max_value', 'unit'],
} as const;

export const NUTRITION_CONTENT_COLUMNS = {
  days: ['weekday'],
  meals: ['base_meal_id', 'notes'],
  items: ['nutrition_library_item_id', 'base_nutrition_library_item_id', 'component_type', 'quantity', 'unit'],
  restrictions: ['nutrition_library_item_id', 'base_nutrition_library_item_id', 'applies_all_days'],
  goals: ['item_name', 'quantity', 'unit', 'frequency', 'applies_all_days', 'nutrition_library_item_id', 'base_nutrition_library_item_id'],
} as const;

/** A comparable value: numbers and decimal strings compare by value, null and undefined alike. */
function canonicalValue(value: unknown): unknown {
  if (value === undefined || value === null) return null;
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (typeof value === 'number') return value;
  if (typeof value === 'string' && /^-?\d+(\.\d+)?$/.test(value.trim())) return Number(value);
  if (value instanceof Date) return value.toISOString();
  return value;
}

function positionOf(row: Record<string, unknown>): number {
  const p = Number(row.position);
  return Number.isFinite(p) ? p : 0;
}

/** Rows in plan order (position, then id), each reduced to its declared columns. */
export function canonicalRows<T extends Record<string, unknown>>(
  rows: readonly T[], columns: readonly string[],
): { row: T; values: unknown[] }[] {
  return [...rows]
    .sort((a, b) => positionOf(a) - positionOf(b) || Number(a.id ?? 0) - Number(b.id ?? 0))
    .map((row) => ({ row, values: columns.map((c) => canonicalValue(row[c])) }));
}

/** A translation row (any table) reduced to its own text: no id, link or audit column. */
const TRANSLATION_IGNORED = new Set(['id', 'workout_id', 'gym_id', 'created_at', 'created_by', 'modified_at', 'modified_by', 'updated_at']);

export function canonicalTranslations(rows: readonly Record<string, unknown>[]): unknown[] {
  return rows
    .map((r) => Object.keys(r).filter((k) => !TRANSLATION_IGNORED.has(k)).sort()
      .map((k) => [k, canonicalValue(r[k])]))
    .map((pairs) => JSON.stringify(pairs))
    .sort();
}

/** True when two canonical content trees prescribe the same plan. */
export function sameAssignedPlanContent(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}
