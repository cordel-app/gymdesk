import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

// #4257 stage 5 — Personal Goals and Assigned Personal Goals draw their Status as
// the expanded card's top-right StatusToggle. Source scans (apps/admin has no
// component-test harness).

const COMPONENTS = join(__dirname, '..', 'components');

function source(rel: string): string {
  return readFileSync(join(COMPONENTS, rel), 'utf-8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
}

describe('#4257 Personal Goals — the gym availability is the top-right toggle', () => {
  const section = source('goalLibrary/GoalLibrarySection.tsx');

  it('draws the shared StatusToggle on the read-only card and in the edit form', () => {
    expect(section).toContain("import { StatusToggle } from '@/components/StatusToggle';");
    expect(section).toContain('{availabilityToggle(goal)}');
    expect(section).toContain('{goal && configurable && <div style={{ marginBottom: 12 }}>{availabilityToggle(goal)}</div>}');
  });

  it('only a configurable library (a gym\'s Personal Goals) has one, through the existing routes', () => {
    expect(section).toContain('if (!configurable) return null;');
    expect(section).toContain('await apiFetch<GoalRow>(`${basePath}/${goal.id}/${action}`, { method: \'POST\' });');
    expect(section).toContain("value={goalAvailability(goal)}");
  });

  it('removes Activate / Deactivate from the ⋮ menu and respects write permission', () => {
    expect(section).not.toContain("label: label('deactivate')");
    expect(section).not.toContain("label: label('activate')");
    expect(section).toContain('disabled={!canWrite || availabilitySavingId === goal.id}');
  });
});

describe('#4257 Assigned Personal Goals — the progress status is the top-right toggle', () => {
  const form = source('personalGoals/AssignedPersonalGoalForm.tsx');
  const section = source('personalGoals/AssignedPersonalGoalsSection.tsx');

  it('the shared form sets the draft with the toggle in edit mode and keeps the dropdown on create only', () => {
    expect(form).toContain("{mode === 'edit' && (");
    expect(form).toContain('onChange={(status) => set({ status })}');
    expect(form).toContain("{mode === 'create' && (");
    expect(form).toContain('options={ASSIGNED_GOAL_STATUSES.map((s) => ({ value: s, label: label(`status_${s}`) }))}');
  });

  it('the gym-wide read-only card persists a status-only PUT and drops its Status field', () => {
    expect(section).toContain('onChange={(status) => persistStatus(row, status)}');
    expect(section).toContain('body: JSON.stringify({ status }),');
    expect(section).not.toContain("label={label('label_status')} value=");
    expect(section).toContain('disabled={!canWrite || statusSavingId === row.id}');
  });
});
