import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { customThemeStatusOptions, customThemeTransitionAllowed, THEME_TOGGLE_STATUSES } from '../lib/themeStatusToggle';

// #4257 stage 2 — Gym Themes and Base Themes draw their Status as the expanded
// card's top-right StatusToggle. Source scans for the pages (apps/admin has no
// component-test harness); the transition rule is a pure module.

const APP = join(__dirname, '..', 'app', '[locale]');

function source(rel: string): string {
  return readFileSync(join(APP, rel), 'utf-8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
}

describe('customThemeTransitionAllowed — the moves the retired ⋮ items offered', () => {
  it.each([
    ['draft', 'active', true],
    ['inactive', 'active', true],
    ['active', 'draft', true],
    ['active', 'inactive', true],
    ['draft', 'inactive', false],
    ['inactive', 'draft', false],
    ['deleted', 'active', false],
  ])('%s → %s is %s', (from, to, allowed) => {
    expect(customThemeTransitionAllowed(from, to)).toBe(allowed);
  });

  it('never offers Deleted, which is the Delete action', () => {
    expect(THEME_TOGGLE_STATUSES).toEqual(['draft', 'active', 'inactive']);
  });

  it('disables the segments a Draft cannot reach, with the reason', () => {
    const opts = customThemeStatusOptions('draft', (s) => s.toUpperCase(), 'why');
    expect(opts).toEqual([
      { value: 'draft', label: 'DRAFT', disabled: false, title: undefined },
      { value: 'active', label: 'ACTIVE', disabled: false, title: undefined },
      { value: 'inactive', label: 'INACTIVE', disabled: true, title: 'why' },
    ]);
  });
});

describe('#4257 Gym Themes — Status is the top-right toggle', () => {
  const page = source('themes/page.tsx');

  it('draws the shared StatusToggle at the top of the expanded card', () => {
    expect(page).toContain("import { StatusToggle } from '@/components/StatusToggle';");
    expect(page).toContain('{renderStatusToggle(theme)}');
  });

  it('persists a status-only PUT at once through the existing route', () => {
    expect(page).toContain("apiFetch(`/system/themes/${theme.id}`, { method: 'PUT', body: JSON.stringify({ status: newStatus }) })");
  });

  it('has no Activate / Set Draft / Set Inactive in the ⋮ menu', () => {
    expect(page).not.toContain("t('action_activate')");
    expect(page).not.toContain("t('action_set_draft')");
    expect(page).not.toContain("t('action_set_inactive')");
  });

  it('keeps a Base Theme read-only', () => {
    expect(page).toContain('disabled={theme.is_base || statusSavingId === theme.id || saving}');
  });
});

describe('#4257 Base Themes — Status is the top-right toggle', () => {
  const page = source('system/themes/page.tsx');

  it('replaces the Branding Status dropdown with the toggle on the draft', () => {
    expect(page).toContain("import { StatusToggle } from '@/components/StatusToggle';");
    expect(page).toContain('onChange={(next) => setEditForm({ ...editForm, status: next })}');
    expect(page).not.toContain('status: e.target.value');
  });

  it('still sends the status with the card Save', () => {
    expect((page.match(/status: editForm\.status,/g) ?? []).length).toBe(2);
  });
});
