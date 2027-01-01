// #4917 — Previous / Next under a table follow the Theme instead of the browser's default grey.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { FormControlThemeStyles } from '@/components/FormControlThemeStyles';
import { PageButton } from '@/components/PageButton';

const render = (disabled: boolean) =>
  renderToStaticMarkup(<PageButton disabled={disabled} onClick={() => {}}>Next</PageButton>);

describe('PageButton', () => {
  it.each([false, true])('wears the Secondary Button colours (disabled: %s)', (disabled) => {
    const html = render(disabled);
    expect(html).toMatch(/background:var\(--gd-secondary-btn,/);
    expect(html).toMatch(/[;"]color:var\(--gd-secondary-btn-text,/);
    expect(html).toMatch(/border:1px solid var\(--gd-secondary-btn-border,/);
  });

  it('tells a disabled button apart without leaving the Theme', () => {
    expect(render(true)).toMatch(/ disabled=""/);
    expect(render(true)).toMatch(/cursor:not-allowed/);
    expect(render(true)).toMatch(/opacity:0\.45/);
    expect(render(false)).not.toMatch(/disabled|opacity/);
  });

  it('has themed hover, focus-visible and pressed states, none of them on a disabled button', () => {
    const css = renderToStaticMarkup(<FormControlThemeStyles />);
    expect(css).toMatch(/\.gd-page-btn:hover:not\(:disabled\)[^{]*\{[^}]*var\(--gd-link/);
    expect(css).toMatch(/\.gd-page-btn:focus-visible \{[^}]*outline:[^}]*var\(--gd-link/);
    expect(css).toMatch(/\.gd-page-btn:active:not\(:disabled\) \{[^}]*var\(--gd-link/);
  });
});

it.each(['payments/billing-events', 'cordel/jobs'])('%s pages with PageButton', (page) => {
  const src = readFileSync(join(__dirname, '../app/[locale]', page, 'page.tsx'), 'utf8');
  expect(src.match(/<PageButton /g)).toHaveLength(2);
});
