// #3620 — the pure rule: which lines conflict, and which conflicts a write introduces.
import { describe, expect, it } from 'vitest';
import {
  introducedConflicts,
  isStaffOnlyMandatoryConflict,
  parsePromotionEnrollmentStatusInput,
  type PromotionEnrollmentLine,
} from '../domain/promotionEnrollment';

const line = (over: Partial<PromotionEnrollmentLine> = {}): PromotionEnrollmentLine => ({
  promotion_id: 1, promotion_name: 'Promo', promotion_applies_to: 'product', promotion_enrollment_status: 'public',
  product_id: 10, product_name: 'Locker', product_enrollment_status: 'staff_only', requirement: 'mandatory', ...over,
});

describe('isStaffOnlyMandatoryConflict', () => {
  it('needs all four: a Product Promotion, Public, a Mandatory line, a Staff Only Product', () => {
    expect(isStaffOnlyMandatoryConflict(line())).toBe(true);
    expect(isStaffOnlyMandatoryConflict(line({ promotion_applies_to: 'membership_plan' }))).toBe(false);
    expect(isStaffOnlyMandatoryConflict(line({ promotion_enrollment_status: 'staff_only' }))).toBe(false);
    expect(isStaffOnlyMandatoryConflict(line({ requirement: 'optional' }))).toBe(false);
    expect(isStaffOnlyMandatoryConflict(line({ product_enrollment_status: 'public' }))).toBe(false);
  });
});

describe('introducedConflicts', () => {
  it('reports only the conflicts the stored state did not hold, once each', () => {
    const held = line();
    const added = line({ product_id: 11, product_name: 'Towel' });
    expect(introducedConflicts([held], [held, added, added])).toEqual([
      { promotion_id: 1, promotion_name: 'Promo', product_id: 11, product_name: 'Towel' },
    ]);
    expect(introducedConflicts([held], [held])).toEqual([]);
  });
});

describe('parsePromotionEnrollmentStatusInput', () => {
  it('keeps on absent or null, sets a known value and refuses anything else', () => {
    expect(parsePromotionEnrollmentStatusInput({})).toEqual({ keep: true });
    expect(parsePromotionEnrollmentStatusInput({ enrollment_status: null })).toEqual({ keep: true });
    expect(parsePromotionEnrollmentStatusInput({ enrollment_status: 'staff_only' })).toEqual({ keep: false, value: 'staff_only' });
    expect(parsePromotionEnrollmentStatusInput({ enrollment_status: 'nope' }).error).toBeTruthy();
  });
});
