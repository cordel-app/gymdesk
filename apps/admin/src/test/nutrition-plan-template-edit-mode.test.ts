import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// #3482: a Nutrition Plan Template's content is editable in Edit mode only, and
// Cancel discards the whole edit session through the server's checkpoint.
const DIR = join(__dirname, '..', 'app', '[locale]', 'nutrition', 'nutrition-plan-templates');
const page = readFileSync(join(DIR, 'page.tsx'), 'utf-8');
const tree = readFileSync(join(DIR, 'NutritionPlanTree.tsx'), 'utf-8');
// #4433: the row (and its plan tree) is shared with Cordel's Base list.
const rows = readFileSync(join(DIR, 'NutritionPlanTemplateRows.tsx'), 'utf-8');

describe('Nutrition Plan Template edit mode (#3482)', () => {
  it('renders the plan tree read-only outside Edit mode', () => {
    expect(rows).toContain('canWrite={canWrite && editing}');
    expect(page).toContain('<NutritionPlanTemplateRow');
  });

  it('opens, cancels and closes an edit session on the server', () => {
    expect(page).toContain('/edit-session`, { method: \'POST\' }');
    expect(page).toContain('/edit-session/cancel`, { method: \'POST\' }');
    expect(page).toContain('/edit-session`, { method: \'DELETE\' }');
  });

  it('does not push the Add buttons to the far edge: one shared row beside the picker (#4699)', () => {
    const picker = readFileSync(join(__dirname, '..', 'components', 'CataloguePicker.tsx'), 'utf-8');
    expect(picker).toContain("flex: '0 1 320px'");
    expect(tree.match(/<CatalogueAddRow/g)).toHaveLength(3);
    for (const key of ['tree_add_meal', 'tree_add_restriction', 'tree_add_goal']) {
      expect(tree).toContain(`label={t('nutrition_plan_templates.${key}')}`);
    }
  });
});
