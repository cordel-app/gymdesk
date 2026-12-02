// #3753 — the Membership Fee row's Applied Promotion / Promotion Benefit columns.
import { describe, expect, it } from 'vitest';
import { membershipFeePromotionColumns } from '@/lib/membershipFeePromotions';

describe('membershipFeePromotionColumns', () => {
  it('names a Promotion whose Free Period the engine applied, worded as the period', () => {
    const out = membershipFeePromotionColumns(
      [{ name: 'Free month', action: 'waive', value: null, period_status: 'free_promotion' }], [],
    );
    expect(out.names).toEqual(['Free month']);
    expect(out.benefits).toEqual([{ kind: 'period', periodStatus: 'free_promotion' }]);
  });

  it('words a discount the engine applied as its treatment', () => {
    const out = membershipFeePromotionColumns(
      [{ name: 'Twenty off', action: 'percentage_discount', value: 20, period_status: 'pay_promotion' }], [],
    );
    expect(out.benefits).toEqual([{ kind: 'treatment', action: 'percentage_discount', value: 20 }]);
  });

  it('keeps a configured fee benefit not pricing this cycle, without repeating one the engine named', () => {
    const out = membershipFeePromotionColumns(
      [{ name: 'A', action: 'waive', value: null, period_status: 'free_promotion' }],
      [
        { promotion_name: 'A', benefits: [{ action: 'percentage_discount', value: 10 }] },
        { promotion_name: 'B', benefits: [{ action: 'fixed_discount', value: 5 }] },
      ],
    );
    expect(out.names).toEqual(['A', 'B']);
    expect(out.benefits).toEqual([
      { kind: 'period', periodStatus: 'free_promotion' },
      { kind: 'treatment', action: 'fixed_discount', value: 5 },
    ]);
  });

  it('is empty when no Promotion touches the fee', () => {
    expect(membershipFeePromotionColumns(null, [])).toEqual({ names: [], benefits: [] });
  });
});
