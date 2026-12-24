// #4022 — the Assigned Training Plan card's three-state Status toggle: it offers only the
// two moves the one-way lifecycle already had (Draft → Active, Active → Completed), each
// through its existing flow, and it replaces the ⋮ Activate / Complete items and the
// edit form's Status field.
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { StatusToggle } from '@/components/StatusToggle';
import { PLAN_STATUS_TOGGLE_VALUES, planStatusTransition } from '@/app/[locale]/training-plans/planStatusToggle';

describe('#4022 planStatusTransition', () => {
  it('offers Draft, Active and Completed', () => {
    expect([...PLAN_STATUS_TOGGLE_VALUES]).toEqual(['draft', 'active', 'completed']);
  });

  it('maps only the existing one-way moves onto their flows', () => {
    expect(planStatusTransition('draft', 'active')).toBe('activate');
    expect(planStatusTransition('active', 'completed')).toBe('complete');
    for (const [from, to] of [
      ['draft', 'completed'], ['active', 'draft'], ['completed', 'active'], ['completed', 'draft'],
      ['expired', 'active'], ['expired', 'completed'], ['active', 'active'],
    ]) expect(planStatusTransition(from, to)).toBeNull();
  });
});

describe('#4022 StatusToggle per-option disabled', () => {
  it('disables an unreachable option but never the selected one', () => {
    const html = renderToStaticMarkup(createElement(StatusToggle, {
      ariaLabel: 'Status', tone: 'theme', value: 'active', onChange: () => {},
      options: [
        { value: 'draft', label: 'Draft', disabled: true, title: 'nope' },
        { value: 'active', label: 'Active', disabled: true },
        { value: 'completed', label: 'Completed' },
      ],
    }));
    const buttons = html.split('<button').slice(1);
    expect(buttons[0]).toContain('disabled');
    expect(buttons[0]).toContain('title="nope"');
    expect(buttons[1]).not.toMatch(/disabled=""/);
    expect(buttons[2]).not.toMatch(/disabled=""/);
  });
});

describe('#4022 Assigned Training Plans page', () => {
  const page = readFileSync(resolve(__dirname, '../app/[locale]/training-plans/page.tsx'), 'utf8');
  it('draws the toggle in the Theme tone and drops the other ways to set the status', () => {
    expect(page).toContain('<StatusToggle');
    expect(page).toContain('tone="theme"');
    expect(page).not.toContain("label: t('training_plans.activate'), onClick: onActivate");
    expect(page).not.toContain("label: t('training_plans.complete'), onClick: onComplete");
    expect(page).not.toMatch(/<span style=\{formFieldLabelStyle\}>\{t\('training_plans\.label_status'\)\}<\/span>/);
  });
  it('shows the toggle only on an expanded card', () => {
    expect(page).toContain('{expanded && statusToggleRow}');
  });
  it('waits for the edit session to end (#4731)', () => {
    expect(page).toContain('disabled={!canWrite || editing}');
  });
  it('has the unavailable-option tooltip in every locale', () => {
    for (const l of ['en', 'es', 'ca']) {
      const json = JSON.parse(readFileSync(resolve(__dirname, `../../locales/base/${l}.json`), 'utf8'));
      expect(json.training_plans.status_toggle_unavailable).toBeTruthy();
    }
  });
});
