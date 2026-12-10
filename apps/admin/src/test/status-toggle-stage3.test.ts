import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

// #4257 stage 3 — Workout Templates, Base Workout Templates, Training Plan
// Templates and Base Training Plan Templates draw their Status as the expanded
// card's top-right StatusToggle instead of a dropdown in the Edit form and a
// read-only Status row. Source scans (apps/admin has no component-test harness).

const APP = join(__dirname, '..', 'app', '[locale]');

function source(rel: string): string {
  return readFileSync(join(APP, rel), 'utf-8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
}

describe.each([
  ['Workout Templates', 'workout-templates/page.tsx', 'wt', "apiFetch(`/workout-templates/${wt.id}`, { method: 'PUT', body: JSON.stringify({ status: next }) })"],
  ['Base Workout Templates', 'cordel/workout-templates/page.tsx', 'tpl', "apiFetch(`${API_BASE}/${tpl.id}`, { method: 'PUT', body: JSON.stringify({ status: next }) })"],
])('#4257 %s — Status is the top-right toggle', (_name, file, v, put) => {
  const page = source(file);

  it('draws the shared StatusToggle at the top of both halves of the expanded card', () => {
    expect(page).toContain("import { StatusToggle } from '@/components/StatusToggle';");
    expect(page.split(`{renderStatusToggle(${v})}`).length - 1).toBe(2);
  });

  it('sets the draft in Edit mode and persists a status-only PUT on the read-only card', () => {
    expect(page).toContain(`if (editingId === ${v}.id) { setEditForm((f) => ({ ...f, status: next })); return; }`);
    expect(page).toContain(put);
  });

  it('has no Status dropdown and no read-only Status row any more', () => {
    expect(page).not.toMatch(/<select[^>]*value=\{editForm\.status\}/);
    expect(page).not.toContain(`<CardDetailRow label={t('label_status')} value={tStatus(${v}.status)} />`);
  });

  it('still sends the status with the card\'s Save', () => {
    expect(page).toMatch(/status: (editForm|f)\.status/);
  });
});

describe('#4257 Training Plan Templates (gym and Base) — the shared card carries the toggle', () => {
  const card = source('training-plan-templates/TemplateEditorRow.tsx');
  const gym = source('training-plan-templates/page.tsx');
  const base = source('cordel/training-plan-templates/page.tsx');

  it('draws StatusToggle in Edit mode and on the read-only expanded card, never both', () => {
    expect(card).toContain("import { StatusToggle } from '@/components/StatusToggle';");
    expect(card).toContain('{statusToggle}');
    expect(card).toContain('{!editing && <div style={{ padding: \'0 20px\' }}>{statusToggle}</div>}');
  });

  it('offers the three statuses the dropdown offered, and no dropdown remains', () => {
    expect(card).toContain("const TEMPLATE_STATUSES = ['active', 'inactive', 'draft'] as const;");
    expect(card).not.toMatch(/value=\{editForm\.status\}/);
  });

  it('sets the draft while editing, and otherwise hands the change to the page', () => {
    expect(card).toContain('if (editing) onEditFormChange({ ...editForm, status: next as TemplateStatus });');
    expect(card).toContain('else onStatusChange(next as TemplateStatus);');
  });

  it('respects write permission', () => {
    expect(card).toContain('disabled={!canWrite || statusSaving || (editing && editSaving)}');
  });

  it('both pages persist a status-only PUT through their own route', () => {
    expect(gym).toContain("apiFetch(`/training-plan-templates/${id}`, { method: 'PUT', body: JSON.stringify({ status: next }) })");
    expect(base).toContain("apiFetch(`${API_BASE}/${id}`, { method: 'PUT', body: JSON.stringify({ status: next }) })");
    expect(gym).toContain('onStatusChange={(next) => persistStatus(row.id, next)}');
    expect(base).toContain('onStatusChange={(next) => persistStatus(tpl.id, next)}');
  });
});
