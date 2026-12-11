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
  it('shows the toggle only on an expanded card, in the separator band that opens it (#4265)', () => {
    const expandedBlock = page.slice(page.indexOf('{expanded && ('));
    expect(expandedBlock.indexOf('separatorBandStyle')).toBeGreaterThan(-1);
    expect(expandedBlock.indexOf('{statusToggle}')).toBeGreaterThan(-1);
    expect(page).not.toContain('statusToggleRow');
  });
});

describe('#4265 Assigned Nutrition Plans theme chrome', () => {
  const page = readFileSync(resolve(__dirname, '../app/[locale]/nutrition/nutrition-plans/page.tsx'), 'utf8');
  const tree = readFileSync(resolve(__dirname, '../app/[locale]/nutrition/nutrition-plan-templates/NutritionPlanTree.tsx'), 'utf8');
  const code = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const hexes = (src: string) => code(src).match(/#[0-9a-fA-F]{3,8}\b/g) ?? [];

  it('no longer shows Start Date and End Date as fields of the expanded content', () => {
    expect(page).not.toContain('AssignedPlanDateFields');
  });
  it('spells no colour in the page', () => {
    expect(hexes(page)).toEqual([]);
  });
  it('keeps only the quality badges as fixed colours in the tree', () => {
    const allowed = new Set([
      '#eff6ff', '#bfdbfe', '#1d4ed8', '#f0fdf4', '#bbf7d0', '#15803d', '#faf5ff', '#ddd6fe', '#7e22ce',
    ]);
    expect(hexes(tree).filter((h) => !allowed.has(h.toLowerCase()))).toEqual([]);
  });
  it('draws each day on the Theme card surface, never the App Background (#4306)', () => {
    const daySurface = code(tree).match(/const style: React\.CSSProperties = \{[\s\S]*?\};/)?.[0] ?? '';
    expect(daySurface).toContain('...cardSurfaceStyle');
    expect(daySurface).not.toContain('background');
    expect(code(tree)).not.toContain('--gd-app-bg');
  });
});
