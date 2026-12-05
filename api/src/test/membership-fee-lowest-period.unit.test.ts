// #3960 stage 1 — the Membership Fee of each period is the lowest applicable one: a period the
// Plan's own Free / Bonus period waives is €0.00 even when a Membership Fee Promotion governs it
// at a positive price, and a Promotion's Pay Beforehand lump is the sum of each prepaid period's
// own resolved price (never their average). The engine is the one place this is decided, so the
// forecasts, the Initial Payment and the persisted obligations agree. Pure: no DB, no HTTP.

import { describe, expect, it } from 'vitest';
import {
  MembershipFeeContext, SimulationAssignment, SimulationPromotion, resolveMembershipFee,
} from '../domain/billingSimulation';
import { computeAssignmentBillingEventSimulation } from '../domain/assignmentBillingEventSimulation';
import { NO_PERSONAL_FEE_BENEFIT } from '../domain/personalFeeBenefit';
import { NO_PLAN_DURATION, toPlanDuration } from '../domain/planDuration';

const MONTHLY = { interval: 1, unit: 'month' as const };

const fixedPrice = (appliedAt: string, over: Partial<SimulationPromotion> = {}): SimulationPromotion => ({
  name: 'Fixed', appliedAt, revokedAt: null,
  freeMonths: 0, paidMonths: 4, payBeforehandMonths: 4, bonusMonths: 0,
  membershipFeeBenefits: [{
    action: 'fixed_price', value: 10, enabled: true, durationMonths: 3, durationUnit: 'billing_periods',
  }],
  grants: [],
  ...over,
} as SimulationPromotion);

function assignment(over: Partial<SimulationAssignment> = {}): SimulationAssignment {
  return {
    userMembershipId: 1, planName: 'Plan', startsAt: '2027-01-01', endsAt: null,
    membershipFeePrice: 100, recurringInterval: 1, recurringUnit: 'month',
    promotions: [], services: [], planBenefits: [],
    planDuration: NO_PLAN_DURATION, personalFeeBenefit: NO_PERSONAL_FEE_BENEFIT,
    ...over,
  } as SimulationAssignment;
}

const feeCharges = (a: SimulationAssignment, count = 3) =>
  computeAssignmentBillingEventSimulation({ assignment: a, from: a.startsAt }).dates
    .flatMap((g) => g.lines.filter((l) => l.kind === 'membership_fee').map((l) => [g.date, l.actual_charge] as const))
    .slice(0, count);

describe('the issue\'s example: Plan Free Period overlapping a fixed-price Pay Beforehand lump', () => {
  // Regular €100; Plan Free Period = 1; Promotion €10 for 3 periods, Paid 4, Pay Beforehand 4.
  const a = assignment({
    planDuration: toPlanDuration(1, 0, 0, 0, MONTHLY, false),
    promotions: [fixedPrice('2027-01-01')],
  });

  it('collects 0 + 10 + 10 + 100 = €120 up front', () => {
    const charge = resolveMembershipFee(100, '2027-01-01', a as MembershipFeeContext);
    expect(charge.amount).toBe(120);
    expect(charge.prepaidPeriods).toBe(4);
    expect(charge.prepaidBreakdown?.map((p) => [p.amount, p.source])).toEqual([
      [0, 'plan_waiver'], [10, 'promotion'], [10, 'promotion'], [100, 'regular'],
    ]);
  });

  it('charges no covered period again and resumes at the regular price', () => {
    expect(feeCharges(a)).toEqual([['2027-01-01', 120], ['2027-05-01', 100]]);
  });
});

describe('the lowest applicable fee, period by period', () => {
  it('the Plan\'s Free Period beats a Promotion\'s positive price', () => {
    const charge = resolveMembershipFee(100, '2027-01-15', {
      startsAt: '2027-01-01', planDuration: toPlanDuration(2, 0, 0, 0, MONTHLY, false),
      personalFeeBenefit: NO_PERSONAL_FEE_BENEFIT,
      promotions: [fixedPrice('2027-01-01', { payBeforehandMonths: 0 })],
    });
    expect(charge.amount).toBe(0);
    expect(charge.benefits).toEqual([expect.objectContaining({ source: 'membership_plan', action: 'waive', period_status: 'free_plan' })]);
  });

  it('the Promotion\'s price stands where the Plan charges the regular fee', () => {
    const charge = resolveMembershipFee(100, '2027-03-15', {
      startsAt: '2027-01-01', planDuration: toPlanDuration(2, 0, 0, 0, MONTHLY, false),
      personalFeeBenefit: NO_PERSONAL_FEE_BENEFIT,
      promotions: [fixedPrice('2027-01-01', { payBeforehandMonths: 0 })],
    });
    expect(charge.amount).toBe(10);
    expect(charge.benefits[0]).toMatchObject({ source: 'promotion', action: 'fixed_price' });
  });

  it('a Plan Bonus period waives a period the Promotion prices', () => {
    // Paid 1 then Bonus 1: the second month is the Plan's bonus.
    const charge = resolveMembershipFee(100, '2027-02-10', {
      startsAt: '2027-01-01', planDuration: toPlanDuration(0, 1, 1, 0, MONTHLY, false),
      personalFeeBenefit: NO_PERSONAL_FEE_BENEFIT,
      promotions: [fixedPrice('2027-01-01', { payBeforehandMonths: 0 })],
    });
    expect(charge.amount).toBe(0);
    expect(charge.periodStatus).toBe('bonus_plan');
  });

  it('a Personal Membership Fee Benefit still stacks on the resolved lump', () => {
    const charge = resolveMembershipFee(100, '2027-01-01', {
      startsAt: '2027-01-01', planDuration: toPlanDuration(1, 0, 0, 0, MONTHLY, false),
      personalFeeBenefit: { action: 'percentage_discount', value: 50 },
      promotions: [fixedPrice('2027-01-01')],
    });
    expect(charge.amount).toBe(60);
    expect(charge.prepaidBreakdown?.map((p) => p.amount)).toEqual([0, 5, 5, 50]);
  });

  it('with no Plan waiver the lump is the Promotion\'s own, unchanged', () => {
    expect(feeCharges(assignment({ promotions: [fixedPrice('2027-01-01')] }), 2))
      .toEqual([['2027-01-01', 130], ['2027-05-01', 100]]);
  });
});

describe('an aligned first charge prices each prepaid period at its own price', () => {
  // Joined on the 5th of a month (before the 15th): the prorated stretch is the lump's first
  // period at its own €10, never the lump's average.
  it('prorates the first period and collects the others at their own prices', () => {
    const a = assignment({
      startsAt: '2026-12-05', alignTo: '2026-12-01',
      promotions: [fixedPrice('2026-12-05')],
    });
    // 27/31 × 10 = 8.71, then January €10, February €10, March €100.
    expect(feeCharges(a, 2)).toEqual([['2026-12-05', 128.71], ['2027-04-01', 100]]);
  });
});
