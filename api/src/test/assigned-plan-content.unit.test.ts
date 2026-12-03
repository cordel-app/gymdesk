import { readFileSync } from 'fs';
import { join } from 'path';
import { describe, expect, it } from 'vitest';
import {
  canonicalRows, canonicalTranslations, NUTRITION_CONTENT_COLUMNS, sameAssignedPlanContent, TRAINING_CONTENT_COLUMNS,
} from '../domain/assignedPlanContent';

describe('assigned plan content comparison (#3870)', () => {
  const cols = ['name', 'quantity'];

  it('ignores ids, links and gaps in the position numbering', () => {
    const a = canonicalRows([{ id: 1, plan_id: 5, position: 0, name: 'A', quantity: '1.50' }, { id: 2, plan_id: 5, position: 1, name: 'B', quantity: null }], cols);
    const b = canonicalRows([{ id: 9, plan_id: 7, position: 3, name: 'B', quantity: undefined }, { id: 8, plan_id: 7, position: 0, name: 'A', quantity: 1.5 }], cols);
    expect(sameAssignedPlanContent(a.map((r) => r.values), b.map((r) => r.values))).toBe(true);
  });

  it('treats a changed value, a reorder, an added or a removed row as a content change', () => {
    const base = canonicalRows([{ id: 1, position: 0, name: 'A', quantity: 1 }, { id: 2, position: 1, name: 'B', quantity: 2 }], cols).map((r) => r.values);
    const changed = canonicalRows([{ id: 1, position: 0, name: 'A', quantity: 3 }, { id: 2, position: 1, name: 'B', quantity: 2 }], cols).map((r) => r.values);
    const reordered = canonicalRows([{ id: 1, position: 1, name: 'A', quantity: 1 }, { id: 2, position: 0, name: 'B', quantity: 2 }], cols).map((r) => r.values);
    const added = canonicalRows([{ id: 1, position: 0, name: 'A', quantity: 1 }, { id: 2, position: 1, name: 'B', quantity: 2 }, { id: 3, position: 2, name: 'C', quantity: 1 }], cols).map((r) => r.values);
    for (const other of [changed, reordered, added, base.slice(0, 1)]) expect(sameAssignedPlanContent(base, other)).toBe(false);
  });

  it('compares translations by their text only', () => {
    expect(sameAssignedPlanContent(
      canonicalTranslations([{ id: 1, workout_id: 4, locale: 'es', name: 'Día' }]),
      canonicalTranslations([{ id: 7, workout_id: 9, locale: 'es', name: 'Día' }]),
    )).toBe(true);
    expect(sameAssignedPlanContent(
      canonicalTranslations([{ id: 1, workout_id: 4, locale: 'es', name: 'Día' }]),
      canonicalTranslations([{ id: 7, workout_id: 9, locale: 'es', name: 'Día 2' }]),
    )).toBe(false);
  });

  /**
   * The comparison reads only the declared columns, so every column a version Draft copies must be
   * declared: an undeclared one would let an edit of it alone be published in place and lost.
   */
  function copiedColumns(file: string, table: string): string[] {
    const src = readFileSync(join(__dirname, '..', 'api', file), 'utf8');
    const m = src.match(new RegExp(`INSERT INTO ${table}\\s*\\(([^)]*)\\)`));
    if (!m) throw new Error(`no INSERT INTO ${table} in ${file}`);
    return m[1].split(',').map((c) => c.trim()).filter(Boolean);
  }
  const NOT_CONTENT = new Set(['gym_id', 'position', 'modified_by_membership_id', 'training_plan_id', 'workout_id',
    'workout_block_id', 'member_nutrition_plan_id', 'member_nutrition_plan_day_id', 'meal_id']);

  it.each([
    ['training-plans.ts', 'workouts', TRAINING_CONTENT_COLUMNS.workouts],
    ['training-plans.ts', 'workout_blocks', TRAINING_CONTENT_COLUMNS.blocks],
    ['training-plans.ts', 'workout_exercises', TRAINING_CONTENT_COLUMNS.exercises],
    ['member-nutrition-plans.ts', 'member_nutrition_plan_days', NUTRITION_CONTENT_COLUMNS.days],
    ['member-nutrition-plans.ts', 'member_nutrition_plan_meals', NUTRITION_CONTENT_COLUMNS.meals],
    ['member-nutrition-plans.ts', 'member_nutrition_plan_meal_items', NUTRITION_CONTENT_COLUMNS.items],
    ['member-nutrition-plans.ts', 'member_nutrition_plan_restrictions', NUTRITION_CONTENT_COLUMNS.restrictions],
    ['member-nutrition-plans.ts', 'member_nutrition_plan_goals', NUTRITION_CONTENT_COLUMNS.goals],
  ])('%s copies no %s column the comparison does not declare', (file, table, declared) => {
    const missing = copiedColumns(file, table).filter((c) => !NOT_CONTENT.has(c) && !(declared as readonly string[]).includes(c));
    expect(missing).toEqual([]);
  });
});
