// #2834 stage 2 — how the Membership Fee is drawn by its scope (#2800's rule): the Admin's
// Assigned Plan grid draws one fee row for a `per_family` plan (Member column *Family*) and one
// per beneficiary for a `per_member` plan; the Members App says *Per member × N* / *Per family*
// beside a held plan's price. Both are pure modules; the figures stay the server's.
//
// In the API suite for #1009's reason: CI runs `npm test` in `api/` only.
import { describe, expect, it } from 'vitest';
import {
  feeRowAdjustment, feeRowFinalPrice, membershipFeeRowSlots,
} from '../../../apps/admin/src/lib/membershipFeeRows';
import { feeMemberAdjustmentsPayload } from '../../../apps/admin/src/lib/directAdjustment';
import { planFeeScopeNote } from '../../../apps/member/src/lib/memberProducts';
import { membershipFeeUnits } from '../domain/membershipFeeScope';

const people = (n: number) => Array.from({ length: n }, (_, i) => ({ member_id: i + 1, name: `M${i + 1}` }));

describe('Admin — Membership Fee rows by scope', () => {
  it.each([1, 2, 3])('per_family with %i beneficiaries is one Family row', (n) => {
    expect(membershipFeeRowSlots('per_family', people(n)))
      .toEqual([{ member_id: null, member_name: null, family: true, own_adjustment: null }]);
  });

  it.each([1, 2, 3])('per_member with %i beneficiaries is one row each, naming them', (n) => {
    const slots = membershipFeeRowSlots('per_member', people(n));
    expect(slots.map((s) => s.member_name)).toEqual(people(n).map((p) => p.name));
    expect(slots.every((s) => !s.family)).toBe(true);
  });

  it('draws as many fee rows as the engine charges fees', () => {
    for (const scope of ['per_member', 'per_family'] as const) {
      for (const n of [0, 1, 2, 3]) {
        expect(membershipFeeRowSlots(scope, people(n))).toHaveLength(membershipFeeUnits(scope, n));
      }
    }
  });

  it('a per_member plan covering nobody still owes one fee: one row with no member', () => {
    expect(membershipFeeRowSlots('per_member', [])).toEqual([{ member_id: null, member_name: null, family: false, own_adjustment: null }]);
  });

  it('an unknown or absent scope reads as the default, per_family', () => {
    expect(membershipFeeRowSlots(null, people(2))[0].family).toBe(true);
    expect(membershipFeeRowSlots('bogus', people(2))).toHaveLength(1);
  });
});

describe('Members App — the scope note beside a held plan', () => {
  it('per_member carries the fee count', () => {
    expect(planFeeScopeNote({ membership_fee_scope: 'per_member', membership_fee_units: 3 }))
      .toEqual({ key: 'plan_fee_per_member', values: { count: 3 } });
  });
  it('per_family is one fee', () => {
    expect(planFeeScopeNote({ membership_fee_scope: 'per_family', membership_fee_units: 1 }))
      .toEqual({ key: 'plan_fee_per_family', values: { count: 1 } });
  });
  it('a response without the field says nothing', () => {
    expect(planFeeScopeNote({})).toBeNull();
  });
});

// #2945 — each per-member fee row reads, prices and saves its own Direct Discount.
describe('Admin — per-member fee row adjustments (#2945, #4338 stage 2)', () => {
  const ben = [
    { member_id: 1, name: 'Xavier', fee_direct_adjustment_action: 'percentage_discount', fee_direct_adjustment_value: '50.00' },
    { member_id: 2, name: 'Test1', fee_direct_adjustment_action: null },
    { member_id: 3, name: 'Test2', fee_direct_adjustment_action: 'fixed_price', fee_direct_adjustment_value: '20.00' },
    { member_id: 4, name: 'Test3', fee_direct_adjustment_action: 'no_adjustment', fee_direct_adjustment_value: null },
  ];
  const slots = membershipFeeRowSlots('per_member', ben);
  const shared = { action: 'percentage_discount' as const, value: '10' };

  it('a row reads its own adjustment, else the shared one', () => {
    expect(slots.map((s) => feeRowAdjustment(s, shared))).toEqual([
      { action: 'percentage_discount', value: '50' }, shared,
      { action: 'fixed_price', value: '20' }, { action: '', value: '' },
    ]);
  });

  it('a row with its own discount reads its own server price', () => {
    expect(feeRowFinalPrice(slots[0], 40, { 1: 25 })).toBe(25);
    expect(feeRowFinalPrice(slots[1], 40, { 1: 25 })).toBe(40);
  });

  it('Save sends only the rows that changed, each with its own pair', () => {
    const initial = slots.map((s) => feeRowAdjustment(s, shared));
    const typed = [...initial];
    typed[1] = { action: 'waive', value: '' };
    expect(feeMemberAdjustmentsPayload(slots, initial, typed)).toEqual([
      { member_id: 2, direct_adjustment_action: 'waive', direct_adjustment_value: null },
    ]);
    expect(feeMemberAdjustmentsPayload(slots, initial, initial)).toEqual([]);
    expect(feeMemberAdjustmentsPayload(membershipFeeRowSlots('per_family', ben), [shared], [shared])).toBeNull();
  });
});
