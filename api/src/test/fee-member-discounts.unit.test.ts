// #2945 — the per-beneficiary fee discount rule (domain/feeMemberDiscounts.ts).
import { describe, expect, it } from 'vitest';
import {
  feeUnitBenefit, feeUnitBenefits, parseFeeMemberDiscounts, parseFeeMemberDiscountsInput,
} from '../domain/feeMemberDiscounts';
import { NO_PERSONAL_FEE_BENEFIT } from '../domain/personalFeeBenefit';

const shared20 = { action: 'percentage_discount' as const, value: 20 };

describe('feeUnitBenefit', () => {
  it('null follows the shared benefit; a number replaces it; 0 is no discount', () => {
    expect(feeUnitBenefit(shared20, null)).toEqual(shared20);
    expect(feeUnitBenefit(shared20, 50)).toEqual({ action: 'percentage_discount', value: 50 });
    expect(feeUnitBenefit(shared20, 0)).toEqual(NO_PERSONAL_FEE_BENEFIT);
    expect(feeUnitBenefit(shared20, 150)).toEqual({ action: 'percentage_discount', value: 100 });
  });
});

describe('feeUnitBenefits', () => {
  it('is null when nothing is own, or when the count does not match the units', () => {
    expect(feeUnitBenefits(shared20, [null, null], 2)).toBeNull();
    expect(feeUnitBenefits(shared20, [50], 2)).toBeNull();
    expect(feeUnitBenefits(shared20, null, 2)).toBeNull();
  });
  it('gives one benefit per unit', () => {
    expect(feeUnitBenefits(shared20, [50, null], 2)).toEqual([{ action: 'percentage_discount', value: 50 }, shared20]);
  });
});

describe('parseFeeMemberDiscounts', () => {
  it('reads the SQL list back', () => {
    expect(parseFeeMemberDiscounts(null)).toBeNull();
    // #4338: `action:value:legacy` per member, `|`-separated; a legacy-only row reads its percentage.
    expect(parseFeeMemberDiscounts('::')).toEqual([null]);
    expect(parseFeeMemberDiscounts('::50.00|::|::0.00')).toEqual([
      { action: 'percentage_discount', value: 50 }, null, NO_PERSONAL_FEE_BENEFIT,
    ]);
    expect(parseFeeMemberDiscounts('fixed_price:30.00:|waive::|no_adjustment::')).toEqual([
      { action: 'fixed_price', value: 30 }, { action: 'waive', value: null }, NO_PERSONAL_FEE_BENEFIT,
    ]);
  });
});

describe('parseFeeMemberDiscountsInput', () => {
  it('absent keeps; values and nulls are read; anything else is an error', () => {
    expect(parseFeeMemberDiscountsInput({})).toEqual({ kind: 'absent' });
    expect(parseFeeMemberDiscountsInput({ member_discounts: [{ member_id: 3, percent: '12.5' }, { member_id: 4, percent: null }] }))
      .toEqual({ kind: 'value', value: [{ memberId: 3, benefit: { action: 'percentage_discount', value: 12.5 } }, { memberId: 4, benefit: null }] });
    expect(parseFeeMemberDiscountsInput({ member_discounts: 'x' }).kind).toBe('error');
    expect(parseFeeMemberDiscountsInput({ member_discounts: [{ member_id: 0, percent: 1 }] }).kind).toBe('error');
    expect(parseFeeMemberDiscountsInput({ member_discounts: [{ member_id: 1, percent: -1 }] }).kind).toBe('error');
    expect(parseFeeMemberDiscountsInput({ member_discounts: [{ member_id: 1, percent: true }] }).kind).toBe('error');
    expect(parseFeeMemberDiscountsInput({ member_discounts: [{ member_id: 1, percent: 1 }, { member_id: 1, percent: 2 }] }).kind).toBe('error');
  });
});

describe('#4338 member_adjustments', () => {
  it('takes the five actions, null to follow the shared benefit, no_adjustment for none', () => {
    expect(parseFeeMemberDiscountsInput({ member_adjustments: [
      { member_id: 1, direct_adjustment_action: 'fixed_discount', direct_adjustment_value: '5' },
      { member_id: 2, direct_adjustment_action: 'waive' },
      { member_id: 3, direct_adjustment_action: null },
      { member_id: 4, direct_adjustment_action: 'no_adjustment' },
    ] })).toEqual({ kind: 'value', value: [
      { memberId: 1, benefit: { action: 'fixed_discount', value: 5 } },
      { memberId: 2, benefit: { action: 'waive', value: null } },
      { memberId: 3, benefit: null },
      { memberId: 4, benefit: NO_PERSONAL_FEE_BENEFIT },
    ] });
    expect(parseFeeMemberDiscountsInput({ member_adjustments: [{ member_id: 1, direct_adjustment_action: 'bogus' }] }).kind).toBe('error');
    expect(parseFeeMemberDiscountsInput({ member_adjustments: [{ member_id: 1, direct_adjustment_action: 'fixed_price' }] }).kind).toBe('error');
  });
});
