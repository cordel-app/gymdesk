// #4017 — the expanded Promotion card's two-state Status toggle: the selected option
// is painted in that status's own chip colours (Active green, Inactive grey), a
// status no option names (Expired) selects nothing, and the page has no Status
// dropdown left.
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { StatusToggle } from '@/components/StatusToggle';
import { statusColors } from '@/components/StatusBadge';

const OPTIONS = [{ value: 'active', label: 'Active' }, { value: 'inactive', label: 'Inactive' }];
const render = (value: string) =>
  renderToStaticMarkup(createElement(StatusToggle, { options: OPTIONS, value, onChange: () => {}, ariaLabel: 'Status' }));

describe('#4017 StatusToggle', () => {
  it('marks only the current status as pressed, in its chip colours', () => {
    const html = render('active');
    expect(html.match(/aria-pressed="true"/g)).toHaveLength(1);
    expect(html).toContain(`background:${statusColors('active').bg}`);
    expect(render('inactive')).toContain(`background:${statusColors('inactive').bg}`);
    expect(statusColors('active').bg).not.toBe(statusColors('inactive').bg);
  });

  it('selects no option for a status it does not offer (Expired)', () => {
    expect(render('expired')).not.toContain('aria-pressed="true"');
  });

  it('replaces the Promotion Status dropdown and persists through the existing PUT', () => {
    const page = readFileSync(resolve(__dirname, '../app/[locale]/promotions/page.tsx'), 'utf8');
    expect(page).not.toMatch(/<select value=\{editForm\.lifecycle_status\}/);
    expect(page).toContain('<StatusToggle');
    expect(page).toContain("body: JSON.stringify({ lifecycle_status: next })");
  });
});

// #4021 — the Gym's three-state toggle follows the Theme's toggle colours, never a
// status chip colour, and replaces the Gym's Status dropdown.
describe('#4021 StatusToggle theme tone', () => {
  const GYM = [
    { value: 'active', label: 'Active' },
    { value: 'inactive', label: 'Inactive' },
    { value: 'maintenance', label: 'Maintenance' },
  ];
  const renderGym = (value: string) =>
    renderToStaticMarkup(createElement(StatusToggle, { options: GYM, value, onChange: () => {}, ariaLabel: 'Status', tone: 'theme' }));

  it('paints the selected segment with the --gd-toggle-* tokens, whatever the status', () => {
    for (const v of ['active', 'inactive', 'maintenance']) {
      const html = renderGym(v);
      expect(html.match(/aria-pressed="true"/g)).toHaveLength(1);
      expect(html).toContain('var(--gd-toggle-active-text');
      expect(html).not.toContain(statusColors(v).bg);
    }
  });

  it('replaces the Gym Status dropdown and persists a status-only PUT', () => {
    const page = readFileSync(resolve(__dirname, '../app/[locale]/system/gyms/page.tsx'), 'utf8');
    expect(page).not.toContain('id={`gym-status-${gym.id}`}');
    expect(page).toContain('tone="theme"');
    expect(page).toContain("body: JSON.stringify({ status: next })");
  });
});

// #4016 — the expanded Plan card's Status toggle replaces both Plan Status
// dropdowns, offers every lifecycle status, uses the Theme's toggle colours and
// persists through the existing PUT.
describe('#4016 Plan Status toggle', () => {
  const page = readFileSync(resolve(__dirname, '../app/[locale]/plans/page.tsx'), 'utf8');

  it('has no Status dropdown left in the Plan editing experience', () => {
    expect(page).not.toMatch(/value=\{editForm\.lifecycle_status\}\s*onChange=\{\(e\)/);
    expect(page).not.toMatch(/<select\s+value=\{inlineNew\.lifecycle_status\}/);
    expect(page).not.toContain("case 'lifecycle_status':");
  });

  it('draws the toggle in the Theme tone over every lifecycle status, on the expanded card', () => {
    expect(page).toMatch(/function renderPlanBody\([^)]*\) \{\s*return \(\s*<div[^>]*>\s*\{renderPlanStatusToggle\(plan\)\}/);
    expect(page).toContain("options={LIFECYCLE_STATUSES.map((s) => ({ value: s, label: t(`status.${s}`) }))}");
    // #4091: the create form asks no Lifecycle Status, so the card's toggle is the only one.
    expect(page.match(/<StatusToggle\s+tone="theme"/g)).toHaveLength(1);
  });

  it('persists a read-only change through the existing PUT with a status-only body', () => {
    expect(page).toContain("apiFetch(`/membership-plans/${plan.id}`, { method: 'PUT', body: JSON.stringify({ lifecycle_status: next }) })");
  });
});

// #4018 — Gym Products and Base Products: the expanded card's Status toggle replaces
// the Status dropdown on both pages, in the Theme's toggle colours, persisted through
// the routes each page already used.
describe('#4018 Products status toggle', () => {
  const gym = readFileSync(resolve(__dirname, '../app/[locale]/financials/products/page.tsx'), 'utf8');
  const base = readFileSync(resolve(__dirname, '../app/[locale]/cordel/base-products/page.tsx'), 'utf8');

  it('draws the theme-toned toggle and no Status dropdown on either page', () => {
    for (const page of [gym, base]) {
      expect(page).toContain('<StatusToggle');
      expect(page).toContain('tone="theme"');
      expect(page).not.toMatch(/value=\{f(orm)?\.status\}\s*onChange/);
    }
  });

  it('persists a Gym Product through activate / deactivate and a Base Product through its PUT', () => {
    expect(gym).toContain("next === 'active' ? 'activate' : 'deactivate'");
    expect(base).toContain('body: JSON.stringify({ status: next })');
  });
});

// #4037 — Gym and Base Exercises: the shared two-state toggle in the expanded card's
// top-right corner replaces the editor's Status dropdown, in the Theme's toggle
// colours, and a read-only change persists through each page's status-only PUT.
describe('#4037 Exercises status toggle', () => {
  const read = (p: string) => readFileSync(resolve(__dirname, p), 'utf8');
  const toggle = read('../components/exercises/ExerciseStatusToggle.tsx');
  const editor = read('../components/exercises/ExerciseEditor.tsx');
  const readOnly = read('../components/exercises/ExerciseReadOnlyView.tsx');
  const gym = read('../app/[locale]/exercises/page.tsx');
  const base = read('../app/[locale]/cordel/exercises/page.tsx');

  it('is the shared StatusToggle in the Theme tone over the two exercise statuses', () => {
    expect(toggle).toContain('<StatusToggle');
    expect(toggle).toContain('tone="theme"');
    expect(toggle).toContain('EXERCISE_STATUSES.map');
  });

  it('replaces the editor dropdown and sits in the corner of both halves of the card', () => {
    expect(editor).not.toContain("id('status')");
    expect(editor).toContain('<ExerciseStatusToggle');
    expect(editor).toContain('exerciseStatusCornerStyle');
    expect(readOnly).toContain('exerciseStatusCornerStyle');
  });

  it('persists a read-only change through each page’s status-only PUT', () => {
    expect(gym).toContain('statusControl={');
    expect(gym).toContain('handleToggleStatus(ex, next)');
    expect(gym).toContain('JSON.stringify({ status: next })');
    expect(base).toContain('statusControl={<ExerciseStatusToggle');
    expect(base).toContain("apiFetch(`${API_BASE}/${exercise.id}`, { method: 'PUT', body: JSON.stringify({ status: next }) })");
  });
});

// #4019 — the Promotion's toggle follows the Theme's toggle colours (the green/grey
// convention is the status chip's alone), and its Description is a multiline field.
describe('#4019 Promotion Status toggle and Description', () => {
  const page = readFileSync(resolve(__dirname, '../app/[locale]/promotions/page.tsx'), 'utf8');

  it('draws the Promotion Status toggle in the Theme tone', () => {
    expect(page).toMatch(/<StatusToggle\s+tone="theme"/);
    expect(page).not.toMatch(/<StatusToggle(?![^>]*tone="theme")\s+ariaLabel/);
  });

  it('edits the Description in a textarea, never a single-line input', () => {
    expect(page).toMatch(/<textarea\s+value=\{editForm\.description\}/);
    expect(page).not.toMatch(/<input\s+value=\{editForm\.description\}/);
  });
});
