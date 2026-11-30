// #3687 — a Session Benefit renewing every 4 weeks follows the gym's 4-week grid
// (epoch 2026-11-02: …, 2026-11-30, 2026-12-28, 2027-01-25, …) with a prorated,
// rounded-up first allowance. Pure rules and the engine; no DB.

import { describe, expect, it } from 'vitest';
import {
  computeBillingSimulation,
  type SimulationAssignment,
  type SimulationPlanBenefit,
} from '../domain/billingSimulation';
import { NO_PERSONAL_FEE_BENEFIT } from '../domain/personalFeeBenefit';
import { NO_PLAN_DURATION } from '../domain/planDuration';
import { dueRenewals } from '../domain/planAllowanceRenewals';
import {
  alignsToFourWeekGrid,
  initialSessionAllowance,
  initialSessionStretch,
  sessionRenewalAnchor,
} from '../domain/sessionBenefitFrequency';

// 18 days before the 2026-12-28 grid date.
const START = '2026-12-10';

function assignment(over: Partial<SimulationAssignment> = {}): SimulationAssignment {
  return {
    userMembershipId: 1,
    planName: 'Standard',
    startsAt: START,
    endsAt: null,
    membershipFeePrice: 100,
    recurringInterval: 1,
    recurringUnit: 'month',
    promotions: [],
    services: [],
    planBenefits: [],
    planDuration: NO_PLAN_DURATION,
    personalFeeBenefit: NO_PERSONAL_FEE_BENEFIT,
    ...over,
  };
}

// The issue's example: a one-off session product at €45 with a 50% discount, renewing every 4 weeks.
function sessions(over: Partial<SimulationPlanBenefit> = {}): SimulationPlanBenefit {
  return {
    productId: 12,
    name: 'Personal Training Class',
    category: 'session',
    billingFrequency: 'once',
    unitPrice: 45,
    quantity: 1,
    sessionFrequency: 'four_weeks',
    benefit: { action: 'percentage_discount', value: 50 },
    ...over,
  };
}

function sessionEvents(a: SimulationAssignment) {
  const result = computeBillingSimulation({ assignments: [a], minimumCycles: 3 });
  return result.sections.find((s) => s.section === 'session')!.events;
}

describe('the 4-week grid rule', () => {
  it('anchors a 4-weekly line on the grid date on or before its start', () => {
    expect(sessionRenewalAnchor(START, 'four_weeks')).toBe('2026-11-30');
    expect(initialSessionStretch(START, 'four_weeks')).toEqual({ days: 18, periodDays: 28, nextGridDate: '2026-12-28' });
  });

  it('prorates the first allowance and rounds it up to a whole session', () => {
    expect(initialSessionAllowance(1, START, 'four_weeks')).toBe(1); // 18/28 of 1
    expect(initialSessionAllowance(4, START, 'four_weeks')).toBe(3); // 2.57
    expect(initialSessionAllowance(4, '2026-12-27', 'four_weeks')).toBe(1); // 1/28 of 4
  });

  it('grants the whole quantity on a grid date', () => {
    expect(initialSessionStretch('2026-12-28', 'four_weeks')).toBeNull();
    expect(initialSessionAllowance(4, '2026-12-28', 'four_weeks')).toBe(4);
  });

  it('leaves other frequencies and contracts that started before the rule untouched', () => {
    expect(alignsToFourWeekGrid(START, 'week')).toBe(false);
    expect(alignsToFourWeekGrid(START, 'month')).toBe(false);
    expect(alignsToFourWeekGrid('2026-11-20', 'four_weeks')).toBe(false);
    expect(sessionRenewalAnchor('2026-11-20', 'four_weeks')).toBe('2026-11-20');
    expect(initialSessionAllowance(4, '2026-11-20', 'four_weeks')).toBe(4);
  });
});

describe('the Billing Event Simulation of a 4-weekly Session Benefit in a monthly plan', () => {
  it('bills a prorated first allowance, then every grid date, with no irregular or zero events', () => {
    const events = sessionEvents(assignment({ planBenefits: [sessions()] }));
    expect(events.map((e) => e.date).slice(0, 3)).toEqual(['2026-12-10', '2026-12-28', '2027-01-25']);
    for (const e of events) {
      expect(e.lines).toHaveLength(1);
      expect(e.lines[0]).toMatchObject({ quantity: 1, unit_price: 45, regular_price: 45, actual_charge: 22.5 });
    }
    expect(events[0].lines[0].proration).toEqual({ prorated_days: 18, period_days: 28 });
    expect(events[1].lines[0].proration).toBeUndefined();
  });

  it('charges the rounded-up first allowance at the line\'s own price and treatment', () => {
    const events = sessionEvents(assignment({ planBenefits: [sessions({ quantity: 4 })] }));
    expect(events[0].lines[0]).toMatchObject({ quantity: 3, regular_price: 135, actual_charge: 67.5 });
    expect(events[1].lines[0]).toMatchObject({ quantity: 4, regular_price: 180, actual_charge: 90 });
  });

  it('keeps the membership fee on its own monthly dates', () => {
    const result = computeBillingSimulation({ assignments: [assignment({ planBenefits: [sessions()] })], minimumCycles: 2 });
    const month = result.sections.find((s) => s.section === 'month')!;
    expect(month.events[0].date).toBe(START);
    expect(month.events.every((e) => e.lines[0].actual_charge > 0)).toBe(true);
  });

  it('leaves a contract started before the rule on its start-date schedule', () => {
    const events = sessionEvents(assignment({ startsAt: '2026-11-20', planBenefits: [sessions()] }));
    expect(events[0].date).toBe('2026-11-20');
    expect(events[0].lines[0].proration).toBeUndefined();
  });
});

describe('the renewal run of a 4-weekly line', () => {
  it('renews on the grid dates after the start', () => {
    const due = dueRenewals(
      { line_id: 1, starts_at: START, ends_at: null, frequency: 'four_weeks', quantity: 2, last_renewal_date: START },
      '2027-02-01',
    );
    expect(due.map((d) => d.renewal_date)).toEqual(['2026-12-28', '2027-01-25']);
  });
});
