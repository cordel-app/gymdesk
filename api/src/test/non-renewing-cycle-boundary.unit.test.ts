// #3774 — a non-renewing (#3726) contract's cycle boundary is one rule, measured
// the same way by the Membership Fee Simulation, the Billing Event Simulation
// and the engine the persisted obligations come from.
//
// A plan joining its monthly calendar schedule mid-month counts its Billing &
// Duration by the 15th-day rule: joined before the 15th, the enrollment month
// (the prorated stretch) is the first benefit period; joined on or after it,
// the stretch takes the first period's treatment without consuming it. No
// event — fee or plan Product — may fall on or after the boundary that ends the
// one cycle. A renewing contract and other cadences keep #2125 M5c's counting.

import { describe, expect, it } from 'vitest';

import { computeAssignmentExampleTimeline } from '../domain/assignmentExampleTimeline';
import { computeAssignmentBillingEventSimulation } from '../domain/assignmentBillingEventSimulation';
import {
  assignmentContractEnd, computeBillingSimulation, type SimulationAssignment,
} from '../domain/billingSimulation';
import { toPlanDuration, type PlanDurationCadence } from '../domain/planDuration';
import { NO_PRODUCT_BENEFIT } from '../domain/productBenefitActions';
import { NO_PERSONAL_FEE_BENEFIT } from '../domain/personalFeeBenefit';

const MONTH: PlanDurationCadence = { interval: 1, unit: 'month' };
const FOUR_WEEKS: PlanDurationCadence = { interval: 4, unit: 'week' };

interface Durations { free?: number; paid?: number; bonus?: number; prepaid?: number }

function assignment(
  startsAt: string, d: Durations, opts: { alignTo?: string; renew?: boolean; cadence?: PlanDurationCadence; product?: boolean } = {},
): SimulationAssignment {
  const cadence = opts.cadence ?? MONTH;
  const renew = opts.renew ?? false;
  return {
    userMembershipId: 1,
    planName: 'Full Access',
    startsAt,
    endsAt: null,
    alignTo: opts.alignTo ?? '2026-11-01',
    membershipFeePrice: 31,
    recurringInterval: cadence.interval,
    recurringUnit: cadence.unit === 'week' ? 'week' : 'month',
    promotions: [],
    services: [],
    planBenefits: opts.product ? [{
      productId: 9, name: 'Locker', category: 'periodical', billingFrequency: 'month',
      unitPrice: 10, quantity: 1, sessionFrequency: null, benefit: NO_PRODUCT_BENEFIT,
    }] : [],
    planDuration: toPlanDuration(d.free ?? 0, d.paid ?? 0, d.bonus ?? 0, d.prepaid ?? 0, cadence, renew, !renew),
    personalFeeBenefit: NO_PERSONAL_FEE_BENEFIT,
    membershipFeeUnits: 1,
  } as SimulationAssignment;
}

function feeEvents(a: SimulationAssignment) {
  const sim = computeBillingSimulation({ assignments: [a], minimumCycles: 2, horizonFrom: a.startsAt });
  return sim.sections.flatMap((s) => s.events)
    .filter((e) => e.lines.some((l) => l.kind === 'membership_fee'))
    .map((e) => ({ date: e.date, amount: e.lines.find((l) => l.kind === 'membership_fee')!.actual_charge }));
}

function allDates(a: SimulationAssignment) {
  const sim = computeBillingSimulation({ assignments: [a], minimumCycles: 2, horizonFrom: a.startsAt });
  return [...new Set(sim.sections.flatMap((s) => s.events.map((e) => e.date)))].sort();
}

function feeTimeline(a: SimulationAssignment, today: string) {
  return computeAssignmentExampleTimeline({
    context: { startsAt: a.startsAt, promotions: [], planDuration: a.planDuration, personalFeeBenefit: a.personalFeeBenefit },
    cadence: { interval: a.recurringInterval!, unit: a.recurringUnit! } as PlanDurationCadence,
    regularFeeOn: () => a.membershipFeePrice,
    alignTo: a.alignTo,
    today,
  } as Parameters<typeof computeAssignmentExampleTimeline>[0]);
}

describe('the reported case: monthly, Bonus 3, Auto Renew = No, enrolled 2 December', () => {
  const a = assignment('2026-12-02', { bonus: 3 });

  it('ends the cycle at the end of February', () => {
    expect(assignmentContractEnd(a)).toBe('2027-02-28');
  });

  it('bills no waived fee on 1 March', () => {
    expect(feeEvents(a).map((e) => e.date)).toEqual(['2026-12-02', '2027-01-01', '2027-02-01']);
    expect(feeEvents(a).every((e) => e.amount === 0)).toBe(true);
  });

  it('the Membership Fee Simulation shows the same three Bonus periods', () => {
    const t = feeTimeline(a, '2026-12-02');
    expect(t.contractEnd).toBe('2027-02-28');
    expect(t.periods.map((p) => [p.startsOn, p.status])).toEqual([
      ['2026-12-02', 'bonus_plan'], ['2027-01-01', 'bonus_plan'], ['2027-02-01', 'bonus_plan'],
    ]);
  });

  it('the Billing Event Simulation agrees', () => {
    const sim = computeAssignmentBillingEventSimulation({ assignment: a, today: '2026-12-02' } as any);
    expect(sim.contract_end).toBe('2027-02-28');
    expect(sim.dates.map((g) => g.date)).toEqual(['2026-12-02', '2027-01-01', '2027-02-01']);
  });
});

describe('the 15th-day rule', () => {
  it('enrolled on or after the 15th, the stretch does not consume a benefit month', () => {
    const a = assignment('2026-12-20', { bonus: 3 });
    expect(assignmentContractEnd(a)).toBe('2027-03-31');
    expect(feeEvents(a).map((e) => e.date)).toEqual(['2026-12-20', '2027-01-01', '2027-02-01', '2027-03-01']);
    expect(feeTimeline(a, '2026-12-20').periods.map((p) => p.startsOn))
      .toEqual(['2026-12-20', '2027-01-01', '2027-02-01', '2027-03-01']);
  });

  it('enrolled before the 15th, the enrollment month is the first benefit period, whatever the cycle', () => {
    // Free 1 + Paid 2: December free (the stretch), January and February paid, then nothing.
    const a = assignment('2026-12-10', { free: 1, paid: 2 });
    expect(assignmentContractEnd(a)).toBe('2027-02-28');
    const fees = feeEvents(a);
    expect(fees.map((e) => e.date)).toEqual(['2026-12-10', '2027-01-01', '2027-02-01']);
    expect(fees.map((e) => e.amount)).toEqual([0, 31, 31]);
  });

  it('a paid enrollment month is prorated and counts as the first paid period', () => {
    const a = assignment('2026-12-10', { paid: 2 });
    const fees = feeEvents(a);
    expect(fees.map((e) => e.date)).toEqual(['2026-12-10', '2027-01-01']);
    expect(fees[0].amount).toBe(22); // 22 of December's 31 days at 31 €
  });
});

describe('plan-owned recurring Products', () => {
  it('stop with the cycle: nothing on or after the boundary', () => {
    const a = assignment('2026-12-02', { bonus: 3 }, { product: true });
    expect(allDates(a).every((d) => d <= '2027-02-28')).toBe(true);
    expect(allDates(a)).not.toContain('2027-03-01');
  });
});

describe('unchanged behaviour', () => {
  it('a renewing contract keeps counting from the first schedule date', () => {
    const a = assignment('2026-12-02', { bonus: 3 }, { renew: true });
    expect(assignmentContractEnd(a)).toBeNull();
    // The stretch takes the Bonus without consuming it: January, February and March are the three.
    const t = feeTimeline(a, '2026-12-02');
    expect(t.periods.slice(0, 4).map((p) => p.status)).toEqual(['bonus_plan', 'bonus_plan', 'bonus_plan', 'bonus_plan']);
  });

  it('a non-monthly cadence keeps counting from the first schedule date', () => {
    const a = assignment('2026-11-04', { paid: 2 }, { cadence: FOUR_WEEKS, alignTo: '2026-11-02' });
    // First grid date after 4 Nov is 30 Nov; two 4-week periods from it.
    expect(assignmentContractEnd(a)).toBe('2027-01-24');
    expect(allDates(a).every((d) => d <= '2027-01-24')).toBe(true);
  });

  it('a plan starting on its schedule date has no stretch', () => {
    const a = assignment('2026-12-01', { bonus: 3 });
    expect(assignmentContractEnd(a)).toBe('2027-02-28');
    expect(feeEvents(a).map((e) => e.date)).toEqual(['2026-12-01', '2027-01-01', '2027-02-01']);
  });
});
