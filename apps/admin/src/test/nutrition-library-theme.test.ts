import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import {
  nutritionCardStyle,
  nutritionCategoryChipStyle,
  nutritionCheckboxLabelStyle,
  nutritionErrorTextStyle,
  nutritionFieldLabelStyle,
  nutritionInputStyle,
  nutritionQualityChipStyle,
  nutritionSearchInputStyle,
  nutritionToggleChipStyle,
} from '@/components/nutritionLibrary/nutritionLibraryChrome';
import { taxonomyChipStyle } from '@/components/nutritionLibrary/nutritionItemProfile';
import { formControlStyle, formFieldLabelStyle, imageTransparencyFrameStyle } from '@/components/formChrome';

// #4432 — both Nutrition Libraries (Cordel's Base one and a gym's), the shared
// read-only view, the Details and translations modals and the image upload
// control take their colours from Global Style. A hex may only appear as a
// `var()` fallback.

const SRC = join(__dirname, '..');
const FILES = [
  'app/[locale]/cordel/nutrition-library/page.tsx',
  'app/[locale]/nutrition/nutrition-library/page.tsx',
  'components/nutritionLibrary/nutritionLibraryChrome.ts',
  'components/nutritionLibrary/NutritionItemReadOnlyView.tsx',
  'components/nutritionLibrary/NutritionItemDetailsModal.tsx',
  'components/nutritionLibrary/NutritionFieldTranslations.tsx',
  'components/nutritionLibrary/nutritionItemProfile.ts',
  'components/exercises/FieldTranslationsModal.tsx',
  'components/ImageUploadField.tsx',
];

function codeOf(file: string): string {
  return readFileSync(join(SRC, file), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .filter((line) => !/^\s*(\*|\/\/|\/\*)/.test(line))
    .join('\n')
    .replace(/var\(--[\w-]+,\s*#[0-9a-fA-F]{3,8}\)/g, '');
}

describe('Nutrition Library screens follow the Theme (#4432)', () => {
  it('spell no colour outside a var() fallback', () => {
    const offenders: string[] = [];
    for (const file of FILES) {
      for (const m of codeOf(file).matchAll(/#[0-9a-fA-F]{6}\b|#[0-9a-fA-F]{3}\b(?!\d)/g)) {
        offenders.push(`${file}: ${m[0]}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('read no CSS variable the Theme never writes', () => {
    // `--badge-*`, `--card-border` and `--text-muted` were never set by
    // `applyTokens()`, so they always showed their fallback.
    for (const file of FILES) {
      expect(codeOf(file), file).not.toMatch(/var\(--(badge-|card-border|text-muted|gd-text,)/);
    }
  });

  it('dresses the edit form from formChrome', () => {
    expect(nutritionInputStyle).toBe(formControlStyle);
    expect(nutritionFieldLabelStyle).toBe(formFieldLabelStyle);
    expect(String(nutritionSearchInputStyle.border)).toContain('--gd-input-border');
    expect(String(nutritionSearchInputStyle.background)).toContain('--gd-input-bg');
    expect(String(nutritionErrorTextStyle.color)).toContain('--gd-status-error');
  });

  it('marks a card being edited with the Input Focus Border Color', () => {
    expect(String(nutritionCardStyle(true).border)).toContain('--gd-input-focus-border');
    expect(String(nutritionCardStyle(false).border)).toContain('--gd-card-border');
  });

  it('tints the chips from the status colours and the selected toggle from the primary action', () => {
    expect(String(nutritionCategoryChipStyle.color)).toContain('--gd-status-success');
    expect(String(nutritionQualityChipStyle.color)).toContain('--gd-status-info');
    expect(String(nutritionToggleChipStyle(true).background)).toContain('--gd-primary-btn');
    expect(nutritionToggleChipStyle(false).background).toBe('transparent');
    // Selected and unselected stay distinguishable by border and background.
    expect(nutritionToggleChipStyle(true).border).not.toBe(nutritionToggleChipStyle(false).border);
    // The read-only chip and the form's toggle are the same look.
    expect(taxonomyChipStyle(true)).toEqual(nutritionToggleChipStyle(true));
    expect(nutritionCheckboxLabelStyle(true).cursor).toBe('pointer');
  });

  it('draws one themed image frame in both libraries', () => {
    expect(String(imageTransparencyFrameStyle.backgroundColor)).toContain('--gd-card-bg');
    expect(String(imageTransparencyFrameStyle.backgroundImage)).toContain('--gd-card-border');
    expect(codeOf('components/ImageUploadField.tsx')).toContain('imageTransparencyFrameStyle');
    expect(codeOf('components/nutritionLibrary/NutritionItemReadOnlyView.tsx')).toContain('imageFrameStyle');
  });

  it('uses the Theme buttons for Save, Cancel and Add in both libraries', () => {
    for (const file of FILES.slice(0, 2)) {
      const src = codeOf(file);
      expect(src, file).not.toMatch(/btnSmall\(|btnStyle\(/);
      expect(src, file).toContain('style={secondaryBtnSmall}');
      expect(src, file).toContain('primaryBtnSmall()');
    }
  });
});
