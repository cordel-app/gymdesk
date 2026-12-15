import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

// #4257 stage 4 — Nutrition Plan Templates and Base Nutrition Plan Templates draw
// their Status as the expanded card's top-right StatusToggle instead of a dropdown
// in the edit form. Source scans (apps/admin has no component-test harness).

const APP = join(__dirname, '..', 'app', '[locale]');

function source(rel: string): string {
  return readFileSync(join(APP, rel), 'utf-8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
}

describe('#4257 Nutrition Plan Templates — Status is the top-right toggle', () => {
  const page = source('nutrition/nutrition-plan-templates/page.tsx');
  // #4433: the expanded card and its toggle are shared with the Base list.
  const rows = source('nutrition/nutrition-plan-templates/NutritionPlanTemplateRows.tsx');

  it('draws the shared StatusToggle in Edit mode and on the read-only expanded card, never both', () => {
    expect(rows).toContain("import { StatusToggle } from '@/components/StatusToggle';");
    expect(rows).toContain('{statusToggle}');
    expect(rows).toContain("{!editing && <div style={{ padding: '12px 20px 0' }}>{statusToggle}</div>}");
  });

  it('sets the draft while editing and otherwise persists a status-only PUT', () => {
    expect(rows).toContain('if (editing) onEditFormChange({ ...editForm, status: next });');
    expect(page).toContain("apiFetch(`/nutrition-plan-templates/${id}`, { method: 'PUT', body: JSON.stringify({ status: next }) })");
    expect(page).toContain('onStatusChange={(next) => persistStatus(row.id, next)}');
  });

  it('offers the three statuses and no Edit-form Status dropdown remains', () => {
    expect(page).toContain("const STATUSES = ['active', 'inactive', 'draft'] as const;");
    expect(rows).not.toMatch(/<select[^>]*value=\{editForm\.status\}/);
  });

  it('respects write permission', () => {
    expect(rows).toContain('disabled={!canWrite || statusSaving || (editing && editSaving)}');
    expect(page).toContain('readOnlyTitle={readOnlyTitle}');
  });
});

describe('#4257 Base Nutrition Plan Templates — Status is the top-right toggle', () => {
  const page = source('cordel/nutrition-plan-templates/page.tsx');

  it('draws the shared StatusToggle on the expanded card and persists a status-only PUT', () => {
    // #4433: through the gym list's own row.
    expect(page).toContain('<NutritionPlanTemplateRow');
    expect(page).toContain('onStatusChange={(next) => persistStatus(tpl.id, next)}');
    expect(page).toContain("apiFetch(`${API_BASE}/${id}`, { method: 'PUT', body: JSON.stringify({ status: next }) })");
  });

  it('keeps the Status field in the create card only, never in the inline Edit form (#4433)', () => {
    expect(page).toContain('<NutritionPlanTemplateNewCard');
    expect(page).not.toContain('CrudModal');
  });
});
