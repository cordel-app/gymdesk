// #4023 — the Assigned Nutrition Plan card's Status toggle: each status offers only itself and
// the one move the one-way lifecycle already had (Draft → Active, Active → Completed), each
// through its existing flow, and it replaces the ⋮ Activate / Complete items.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  nutritionPlanStatusOptions, nutritionPlanStatusTransition,
} from '@/app/[locale]/nutrition/nutrition-plans/nutritionPlanStatusToggle';

describe('#4023 nutritionPlanStatusOptions', () => {
  it('offers only the options permitted from the current status', () => {
    expect(nutritionPlanStatusOptions('draft')).toEqual(['draft', 'active']);
    expect(nutritionPlanStatusOptions('active')).toEqual(['active', 'completed']);
    expect(nutritionPlanStatusOptions('completed')).toEqual(['completed']);
    expect(nutritionPlanStatusOptions('deleted')).toEqual([]);
  });
});

describe('#4023 nutritionPlanStatusTransition', () => {
  it('maps only the existing one-way moves onto their flows', () => {
    expect(nutritionPlanStatusTransition('draft', 'active')).toBe('activate');
    expect(nutritionPlanStatusTransition('active', 'completed')).toBe('complete');
    for (const [from, to] of [
      ['draft', 'completed'], ['active', 'draft'], ['completed', 'active'], ['completed', 'draft'], ['active', 'active'],
    ]) expect(nutritionPlanStatusTransition(from, to)).toBeNull();
  });
});

describe('#4023 Assigned Nutrition Plans page', () => {
  const page = readFileSync(resolve(__dirname, '../app/[locale]/nutrition/nutrition-plans/page.tsx'), 'utf8');
  it('draws the toggle in the Theme tone and drops the ⋮ status actions', () => {
    expect(page).toContain('<StatusToggle');
    expect(page).toContain('tone="theme"');
    expect(page).not.toContain("label: t('nutrition_plans.activate'), onClick: onActivate");
    expect(page).not.toContain("label: t('nutrition_plans.complete'), onClick: onComplete");
  });
  it('shows the toggle only on an expanded or edited card', () => {
    expect(page).toContain('{editing && statusToggleRow}');
    expect(page).toContain('{!editing && expanded && statusToggleRow}');
  });
});
