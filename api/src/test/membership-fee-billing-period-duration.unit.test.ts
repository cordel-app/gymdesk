import { describe, expect, it } from 'vitest';
import {
  MembershipFeeContext,
  SimulationPromotion,
  alignedFeeStretch,
  makeAlignedFeeResolver,
  resolveMembershipFee,
} from '../domain/billingSimulation';
import { NO_PERSONAL_FEE_BENEFIT } from '../domain/personalFeeBenefit';
import { toPlanDuration } from '../domain/planDuration';
import { computePromotionTimeline } from '../domain/promotionTimeline';
import {
  membershipFeeBenefitWindowEnd,
  toMembershipFeeDurationUnit,
} from '../domain/membershipFeeBenefitWindow';
import type { MembershipFeeBenefit } from '../domain/promotionApplication';

// #3777 — a Membership Fee Benefit whose Duration counts the assigned plan's billing periods.
// The scenarios are the owner's answer on the issue: independent of Free / Paid / Bonus, the
// prorated first stretch discounted, the cycle midpoint deciding whether it consumes a period, the
// Promotion timeline still capping the discount, and pre-#3777 applications unchanged.

const MONTHLY = { interval: 1, unit: 'month' as const };
const FOUR_WEEKS = { interval: 4, unit: 'week' as const };
const REGULAR = 40;

function fee(durationMonths: number | null, durationUnit: MembershipFeeBenefit['durationUnit'] = 'billing_periods'): MembershipFeeBenefit {
  return { action: 'percentage_discount', value: 50, enabled: true, durationMonths, durationUnit };
}

function promotion(over: Partial<SimulationPromotion> = {}): SimulationPromotion {
  return {
    name: 'Promo', appliedAt: '2026-01-01', revokedAt: null,
    freeMonths: 0, paidMonths: 0, payBeforehandMonths: 0, bonusMonths: 0,
    membershipFeeBenefits: [], grants: [], ...over,
  };
}

function context(over: Partial<MembershipFeeContext> = {}, cadence = MONTHLY): MembershipFeeContext {
  return {
    startsAt: '2026-01-01',
    planDuration: toPlanDuration(0, 0, 0, 0, cadence, false),
    personalFeeBenefit: NO_PERSONAL_FEE_BENEFIT,
    promotions: [],
    ...over,
  };
}

const amountOn = (date: string, ctx: MembershipFeeContext) => resolveMembershipFee(REGULAR, date, ctx).amount;

describe('membershipFeeBenefitWindowEnd', () => {
  it('a start on a grid date opens the first of N whole periods', () => {
    expect(membershipFeeBenefitWindowEnd(MONTHLY, '2026-01-01', 3)).toBe('2026-04-01');
  });

  it('monthly: a start before the 15th consumes the current period', () => {
    // The Jan stretch is period 1, then Feb and Mar.
    expect(membershipFeeBenefitWindowEnd(MONTHLY, '2026-01-14', 3)).toBe('2026-04-01');
  });

  it('monthly: a start on the 15th or later does not consume a period', () => {
    // The Jan stretch is free of the count, then Feb, Mar and Apr.
    expect(membershipFeeBenefitWindowEnd(MONTHLY, '2026-01-15', 3)).toBe('2026-05-01');
    expect(membershipFeeBenefitWindowEnd(MONTHLY, '2026-02-20', 1)).toBe('2026-04-01');
  });

  it('4 weeks: the midpoint is two weeks into the gym grid cycle', () => {
    // Grid dates: 2026-11-02, 2026-11-30, 2026-12-28, 2027-01-25.
    expect(membershipFeeBenefitWindowEnd(FOUR_WEEKS, '2026-11-15', 2)).toBe('2026-12-28');
    expect(membershipFeeBenefitWindowEnd(FOUR_WEEKS, '2026-11-16', 2)).toBe('2027-01-25');
  });
});

describe('toMembershipFeeDurationUnit', () => {
  it('reads a snapshot written before #3777 as months', () => {
    expect(toMembershipFeeDurationUnit(undefined)).toBe('months');
    expect(toMembershipFeeDurationUnit('months')).toBe('months');
    expect(toMembershipFeeDurationUnit('billing_periods')).toBe('billing_periods');
  });
});

describe('resolveMembershipFee — Duration in billing periods', () => {
  it('applies with no Free / Paid / Bonus, for exactly N periods', () => {
    const ctx = context({ promotions: [promotion({ membershipFeeBenefits: [fee(3)] })] });
    expect(amountOn('2026-01-01', ctx)).toBe(20);
    expect(amountOn('2026-02-01', ctx)).toBe(20);
    expect(amountOn('2026-03-01', ctx)).toBe(20);
    expect(amountOn('2026-04-01', ctx)).toBe(REGULAR);
  });

  it('counts the 4-weekly plan periods, not months', () => {
    const ctx = context({
      startsAt: '2026-11-02',
      promotions: [promotion({ appliedAt: '2026-11-02', membershipFeeBenefits: [fee(2)] })],
    }, FOUR_WEEKS);
    expect(amountOn('2026-11-02', ctx)).toBe(20);
    expect(amountOn('2026-11-30', ctx)).toBe(20);
    expect(amountOn('2026-12-28', ctx)).toBe(REGULAR);
  });

  it('discounts the prorated stretch; a first-half start consumes a period', () => {
    const ctx = context({
      startsAt: '2026-01-10',
      promotions: [promotion({ appliedAt: '2026-01-10', membershipFeeBenefits: [fee(1)] })],
    });
    expect(amountOn('2026-01-10', ctx)).toBe(20);
    expect(amountOn('2026-02-01', ctx)).toBe(REGULAR);
  });

  it('discounts the prorated stretch; a second-half start does not consume a period', () => {
    const ctx = context({
      startsAt: '2026-01-20',
      promotions: [promotion({ appliedAt: '2026-01-20', membershipFeeBenefits: [fee(1)] })],
    });
    expect(amountOn('2026-01-20', ctx)).toBe(20);
    expect(amountOn('2026-02-01', ctx)).toBe(20);
    expect(amountOn('2026-03-01', ctx)).toBe(REGULAR);
  });

  it('2 Free + 2 Paid with 3 periods: Free waived, Paid 1 discounted, Paid 2 regular', () => {
    const ctx = context({
      promotions: [promotion({ freeMonths: 2, paidMonths: 2, membershipFeeBenefits: [fee(3)] })],
    });
    expect(amountOn('2026-01-01', ctx)).toBe(0);
    expect(amountOn('2026-02-01', ctx)).toBe(0);
    expect(amountOn('2026-03-01', ctx)).toBe(20);
    expect(amountOn('2026-04-01', ctx)).toBe(REGULAR);
    expect(amountOn('2026-05-01', ctx)).toBe(REGULAR);
  });

  it('5 Paid with 3 periods: the first 3 discounted, the last 2 regular', () => {
    const ctx = context({ promotions: [promotion({ paidMonths: 5, membershipFeeBenefits: [fee(3)] })] });
    expect(['2026-01-01', '2026-02-01', '2026-03-01'].map((d) => amountOn(d, ctx))).toEqual([20, 20, 20]);
    expect(['2026-04-01', '2026-05-01'].map((d) => amountOn(d, ctx))).toEqual([REGULAR, REGULAR]);
  });

  it('never outlasts a configured timeline', () => {
    const ctx = context({ promotions: [promotion({ paidMonths: 1, membershipFeeBenefits: [fee(6)] })] });
    expect(amountOn('2026-01-01', ctx)).toBe(20);
    expect(amountOn('2026-02-01', ctx)).toBe(REGULAR);
  });

  it('a null Duration with no timeline discounts nothing', () => {
    const ctx = context({ promotions: [promotion({ membershipFeeBenefits: [fee(null)] })] });
    expect(amountOn('2026-01-01', ctx)).toBe(REGULAR);
  });

  it('reports the Duration on the benefit line, in the plan cadence', () => {
    const ctx = context({ promotions: [promotion({ membershipFeeBenefits: [fee(3)] })] });
    const [benefit] = resolveMembershipFee(REGULAR, '2026-01-01', ctx).benefits;
    expect(benefit).toMatchObject({ source: 'promotion', action: 'percentage_discount', duration: { count: 3, unit: 'month' } });
  });
});

describe('makeAlignedFeeResolver — the prorated first stretch on the billing calendar', () => {
  function resolver(startsAt: string, periods: number, cadence = MONTHLY, alignTo = '2026-01-01') {
    const ctx = context({
      startsAt,
      promotions: [promotion({ appliedAt: startsAt, membershipFeeBenefits: [fee(periods)] })],
    }, cadence);
    const stretch = alignedFeeStretch(startsAt, alignTo, cadence.interval, cadence.unit);
    return makeAlignedFeeResolver(REGULAR, ctx, stretch, cadence);
  }

  it('a start before the 15th: the stretch is the first period', () => {
    const fee = resolver('2026-01-10', 2);
    expect(fee('2026-01-10', 0).benefits.some((b) => b.source === 'promotion')).toBe(true);
    expect(fee('2026-02-01', 1).amount).toBe(20);
    expect(fee('2026-03-01', 2).amount).toBe(REGULAR);
  });

  it('a start on or after the 15th: the stretch is discounted and consumes nothing', () => {
    const fee = resolver('2026-01-20', 2);
    expect(fee('2026-01-20', 0).benefits.some((b) => b.source === 'promotion')).toBe(true);
    expect(fee('2026-02-01', 1).amount).toBe(20);
    expect(fee('2026-03-01', 2).amount).toBe(20);
    expect(fee('2026-04-01', 3).amount).toBe(REGULAR);
  });

  it('4 weeks: two weeks into the gym cycle consumes nothing', () => {
    const fee = resolver('2026-11-16', 1, FOUR_WEEKS, '2026-11-02');
    expect(fee('2026-11-30', 1).amount).toBe(20);
    expect(fee('2026-12-28', 2).amount).toBe(REGULAR);
  });
});

describe('resolveMembershipFee — applications made before #3777 keep months', () => {
  it('a months Duration on a Promotion with no timeline still discounts nothing', () => {
    const ctx = context({ promotions: [promotion({ membershipFeeBenefits: [fee(3, 'months')] })] });
    expect(amountOn('2026-01-01', ctx)).toBe(REGULAR);
  });

  it('a months Duration inside a timeline prices as before', () => {
    const ctx = context({ promotions: [promotion({ paidMonths: 5, membershipFeeBenefits: [fee(2, 'months')] })] });
    expect(amountOn('2026-01-01', ctx)).toBe(20);
    expect(amountOn('2026-02-01', ctx)).toBe(20);
    expect(amountOn('2026-03-01', ctx)).toBe(REGULAR);
  });
});

describe('computePromotionTimeline — the Promotion screen preview', () => {
  it('shows the discounted periods of a Duration on a Promotion with no timeline', () => {
    const { periods } = computePromotionTimeline({
      freeMonths: 0, paidMonths: 0, payBeforehandMonths: 0, bonusMonths: 0,
      membershipFeeAction: 'percentage_discount', membershipFeeValue: 50, membershipFeeEnabled: true,
      membershipFeeDurationMonths: 2, membershipFeeDurationUnit: 'billing_periods',
    }, '2026-01-01');
    expect(periods.map((p) => [p.status, p.billingAction])).toEqual([
      ['pay_promotion', 'percentage_discount'],
      ['pay_promotion', 'percentage_discount'],
      ['pay_regular', null],
    ]);
  });
});
