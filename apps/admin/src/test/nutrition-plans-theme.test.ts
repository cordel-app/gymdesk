import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { weekdayChipStyle, weekdaySelectStyle } from '@/components/workoutChrome';

// #4253 — Nutrition Plans, Base Nutrition Plans and Assigned Nutrition Plans
// take their surfaces, borders and text from Global Style. A literal hex may
// only appear as a `var()` fallback, except the deliberate semantic colours
// listed below (the nutritional-quality chips, the System "already imported"
// badge and error lines).

const SRC = join(__dirname, '..');
const FILES = [
  'app/[locale]/nutrition/nutrition-plan-templates/NutritionPlanTree.tsx',
  'app/[locale]/nutrition/nutrition-plan-templates/NutritionPlanTemplateCard.tsx',
  'app/[locale]/nutrition/nutrition-plan-templates/ImportNutritionPlanTemplatesModal.tsx',
  'app/[locale]/nutrition/nutrition-plan-templates/page.tsx',
  'app/[locale]/nutrition/nutrition-plans/page.tsx',
  'app/[locale]/cordel/nutrition-plan-templates/page.tsx',
];
const SEMANTIC = new Set([
  '#eff6ff', '#bfdbfe', '#1d4ed8', '#f0fdf4', '#bbf7d0', '#15803d', '#faf5ff', '#ddd6fe', '#7e22ce',
  '#e8f4fd', '#1a6da8', '#c0392b', '#c00',
]);

describe('nutrition plan screens follow the Theme', () => {
  it('spell no colour outside a var() fallback or the semantic set', () => {
    const offenders: string[] = [];
    for (const file of FILES) {
      const src = readFileSync(join(SRC, file), 'utf8')
        .split('\n')
        .filter((line) => !/^\s*(\*|\/\/)/.test(line))
        .join('\n')
        .replace(/var\(--[\w-]+,\s*#[0-9a-fA-F]{3,8}\)/g, '');
      for (const m of src.matchAll(/'(#[0-9a-fA-F]{3,8})'/g)) {
        if (!SEMANTIC.has(m[1].toLowerCase())) offenders.push(`${file}: ${m[1]}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('dresses the weekday pill entirely from the input tokens', () => {
    for (const style of [weekdayChipStyle, weekdaySelectStyle]) {
      expect(String(style.color)).toContain('--gd-input-text');
      expect(String(style.background)).toContain('--gd-input-bg');
      expect(String(style.border)).toContain('--gd-input-border');
    }
  });
});
