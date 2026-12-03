import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { mealTitle } from '../lib/nutritionFood';

// #3841: a nutrition plan's meal stores no `display_name` or `meal_type` any
// more. Its title is its Base Meal's name, localized by the API, so My
// Nutrition and Home can no longer show "breakfast · Just Woken Up".

describe('mealTitle', () => {
  it('is the Base Meal name the API resolved, and nothing else', () => {
    expect(mealTitle({ meal_name: 'Recién levantado' })).toBe('Recién levantado');
  });

  it('no Members App surface reads a meal slug or a stored display name', () => {
    for (const page of ['app/[locale]/page.tsx', 'app/[locale]/nutrition/page.tsx']) {
      const src = readFileSync(join(__dirname, '..', page), 'utf8');
      expect(src).not.toMatch(/meal\.meal_type|meal\.display_name|nutrition\.meal_type\./);
      expect(src).toContain('mealTitle(meal)');
    }
  });
});
