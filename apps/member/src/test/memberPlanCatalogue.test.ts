import { describe, expect, it } from 'vitest';
import {
  assignErrorKey, choosingOwesNothing, planFinalPrice, planFinalPriceText, planFrequencyKey,
  planPriceText, planPromotionBenefitNote, planPromotionDurationNote, type MemberPlanOffer,
} from '../lib/memberPlanCatalogue';
import { DEFAULT_GYM_FORMAT } from '../lib/gymFormat';

// #1122 §1–§6 — the decide half of Add Plan: keys and formatting only.

const plan: MemberPlanOffer = {
  id: 7, name: 'Premium', description: null, price_incl_tax: 100, tax_included: true,
  billing_interval: 1, billing_unit: 'month',
  promotions: [
    { id: 3, name: 'Half off', benefit: { action: 'percentage_discount', value: 50 }, duration_months: 3, final_price_incl_tax: 50 },
    { id: 4, name: 'First month free', benefit: { action: 'waive', value: null }, duration_months: 1, final_price_incl_tax: 0 },
  ],
};

describe('memberPlanCatalogue', () => {
  it('reads the cadence under the one frequency map, and spells an unknown pair as nothing', () => {
    expect(planFrequencyKey(plan)).toBe('membership.frequency.month');
    expect(planFrequencyKey({ billing_interval: 4, billing_unit: 'week' })).toBe('membership.frequency.four_weeks');
    expect(planFrequencyKey({ billing_interval: 2, billing_unit: 'month' })).toBeNull();
    expect(planFrequencyKey({ billing_interval: null, billing_unit: null })).toBeNull();
  });

  it('formats the catalogue price and the applied Promotion\'s own final price, never computing one', () => {
    expect(planPriceText(plan, DEFAULT_GYM_FORMAT)).toMatch(/100/);
    expect(planPriceText({ price_incl_tax: null }, DEFAULT_GYM_FORMAT)).toBeNull();
    expect(planFinalPrice(plan, null)).toBe(100);
    expect(planFinalPrice(plan, 3)).toBe(50);
    expect(planFinalPrice(plan, 999)).toBe(100);
    expect(planFinalPriceText(plan, 4, DEFAULT_GYM_FORMAT)).toMatch(/0/);
  });

  it('words a Promotion with the Products\' own keys, and its duration in months', () => {
    expect(planPromotionBenefitNote(plan.promotions[0], DEFAULT_GYM_FORMAT)).toEqual({ key: 'membership.promotion_benefit_percentage', values: { value: '50' } });
    expect(planPromotionBenefitNote(plan.promotions[1], DEFAULT_GYM_FORMAT)).toEqual({ key: 'membership.promotion_benefit_waive' });
    expect(planPromotionDurationNote(plan.promotions[0])).toEqual({ key: 'membership.promotion_duration_months', values: { count: 3 } });
    expect(planPromotionDurationNote({ ...plan.promotions[0], duration_months: null })).toBeNull();
  });

  it('knows when a choice owes nothing, and which key a refusal reads under', () => {
    expect(choosingOwesNothing(plan, null)).toBe(false);
    expect(choosingOwesNothing(plan, 4)).toBe(true);
    expect(assignErrorKey('active_plan_exists')).toBe('membership.add_plan_replace_body');
    expect(assignErrorKey('plan_pending_payment')).toBe('membership.add_plan_pending_error');
    expect(assignErrorKey('whatever')).toBe('membership.add_plan_error');
  });
});

// #4183 — Billing & Duration as one member-facing sentence: zero parts dropped,
// prepaid read as the first slice of the paid duration, the unit from the cadence.
import { planDurationParts, planDurationUnit } from '../lib/memberPlanCatalogue';

describe('planDurationParts', () => {
  const bd = (free: number, paid: number, prepaid: number, bonus: number) =>
    ({ free_periods: free, paid_periods: paid, prepaid_periods: prepaid, bonus_periods: bonus });

  it('drops every zero part, so an all-zero plan has no summary', () => {
    expect(planDurationParts(bd(0, 0, 0, 0))).toEqual([]);
  });

  it('reads 12 prepaid + 3 bonus as prepaid then extra free, with no paid remainder', () => {
    expect(planDurationParts(bd(0, 12, 12, 3))).toEqual([
      { kind: 'prepaid', count: 12 }, { kind: 'bonus', count: 3 },
    ]);
  });

  it('keeps the cycle order and splits the paid duration around its prepaid slice', () => {
    expect(planDurationParts(bd(1, 12, 3, 2))).toEqual([
      { kind: 'free', count: 1 }, { kind: 'prepaid', count: 3 },
      { kind: 'paid', count: 9 }, { kind: 'bonus', count: 2 },
    ]);
  });

  it('never invents time: a prepaid count above the paid duration is bounded by it', () => {
    expect(planDurationParts(bd(0, 2, 5, 0))).toEqual([{ kind: 'prepaid', count: 2 }]);
  });

  it('counts in the plan’s own billing period', () => {
    expect(planDurationUnit({ billing_interval: 1, billing_unit: 'month' })).toBe('month');
    expect(planDurationUnit({ billing_interval: 4, billing_unit: 'week' })).toBe('four_weeks');
    expect(planDurationUnit({ billing_interval: 1, billing_unit: 'year' })).toBe('year');
    expect(planDurationUnit({ billing_interval: 2, billing_unit: 'month' })).toBe('period');
    expect(planDurationUnit({ billing_interval: null, billing_unit: null })).toBe('period');
  });
});
