// #4331 — which defaults a Promotion conflicts with: the stacking rule, nothing else.

import { describe, expect, it } from 'vitest';
import { defaultApplicationConflicts, parseDefaultPlanIds } from '../domain/promotionDefaultApplication';

const other = (id: number, stackable: boolean) => ({ id, stackable, name: `P${id}`, image_url: null, image_thumbnail_url: null });

describe('defaultApplicationConflicts', () => {
  it('two stackable Promotions are compatible', () => {
    expect(defaultApplicationConflicts({ id: 1, stackable: true }, [other(2, true)])).toEqual([]);
  });
  it('a non-stackable candidate conflicts with every other default', () => {
    expect(defaultApplicationConflicts({ id: 1, stackable: false }, [other(2, true), other(3, false)]).map((o) => o.id)).toEqual([2, 3]);
  });
  it('a stackable candidate conflicts only with non-stackable defaults', () => {
    expect(defaultApplicationConflicts({ id: 1, stackable: true }, [other(2, true), other(3, false)]).map((o) => o.id)).toEqual([3]);
  });
  it('never compares a Promotion with itself', () => {
    expect(defaultApplicationConflicts({ id: 1, stackable: false }, [other(1, false)])).toEqual([]);
  });
});

describe('parseDefaultPlanIds', () => {
  it('absent keeps', () => expect(parseDefaultPlanIds(undefined)).toEqual({ ok: true, value: undefined }));
  it('dedupes positive integers', () => expect(parseDefaultPlanIds([2, '2', 3])).toEqual({ ok: true, value: [2, 3] }));
  it('refuses anything else', () => {
    expect(parseDefaultPlanIds('1').ok).toBe(false);
    expect(parseDefaultPlanIds([0]).ok).toBe(false);
  });
});
