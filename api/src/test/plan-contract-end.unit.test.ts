// #3726 — Auto Renew = No ends the contract after one complete cycle.
//
// The owner's decision: in the Plan catalogue Auto Renew = No simulates a single
// cycle; a new assignment frozen from such a Plan bills that one cycle and then
// nothing (`plan_snapshots.ends_after_cycle`), while every assignment frozen
// before the change keeps settling into its regular price (#1130 answer C).
//
// What is gated here is the rule, from the requirement: where the cycle ends
// (one Billing Frequency period when nothing is configured; Free + Paid + Bonus
// periods otherwise, the Pre-paid Duration never counted twice; any cadence),
// that both of a Plan's simulations stop on it, that recurring Products stop
// with the plan, that the engine stops a frozen assignment's streams there (the
// persisted obligations come from the same engine), and that Auto Renew = Yes
// and a pre-#3726 assignment are untouched.

import { describe, expect, it } from 'vitest';

import { computePlanBillingEventSimulation } from '../domain/planBillingEventSimulation';
import { computePlanExampleTimeline } from '../domain/planExampleTimeline';
import { computeAssignmentExampleTimeline } from '../domain/assignmentExampleTimeline';
import { computeBillingSimulation, type SimulationAssignment } from '../domain/billingSimulation';
import { planDurationContractEnd, toPlanDuration, type PlanDurationCadence } from '../domain/planDuration';
import { NO_PRODUCT_BENEFIT } from '../domain/productBenefitActions';
import { NO_PERSONAL_FEE_BENEFIT } from '../domain/personalFeeBenefit';

const MONTH: PlanDurationCadence = { interval: 1, unit: 'month' };
const FOUR_WEEKS: PlanDurationCadence = { interval: 4, unit: 'week' };
const ANCHOR = '2026-10-05';

interface Durations { free?: number; paid?: number; bonus?: number; prepaid?: number }

function duration(d: Durations, cadence: PlanDurationCadence, repeats: boolean, endsAfterCycle: boolean) {
  return toPlanDuration(d.free ?? 0, d.paid ?? 0, d.bonus ?? 0, d.prepaid ?? 0, cadence, repeats, endsAfterCycle);
}

/** A catalogue Plan's two projections, the way `enrichPlan` builds them. */
function project(d: Durations, cadence: PlanDurationCadence, autoRenew: boolean) {
  const shared = {
    planName: 'Full Access',
    // The catalogue's Auto Renew = No is one cycle (`membership-plans.ts`).
    duration: duration(d, cadence, autoRenew, !autoRenew),
    cadence,
    membershipFeeInclTax: 70,
    anchorDate: ANCHOR,
  };
  return {
    events: computePlanBillingEventSimulation({
      ...shared,
      items: [{
        productId: 1, name: 'Locker', category: 'periodical', billingFrequency: 'month',
        unitPriceInclTax: 10, quantity: 1, sessionFrequency: null,
        benefit: NO_PRODUCT_BENEFIT, mandatory: false,
      }],
    }),
    fees: computePlanExampleTimeline(shared),
  };
}

describe('planDurationContractEnd', () => {
  it('is one Billing Frequency period when no duration is configured', () => {
    expect(planDurationContractEnd(duration({}, MONTH, false, true), ANCHOR)).toBe('2026-11-04');
  });

  it('is Free + Paid + Bonus periods, counting the Pre-paid Duration once', () => {
    // 1 free + 3 paid (2 of them pre-paid) + 1 bonus = 5 months.
    expect(planDurationContractEnd(duration({ free: 1, paid: 3, prepaid: 2, bonus: 1 }, MONTH, false, true), ANCHOR))
      .toBe('2027-03-04');
  });

  it('counts in the plan\'s own Billing Frequency', () => {
    // 2 paid periods of 4 weeks = 56 days.
    expect(planDurationContractEnd(duration({ paid: 2 }, FOUR_WEEKS, false, true), ANCHOR)).toBe('2026-11-29');
  });

  it('has no end for a renewing contract or one frozen before #3726', () => {
    expect(planDurationContractEnd(duration({ paid: 2 }, MONTH, true, true), ANCHOR)).toBeNull();
    expect(planDurationContractEnd(duration({ paid: 2 }, MONTH, false, false), ANCHOR)).toBeNull();
  });
});

describe('a catalogue Plan with Auto Renew = No', () => {
  it('with nothing configured, forecasts one monthly cycle and nothing after it', () => {
    const { events, fees } = project({}, MONTH, false);
    // #4378 — the enrollment joins the monthly calendar; joined before the 15th, the prorated
    // October stretch *is* the one period (#3774), so the contract ends with October.
    expect(events.contract_end).toBe('2026-10-31');
    expect(events.dates.map((g) => g.date)).toEqual([ANCHOR]);
    expect(fees.periods.map((p) => p.startsOn)).toEqual([ANCHOR]);
    // The last row is closed: no "from X onwards" regular projection.
    expect(fees.periods[0].endsOn).toBe('2026-10-31');
    expect(fees.contractEnd).toBe('2026-10-31');
  });

  it('with configured durations, stops both simulations at the cycle end', () => {
    const { events, fees } = project({ free: 1, paid: 2, bonus: 1 }, MONTH, false);
    // #4378 — counted from the 1st (#3774): October (prorated) free, November and December paid,
    // January bonus.
    expect(events.contract_end).toBe('2027-01-31');
    expect(fees.periods).toHaveLength(4);
    expect(fees.periods.every((p) => p.status !== 'pay_regular')).toBe(true);
    expect(fees.periods[fees.periods.length - 1].endsOn).toBe('2027-01-31');
    // Recurring Products do not repeat beyond the plan's cycle either.
    expect(events.dates.every((g) => g.date <= '2027-01-31')).toBe(true);
    expect(events.dates.map((g) => g.date)).toEqual(['2026-10-05', '2026-11-01', '2026-12-01', '2027-01-01']);
  });

  it('with a non-monthly Billing Frequency, ends after that frequency\'s periods', () => {
    const { events, fees } = project({ paid: 2 }, FOUR_WEEKS, false);
    expect(events.contract_end).toBe('2026-11-29');
    expect(fees.periods.map((p) => p.startsOn)).toEqual(['2026-10-05', '2026-11-02']);
    expect(events.dates.every((g) => g.date <= '2026-11-29')).toBe(true);
  });

  it('with Auto Renew = Yes keeps the repeating forecast', () => {
    const { events, fees } = project({ paid: 2 }, MONTH, true);
    expect(events.contract_end).toBeNull();
    expect(fees.contractEnd).toBeNull();
    // The prorated stretch (#4378), then two complete iterations of the two-period cycle (#1130).
    expect(fees.periods).toHaveLength(5);
  });
});

function assignment(endsAfterCycle: boolean): SimulationAssignment {
  return {
    userMembershipId: 1,
    planName: 'Full Access',
    startsAt: '2026-06-01',
    endsAt: null,
    membershipFeePrice: 50,
    recurringInterval: 1,
    recurringUnit: 'month',
    promotions: [],
    services: [],
    planBenefits: [],
    planDuration: duration({ paid: 2 }, MONTH, false, endsAfterCycle),
    personalFeeBenefit: NO_PERSONAL_FEE_BENEFIT,
    membershipFeeUnits: 1,
  };
}

describe('an assignment frozen with ends_after_cycle', () => {
  it('bills its one cycle and nothing after it (the persisted obligations read this engine)', () => {
    const sim = computeBillingSimulation({ assignments: [assignment(true)], minimumCycles: 2 });
    const dates = sim.sections.flatMap((s) => s.events.map((e) => e.date));
    expect(dates).toEqual(['2026-06-01', '2026-07-01']);
  });

  it('a pre-#3726 snapshot keeps settling into its regular price', () => {
    const sim = computeBillingSimulation({ assignments: [assignment(false)], minimumCycles: 2 });
    const dates = sim.sections.flatMap((s) => s.events.map((e) => e.date));
    expect(dates.length).toBeGreaterThan(2);
    expect(dates).toContain('2026-08-01');
  });

  it('its Membership Fee Simulation stops at the cycle end', () => {
    const a = assignment(true);
    const result = computeAssignmentExampleTimeline({
      context: { startsAt: a.startsAt, promotions: [], planDuration: a.planDuration, personalFeeBenefit: a.personalFeeBenefit },
      cadence: MONTH,
      regularFeeOn: () => 50,
      today: '2026-06-10',
    } as Parameters<typeof computeAssignmentExampleTimeline>[0]);
    expect(result.contractEnd).toBe('2026-07-31');
    expect(result.periods.map((p) => p.startsOn)).toEqual(['2026-06-01', '2026-07-01']);
  });
});
