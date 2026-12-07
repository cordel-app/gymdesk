// #4029: the inline item selection of Cordel → Export / Import — what an item is
// called, what a search matches and what Select all ticks.

import { describe, expect, it } from 'vitest';
import {
  allMatchingSelected,
  filterTransferItems,
  pruneSelection,
  toggleAllMatching,
  transferItemLabel,
  transferItems,
} from '../lib/entityTransfer';

const items = transferItems([
  { slug: 'squat', data: { name: 'Squat', translations: { es: { name: 'Sentadilla' } } } },
  { slug: 'bench-press', data: { name: 'Bench Press', translations: { ca: 'Press de banca' } } },
  { slug: 'deadlift', data: { name: 'Deadlift' } },
  { slug: 'card', data: { code: 'card' } },
]);

describe('transferItemLabel', () => {
  it('reads the name, then the code, then the slug', () => {
    expect(transferItemLabel('x', { name: ' Squat ' })).toBe('Squat');
    expect(transferItemLabel('x', { code: 'cash' })).toBe('cash');
    expect(transferItemLabel('x', {})).toBe('x');
    expect(transferItemLabel('x', undefined)).toBe('x');
  });
});

describe('transferItems', () => {
  it('orders the items by label', () => {
    expect(items.map((i) => i.label)).toEqual(['Bench Press', 'card', 'Deadlift', 'Squat']);
  });
});

describe('filterTransferItems', () => {
  it('returns every item for an empty query', () => {
    expect(filterTransferItems(items, '  ')).toHaveLength(4);
  });

  it('matches the name, the slug and any translation, accent- and case-insensitively', () => {
    expect(filterTransferItems(items, 'SENTADILLA').map((i) => i.slug)).toEqual(['squat']);
    expect(filterTransferItems(items, 'bench-press').map((i) => i.slug)).toEqual(['bench-press']);
    expect(filterTransferItems(items, 'prèss banca').map((i) => i.slug)).toEqual(['bench-press']);
    expect(filterTransferItems(items, 'lift').map((i) => i.slug)).toEqual(['deadlift']);
  });

  it('requires every word of the query', () => {
    expect(filterTransferItems(items, 'press squat')).toEqual([]);
  });
});

describe('Select all matching', () => {
  it('ticks only the items the filter matches and keeps an outside selection', () => {
    const matching = filterTransferItems(items, 'press');
    const next = toggleAllMatching(matching, new Set(['squat']));
    expect([...next].sort()).toEqual(['bench-press', 'squat']);
    expect(allMatchingSelected(matching, next)).toBe(true);
  });

  it('unticks the matching items when they are all ticked already', () => {
    const matching = filterTransferItems(items, 'dead');
    const all = toggleAllMatching(matching, new Set(['squat']));
    expect(matching.map((m) => m.slug)).toEqual(['deadlift']);
    expect([...toggleAllMatching(matching, all)]).toEqual(['squat']);
  });

  it('is never "all selected" over an empty match', () => {
    expect(allMatchingSelected([], new Set(['squat']))).toBe(false);
  });
});

describe('pruneSelection', () => {
  it('drops a selected slug the list no longer holds', () => {
    expect([...pruneSelection(items, new Set(['squat', 'gone']))]).toEqual(['squat']);
  });
});
