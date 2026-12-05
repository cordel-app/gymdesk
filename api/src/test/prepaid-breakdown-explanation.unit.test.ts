// #3960 stage 2 — the Membership Fee line that collects a Promotion's Pay Beforehand lump says
// which full prepaid periods it pays for: how many, at which price, and what decided each price.
// The engine reports it (`prepaid_breakdown`) and every shape a surface reads carries it, so the
// Initial Payment and the simulations explain the same figures they charge. Pure: no DB, no HTTP.

import { describe, expect, it } from 'vitest';
import {
  SimulationAssignment, SimulationLine, SimulationPromotion, groupPrepaidParts,
} from '../domain/billingSimulation';
import { computeAssignmentBillingEventSimulation } from '../domain/assignmentBillingEventSimulation';
import { lineFromSimulation } from '../domain/billingEventLines';
import { splitPrepaidMembershipFees } from '../domain/initialPaymentWaiver';
import { chargeLineView, initialPaymentBreakdown } from '../domain/checkoutSummary';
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

const feeLines = (a: SimulationAssignment) =>
  computeAssignmentBillingEventSimulation({ assignment: a, from: a.startsAt }).dates
    .flatMap((g) => g.lines.filter((l) => l.kind === 'membership_fee').map((l) => ({ date: g.date, line: l })));

const explainedSum = (line: { prepaid_breakdown?: { periods: number; amount: number }[] | null }) =>
  Math.round((line.prepaid_breakdown ?? []).reduce((sum, g) => sum + g.periods * g.amount, 0) * 100) / 100;

describe('groupPrepaidParts()', () => {
  it('groups consecutive periods that resolve alike, in period order', () => {
    expect(groupPrepaidParts([
      { on: '2027-01-01', amount: 0, source: 'plan_waiver' },
      { on: '2027-02-01', amount: 10, source: 'promotion' },
      { on: '2027-03-01', amount: 10, source: 'promotion' },
      { on: '2027-04-01', amount: 100, source: 'regular' },
    ])).toEqual([
      { source: 'plan_waiver', periods: 1, amount: 0 },
      { source: 'promotion', periods: 2, amount: 10 },
      { source: 'regular', periods: 1, amount: 100 },
    ]);
  });

  it('never merges periods apart from each other or priced differently', () => {
    expect(groupPrepaidParts([
      { on: 'a', amount: 10, source: 'promotion' },
      { on: 'b', amount: 100, source: 'regular' },
      { on: 'c', amount: 10, source: 'promotion' },
      { on: 'd', amount: 20, source: 'promotion' },
    ]).map((g) => [g.source, g.periods, g.amount])).toEqual([
      ['promotion', 1, 10], ['regular', 1, 100], ['promotion', 1, 10], ['promotion', 1, 20],
    ]);
  });
});

describe('the issue\'s example on a line: 1 free Plan period + 2 at €10 + 1 at €100', () => {
  const a = assignment({
    planDuration: toPlanDuration(1, 0, 0, 0, MONTHLY, false),
    promotions: [fixedPrice('2027-01-01')],
  });

  it('the €120 line states the four periods it collects, and they sum to its charge', () => {
    const [first, next] = feeLines(a);
    expect(first.line.actual_charge).toBe(120);
    expect(first.line.prepaid_breakdown).toEqual([
      { source: 'plan_waiver', periods: 1, amount: 0 },
      { source: 'promotion', periods: 2, amount: 10 },
      { source: 'regular', periods: 1, amount: 100 },
    ]);
    expect(explainedSum(first.line)).toBe(first.line.actual_charge);
    // The first ordinary charge after the lump explains nothing.
    expect(next.line.actual_charge).toBe(100);
    expect(next.line.prepaid_breakdown ?? null).toBeNull();
  });

  it('follows the configuration, not the example: another price, count and Plan duration', () => {
    const other = assignment({
      membershipFeePrice: 80,
      planDuration: toPlanDuration(2, 0, 0, 0, MONTHLY, false),
      promotions: [fixedPrice('2027-01-01', {
        paidMonths: 6, payBeforehandMonths: 6,
        membershipFeeBenefits: [{ action: 'percentage_discount', value: 50, enabled: true, durationMonths: 4, durationUnit: 'billing_periods' }],
      } as Partial<SimulationPromotion>)],
    });
    const [first] = feeLines(other);
    expect(first.line.prepaid_breakdown).toEqual([
      { source: 'plan_waiver', periods: 2, amount: 0 },
      { source: 'promotion', periods: 2, amount: 40 },
      { source: 'regular', periods: 2, amount: 80 },
    ]);
    expect(explainedSum(first.line)).toBe(first.line.actual_charge);
  });

  it('a Plan\'s own Pre-paid Duration has no per-period breakdown: it is N × the regular fee', () => {
    const [first] = feeLines(assignment({ planDuration: toPlanDuration(0, 3, 0, 3, MONTHLY, false) }));
    expect(first.line.prepaid_periods).toBe(3);
    expect(first.line.actual_charge).toBe(300);
    expect(first.line.prepaid_breakdown ?? null).toBeNull();
  });
});

describe('a prorated first stretch is explained apart from the full prepaid periods', () => {
  // Joined on the 5th of a month, on a schedule anchored on the 1st: the stretch is the lump's
  // first period, prorated; the breakdown lists only the full periods collected with it.
  const a = assignment({
    startsAt: '2026-12-05', alignTo: '2026-12-01',
    promotions: [fixedPrice('2026-12-05')],
  } as Partial<SimulationAssignment>);

  it('the breakdown is the lump without the prorated period, and sums to the prepaid amount', () => {
    const [first] = feeLines(a);
    const split = first.line.fee_split;
    expect(split?.prorated).toBeTruthy();
    expect(first.line.prepaid_breakdown).toEqual([
      { source: 'promotion', periods: 2, amount: 10 },
      { source: 'regular', periods: 1, amount: 100 },
    ]);
    expect(explainedSum(first.line)).toBe(split!.prepaid!.amount);
    expect(Math.round((split!.prorated!.amount + split!.prepaid!.amount) * 100) / 100).toBe(first.line.actual_charge);
  });

  it('the Initial Payment keeps it on the prepayment line when the fee is split in two', () => {
    const [first] = feeLines(a);
    const row = lineFromSimulation(first.line as unknown as SimulationLine, { position: 0, taxRatePercent: 21 } as never);
    expect(row.prepaid_breakdown).toEqual(first.line.prepaid_breakdown);
    const { lines } = splitPrepaidMembershipFees([{ ...row, line_key: 'fee:1' }]);
    expect(lines).toHaveLength(2);
    expect(lines[0].prepaid_breakdown ?? null).toBeNull();
    expect(lines[1].line_key).toBe('fee:1:prepaid');
    expect(lines[1].prepaid_breakdown).toEqual(first.line.prepaid_breakdown);
  });
});

describe('the Initial Payment summary carries the explanation with the line it charges', () => {
  it('the review line states the breakdown beside the amount it sums to', () => {
    const a = assignment({
      planDuration: toPlanDuration(1, 0, 0, 0, MONTHLY, false),
      promotions: [fixedPrice('2027-01-01')],
    });
    const [first] = feeLines(a);
    const row = lineFromSimulation(first.line as unknown as SimulationLine, { position: 0 } as never);
    const payment = initialPaymentBreakdown([chargeLineView(row)], row.amount);
    expect(payment.lines[0].amount).toBe(120);
    expect(payment.lines[0].prepaid_breakdown).toEqual([
      { source: 'plan_waiver', periods: 1, amount: 0 },
      { source: 'promotion', periods: 2, amount: 10 },
      { source: 'regular', periods: 1, amount: 100 },
    ]);
  });

  it('a line with nothing to explain reports null, never an empty list', () => {
    const [first] = feeLines(assignment());
    const row = lineFromSimulation(first.line as unknown as SimulationLine, { position: 0 } as never);
    expect(initialPaymentBreakdown([chargeLineView(row)], row.amount).lines[0].prepaid_breakdown).toBeNull();
  });
});
