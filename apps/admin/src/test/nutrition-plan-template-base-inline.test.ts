import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// #4433: Cordel's Base Nutrition Plan Templates render the gym list's own rows
// and edit inline, never in a modal.
const APP = join(__dirname, '..', 'app', '[locale]');
const basePage = readFileSync(join(APP, 'cordel', 'nutrition-plan-templates', 'page.tsx'), 'utf-8');
const gymPage = readFileSync(join(APP, 'nutrition', 'nutrition-plan-templates', 'page.tsx'), 'utf-8');
const rows = readFileSync(join(APP, 'nutrition', 'nutrition-plan-templates', 'NutritionPlanTemplateRows.tsx'), 'utf-8');

describe('Base Nutrition Plan Templates use the gym list rendering (#4433)', () => {
  it('both pages render the one shared list, row and create card', () => {
    for (const src of [basePage, gymPage]) {
      expect(src).toContain("/NutritionPlanTemplateRows'");
      expect(src).toContain('<NutritionPlanTemplateListFrame');
      expect(src).toContain('<NutritionPlanTemplateRow');
      expect(src).toContain('<NutritionPlanTemplateNewCard');
    }
  });

  it('the Base page opens no modal to create or edit', () => {
    expect(basePage).not.toContain('CrudModal');
    expect(basePage).not.toContain('base_modal_add');
    expect(basePage).not.toContain('base_modal_edit');
  });

  it('the Base page keeps its own endpoint for the tree and its own status order', () => {
    expect(basePage).toContain("const API_BASE = '/platform/nutrition-plan-templates'");
    expect(basePage).toContain('treeApiBase={API_BASE}');
    expect(basePage).toContain("const BASE_STATUSES = ['draft', 'active', 'inactive'] as const");
    expect(basePage).toContain('scope="base"');
  });

  it('the shared row keeps the Base fields: Name, Description, Member Notes and Days', () => {
    expect(rows).toContain('<WorkoutTemplateTextFields');
    expect(rows).toContain('<MemberNotesField');
    expect(rows).toContain('<NumDaysField');
    expect(rows).toContain('apiBase={treeApiBase}');
  });

  it('only the gym page opens an edit session (the Base list has none)', () => {
    expect(gymPage).toContain('/edit-session');
    expect(basePage).not.toContain('/edit-session');
  });
});
