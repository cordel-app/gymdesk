import { describe, expect, it } from 'vitest';
import { defaultPromotionSelection } from '@/lib/promotionSelection';
import { defaultPromotionConflictsOf, keptDefaultPlanIds } from '@/lib/defaultPromotionConflict';

// #4331 — the Promotions a newly chosen Plan starts with in the Assign Plan editor.

const p = (id: number, stackable: boolean, applyByDefault: boolean, eligible = true) => ({ id, stackable, applyByDefault, eligible });

describe('defaultPromotionSelection()', () => {
  it('selects only the defaults', () => {
    expect(defaultPromotionSelection([p(1, true, false), p(2, true, true), p(3, true, true)])).toEqual([2, 3]);
  });
  it('leaves out a default the member may not take', () => {
    expect(defaultPromotionSelection([p(1, true, true, false), p(2, true, true)])).toEqual([2]);
  });
  it('keeps the selection stackable (first one wins)', () => {
    expect(defaultPromotionSelection([p(1, false, true), p(2, true, true)])).toEqual([1]);
    expect(defaultPromotionSelection([p(1, true, true), p(2, false, true)])).toEqual([1]);
  });
});

describe('defaultPromotionConflictsOf()', () => {
  it('lists each conflicting Promotion once', () => {
    const err = { status: 409, body: { code: 'default_promotion_conflict', conflicts: [
      { membership_plan_id: 1, plan_name: 'A', promotions: [{ id: 5, name: 'X', image_url: null, image_thumbnail_url: null }] },
      { membership_plan_id: 2, plan_name: 'B', promotions: [{ id: 5, name: 'X', image_url: null, image_thumbnail_url: null }] },
    ] } };
    expect(defaultPromotionConflictsOf(err)?.map((c) => c.id)).toEqual([5]);
  });
  it('is null for any other error', () => {
    expect(defaultPromotionConflictsOf({ status: 409, body: { code: 'other' } })).toBeNull();
  });
});

describe('keptDefaultPlanIds()', () => {
  it('drops the default of a Plan no longer selected', () => {
    expect(keptDefaultPlanIds([1, 2], [2, 3])).toEqual([2]);
  });
});
