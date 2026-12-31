import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import * as filterBar from '@/components/FilterBar';
import { primaryActionColors, secondaryActionColors } from '@/components/ui';

// #4872 — a filter bar's buttons follow Global Style → Buttons. `filterButtonStyle`
// set a themed background and no text colour, so a dark theme drew the browser's
// black text on it.

const JOBS_PAGE = readFileSync(join(__dirname, '..', 'app', '[locale]', 'cordel', 'jobs', 'page.tsx'), 'utf8');

describe('#4872 filter bar buttons', () => {
  it('draws Reset / Clear as the Secondary Button', () => {
    expect(filterBar.filterButtonStyle).toMatchObject(secondaryActionColors);
  });

  it('draws Apply as the Primary Button', () => {
    expect(filterBar.filterPrimaryButtonStyle).toMatchObject(primaryActionColors);
  });

  it('gives Jobs one primary Apply and one secondary Reset filters', () => {
    const button = (label: string) =>
      JOBS_PAGE.match(new RegExp(`<button(?:(?!<button)[\\s\\S])*?\\{t\\('${label}'\\)\\}`))?.[0] ?? '';
    expect(button('apply')).toContain('filterPrimaryButtonStyle');
    expect(button('clear')).toContain('style={filterButtonStyle}');
  });
});
