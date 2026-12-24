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

  // #4730: every change to a template belongs to its one edit session, the status included.
  it('sets the draft in Edit mode, and changes nothing outside it', () => {
    expect(card).toContain('onChange={(next) => session.setForm({ ...editForm, status: next as TemplateStatus })}');
    expect(card).toContain('disabled={!editing || editSaving}');
    for (const page of [gym, base]) expect(page).not.toContain('persistStatus');
  });
});

describe('#4730 Training Plan Templates (gym and Base) — one edit session, one Save', () => {
  const card = source('training-plan-templates/TemplateEditorRow.tsx');
  const editor = card.slice(0, card.indexOf('export function InlineNewTemplateCard('));
  const tree = source('training-plan-templates/TrainingPlanTree.tsx');
  const session = source('training-plan-templates/useTemplateEditSession.ts');

  it('draws one Save and one Cancel, below the workout tree', () => {
    expect(editor.split('onClick={session.save}').length - 1).toBe(1);
    expect(editor.split('onClick={onCancel}').length - 1).toBe(1);
    expect(editor.indexOf('onClick={session.save}')).toBeGreaterThan(editor.indexOf('<TrainingPlanTree'));
  });

  it('lets the tree change workouts only in Edit mode, and write nothing itself', () => {
    expect(editor).toContain('edit={editing ? { onChange: session.changeWorkouts, onAdd: session.addWorkout } : null}');
    expect(tree).toContain('const canWrite = edit !== null;');
    expect(tree).not.toContain('method:');
  });

  it('sends the fields and the workouts in the session\'s only write', () => {
    expect(session.split('method:').length - 1).toBe(1);
    expect(session).toContain('body: JSON.stringify({ ...payload.body, workouts: draftWorkoutsPayload(workouts) })');
  });

  it('both pages run that session against their own routes', () => {
    expect(source('training-plan-templates/page.tsx')).toMatch(/useTemplateEditSession\(\{\s*endpoints: GYM_TREE_ENDPOINTS/);
    expect(source('cordel/training-plan-templates/page.tsx')).toMatch(/useTemplateEditSession\(\{\s*endpoints: BASE_TREE_ENDPOINTS/);
  });
});
