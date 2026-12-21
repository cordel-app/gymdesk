// #4672: the Nutrition & Goals section draws one divider around Assigned
// Nutrition Plans — between it and Personal Goals — and none above it.

import { describe, expect, it } from 'vitest';
import { navigationGroups } from '@/config/navigationGroups';

const nutrition = navigationGroups.find((g) => g.id === 'nutrition')!;
const items = nutrition.items;
const index = (href: string) => items.findIndex((i) => i.href === href);

describe('Nutrition & Goals sidebar dividers (#4672)', () => {
  it('draws no divider directly above Assigned Nutrition Plans', () => {
    const plans = items[index('/{{locale}}/nutrition/nutrition-plans')];
    expect(plans.separatorAbove).toBeFalsy();
  });

  it('draws exactly one divider between Assigned Nutrition Plans and Personal Goals', () => {
    const plans = index('/{{locale}}/nutrition/nutrition-plans');
    const goals = index('/{{locale}}/personal-goals');
    expect(goals).toBe(plans + 1);
    expect(items[goals].separatorAbove).toBe(true);
  });

  it('keeps the order and the other items without dividers', () => {
    expect(items.map((i) => i.href)).toEqual([
      '/{{locale}}/nutrition',
      '/{{locale}}/nutrition/nutrition-library',
      '/{{locale}}/nutrition/nutrition-plan-templates',
      '/{{locale}}/nutrition/nutrition-plans',
      '/{{locale}}/personal-goals',
      '/{{locale}}/assigned-personal-goals',
    ]);
    expect(items.filter((i) => i.separatorAbove).map((i) => i.href)).toEqual(['/{{locale}}/personal-goals']);
  });
});
