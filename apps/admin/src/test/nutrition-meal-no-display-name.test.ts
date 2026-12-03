import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const tree = readFileSync(
  join(__dirname, '../app/[locale]/nutrition/nutrition-plan-templates/NutritionPlanTree.tsx'),
  'utf8',
);

describe('meal sections have no Display Name field (#1785)', () => {
  it('offers no Display Name input and never submits one', () => {
    expect(tree).not.toMatch(/tree_label_display_name/);
    expect(tree).not.toMatch(/displayNameVal/);
  });
  it('titles a meal by its Base Meal alone, with no legacy fallback (#3841)', () => {
    expect(tree).toMatch(/function mealLabel\(meal: HierMeal\): string \{\s*return meal\.meal_name;\s*\}/);
    expect(tree).not.toMatch(/meal\.meal_type|meal\.display_name/);
    expect(tree).toContain('{mealLabel(meal)}');
  });
});
