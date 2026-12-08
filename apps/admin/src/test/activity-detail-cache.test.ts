// #4069: saving an Activity reloads the list and clears the schedule-rule and
// eligible-service caches; an expanded card must fetch them again and must not
// read a cleared entry as an empty collection.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { detailCollectionState, detailIdsToRefetch } from '../app/[locale]/activity-types/activityDetailCache';

describe('detailCollectionState', () => {
  it('reads a missing entry as loading, never as empty', () => {
    expect(detailCollectionState(new Map(), 7)).toBe('loading');
  });

  it('reads an empty server answer as empty and rows as filled', () => {
    const cache = new Map<number, number[]>([[1, []], [2, [5]]]);
    expect(detailCollectionState(cache, 1)).toBe('empty');
    expect(detailCollectionState(cache, 2)).toBe('filled');
  });
});

describe('detailIdsToRefetch', () => {
  it('refetches every expanded activity still listed after the reload', () => {
    expect(detailIdsToRefetch(new Set([3, 9, 4]), [{ id: 3 }, { id: 4 }, { id: 5 }])).toEqual([3, 4]);
  });

  it('refetches nothing when no card is expanded', () => {
    expect(detailIdsToRefetch(new Set(), [{ id: 1 }])).toEqual([]);
  });
});

describe('Activities page reload', () => {
  const page = readFileSync(join(__dirname, '../app/[locale]/activity-types/page.tsx'), 'utf8');
  const load = page.slice(page.indexOf('async function load()'), page.indexOf('// ─── Expand / detail fetch'));

  it('fetches the rules and services of the expanded cards after clearing the caches', () => {
    expect(load).toMatch(/setRulesMap\(new Map\(\)\)[\s\S]*detailIdsToRefetch\(expandedRef\.current, at\)[\s\S]*fetchRules\(id\)[\s\S]*fetchEligibleServices\(id\)/);
  });

  it('shows the empty states only for a cached empty answer', () => {
    expect(page).toContain("detailCollectionState(rulesMap, row.id) === 'loading'");
    expect(page).toContain("detailCollectionState(eligibleServicesMap, row.id) === 'empty'");
  });
});
