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
