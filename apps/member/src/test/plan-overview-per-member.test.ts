// #4329 — the Add Plan card's wording of the fee prepayment and of a One per Member item.
import { describe, expect, it } from 'vitest';
import {
  feePrepaymentNote, membershipFeeItemPrice, overviewDependsOnBeneficiaries, perMemberItemNotes,
} from '../lib/memberPlanCatalogue';

const monthly = { billing_interval: 1, billing_unit: 'month' };

describe('Membership Fee prepayment (#4329)', () => {
  const prepayment = { source: 'promotion' as const, periods: 3, cadence: null, groups: [{ periods: 3, amount: 200 }], total: 600 };
  it('shows the whole prepayment total as the fee price', () => {
    expect(membershipFeeItemPrice({ price: 200, line_price: 200, prepayment })).toBe(600);
    expect(membershipFeeItemPrice({ price: 200, line_price: 400, prepayment: null })).toBe(400);
  });
  it('words the prepaid periods in the prepayment cadence, else the plan\'s, else months for a Promotion', () => {
    expect(feePrepaymentNote(prepayment, { billing_interval: 4, billing_unit: 'week' })).toMatchObject({
      key: 'membership.plan_fee_prepayment', periods: 3, unitKey: 'membership.plan_ov_unit_month',
      groups: [{ periods: 3, amount: 200 }],
    });
    expect(feePrepaymentNote({ ...prepayment, source: 'plan' }, { billing_interval: 4, billing_unit: 'week' })?.unitKey)
      .toBe('membership.plan_ov_unit_four_weeks');
    expect(feePrepaymentNote({ ...prepayment, cadence: { interval: 1, unit: 'year' } }, monthly)?.unitKey)
      .toBe('membership.plan_ov_unit_year');
    expect(feePrepaymentNote(null, monthly)).toBeNull();
  });
});

describe('One per Member items (#4329)', () => {
  it('names the member and says Already owned only on their line', () => {
    expect(perMemberItemNotes({ member_id: 2, member_name: 'Ben', already_owned: true })).toEqual([
      { key: 'membership.plan_item_for_member', values: { name: 'Ben' } },
      { key: 'membership.plan_item_already_owned' },
    ]);
    expect(perMemberItemNotes({ member_id: 1, member_name: 'Ana', already_owned: false }))
      .toEqual([{ key: 'membership.plan_item_for_member', values: { name: 'Ana' } }]);
    expect(perMemberItemNotes({})).toEqual([]);
  });
  it('re-quotes on a beneficiary change for a per-member fee or a One per Member Product', () => {
    expect(overviewDependsOnBeneficiaries({ products: [{ one_per_member: true } as any], membership_fee: null })).toBe(true);
    expect(overviewDependsOnBeneficiaries({ products: [], membership_fee: { scope: 'per_member' } as any })).toBe(true);
    expect(overviewDependsOnBeneficiaries({ products: [], membership_fee: { scope: 'per_family' } as any })).toBe(false);
  });
});
