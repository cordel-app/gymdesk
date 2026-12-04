// #3934 — the Promotion card's Membership Fee Simulation is the cash flow: every Pay Beforehand
// period is collected on the first of them, each at its own price, the later ones show €0.00, and a
// Free period is never part of the lump. The breakdown comes from the same rule the billing engine
// collects with (`promotionPrepaidLumpPeriods()`), checked here against the engine's own charges.
// Pure: no DB, no HTTP.

import { describe, expect, it } from 'vitest';
import { computePromotionTimeline, promotionCashFlow } from '../domain/promotionTimeline';
import { SimulationAssignment, SimulationPromotion } from '../domain/billingSimulation';
import { computeAssignmentBillingEventSimulation } from '../domain/assignmentBillingEventSimulation';
import { NO_PERSONAL_FEE_BENEFIT } from '../domain/personalFeeBenefit';
import { NO_PLAN_DURATION } from '../domain/planDuration';

const cashFlow = (cfg: Parameters<typeof computePromotionTimeline>[0]) =>
  promotionCashFlow(computePromotionTimeline(cfg, '2026-01-01')).periods;

describe('promotionCashFlow (#3934)', () => {
  it('without a Free Period, period 1 collects all four prepaid periods and the next three are covered', () => {
    const periods = cashFlow({ freeMonths: 0, paidMonths: 6, payBeforehandMonths: 4, bonusMonths: 0 });
    expect(periods[0].prepaidLump).toEqual([{ count: 4, billingAction: null, billingValue: null }]);
    expect(periods.slice(1, 4).map((p) => p.prepaidCovered)).toEqual([true, true, true]);
    expect(periods.slice(4).map((p) => [p.status, p.prepaidLump, p.prepaidCovered]))
      .toEqual([['pay_promotion', undefined, undefined], ['pay_promotion', undefined, undefined], ['pay_regular', undefined, undefined]]);
  });

  it('after a Free Period, the lump sits on period 2 and combines promotional and regular prices', () => {
    const periods = cashFlow({
      freeMonths: 1, paidMonths: 6, payBeforehandMonths: 4, bonusMonths: 0,
      membershipFeeAction: 'percentage_discount', membershipFeeValue: 50,
      membershipFeeEnabled: true, membershipFeeDurationMonths: 3,
    });
    expect(periods.map((p) => p.status)).toEqual([
      'free_promotion', 'prepaid_promotion', 'prepaid_promotion', 'prepaid_promotion', 'prepaid_promotion',
      'pay_promotion', 'pay_promotion', 'pay_regular',
    ]);
    // The Free period is unchanged and never part of the lump.
    expect(periods[0].prepaidLump).toBeUndefined();
    expect(periods[0].prepaidCovered).toBeUndefined();
    expect(periods[1].prepaidLump).toEqual([
      { count: 2, billingAction: 'percentage_discount', billingValue: 50 },
      { count: 2, billingAction: null, billingValue: null },
    ]);
    expect(periods.slice(2, 5).every((p) => p.prepaidCovered)).toBe(true);
    expect(periods.slice(5).some((p) => p.prepaidLump || p.prepaidCovered)).toBe(false);
  });

  it('a single Pay Beforehand period is that period\'s own charge, unchanged', () => {
    const periods = cashFlow({ freeMonths: 0, paidMonths: 2, payBeforehandMonths: 1, bonusMonths: 0 });
    expect(periods.some((p) => p.prepaidLump || p.prepaidCovered)).toBe(false);
  });

  it('the breakdown is what the billing engine collects on that date, and no prepaid period is charged twice', () => {
    const promo = {
      name: 'Prepaid offer', appliedAt: '2026-01-01', revokedAt: null,
      freeMonths: 1, paidMonths: 6, payBeforehandMonths: 4, bonusMonths: 0,
      membershipFeeBenefits: [{ action: 'percentage_discount', value: 50, enabled: true, durationMonths: 3 }],
      grants: [],
    } as unknown as SimulationPromotion;
    const a: SimulationAssignment = {
      userMembershipId: 1, planName: 'Plan', startsAt: '2026-01-01', endsAt: null,
      membershipFeePrice: 70, recurringInterval: 1, recurringUnit: 'month',
      promotions: [promo], services: [], planBenefits: [],
      planDuration: NO_PLAN_DURATION, personalFeeBenefit: NO_PERSONAL_FEE_BENEFIT,
    } as SimulationAssignment;
    const charges = computeAssignmentBillingEventSimulation({ assignment: a, from: '2026-01-01' }).dates
      .flatMap((g) => g.lines.filter((l) => l.kind === 'membership_fee').map((l) => [g.date, l.actual_charge] as const))
      .filter(([, amount]) => amount > 0)
      .slice(0, 3);
    // 2 × (70 × 50%) + 2 × 70 on period 2, nothing on periods 3–5, then the paid periods one at a time.
    expect(charges).toEqual([['2026-02-01', 210], ['2026-06-01', 70], ['2026-07-01', 70]]);
  });
});
