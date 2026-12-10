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

  it('draws the shared StatusToggle in Edit mode and on the read-only expanded card, never both', () => {
    expect(page).toContain("import { StatusToggle } from '@/components/StatusToggle';");
    expect(page).toContain('{statusToggle}');
    expect(page).toContain("{!editing && <div style={{ padding: '12px 20px 0' }}>{statusToggle}</div>}");
  });

  it('sets the draft while editing and otherwise persists a status-only PUT', () => {
    expect(page).toContain('if (editing) onEditFormChange({ ...editForm, status: next });');
    expect(page).toContain("apiFetch(`/nutrition-plan-templates/${id}`, { method: 'PUT', body: JSON.stringify({ status: next }) })");
    expect(page).toContain('onStatusChange={(next) => persistStatus(row.id, next)}');
  });

  it('offers the three statuses and no Edit-form Status dropdown remains', () => {
    expect(page).toContain("const STATUSES = ['active', 'inactive', 'draft'] as const;");
    expect(page).not.toMatch(/value=\{editForm\.status\}/);
  });

  it('respects write permission', () => {
    expect(page).toContain('disabled={!canWrite || statusSaving || (editing && editSaving)}');
    expect(page).toContain('readOnlyTitle={readOnlyTitle}');
  });
});

describe('#4257 Base Nutrition Plan Templates — Status is the top-right toggle', () => {
  const page = source('cordel/nutrition-plan-templates/page.tsx');

  it('draws the shared StatusToggle on the expanded card and persists a status-only PUT', () => {
    expect(page).toContain("import { StatusToggle } from '@/components/StatusToggle';");
    expect(page).toContain('onChange={(next) => persistStatus(tpl.id, next)}');
    expect(page).toContain("apiFetch(`${API_BASE}/${id}`, { method: 'PUT', body: JSON.stringify({ status: next }) })");
  });

  it('keeps the Status field in the create form only, never in the Edit modal', () => {
    expect(page).toContain('{formFields(form, setForm, true)}');
    expect(page).toContain('{formFields(editForm, setEditForm, false)}');
  });
});
