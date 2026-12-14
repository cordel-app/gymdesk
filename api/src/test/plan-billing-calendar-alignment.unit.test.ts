// #4378 — a catalogue Plan's Billing Event Simulation (and the Membership Fee
// Simulation beside it) follows the gym's billing calendar, exactly as a real
// enrollment does (#2125 M5c, #3075): the first payment carries the prorated
// stretch to each item's next calendar date, monthly items then bill on the 1st,
// 4-weekly items on the gym-wide 28-day grid, and the enrollment date shifts
// neither calendar. The issue's own example: a member starting 13 Dec 2026 on a
// monthly plan with a two-period Pre-paid Duration, a monthly Group Class and a
// 4-weekly Locker Rental.

import { describe, expect, it } from 'vitest';

import { computePlanBillingEventSimulation, type PlanSimulationItem } from '../domain/planBillingEventSimulation';
import { computePlanExampleTimeline } from '../domain/planExampleTimeline';
import { toPlanDuration } from '../domain/planDuration';
import { NO_PRODUCT_BENEFIT } from '../domain/productBenefitActions';

const MONTH = { interval: 1, unit: 'month' as const };
const FOUR_WEEKS = { interval: 4, unit: 'week' as const };

function item(over: Partial<PlanSimulationItem>): PlanSimulationItem {
  return {
    productId: 1, name: 'Item', category: 'periodical', billingFrequency: 'month',
    unitPriceInclTax: 20, quantity: 1, sessionFrequency: null,
    benefit: NO_PRODUCT_BENEFIT, directAdjustment: null, mandatory: false, ...over,
  };
}

const LOCKER = item({ productId: 2, name: 'Locker Rental', billingFrequency: 'four_weeks', unitPriceInclTax: 10 });
const GROUP = item({ productId: 3, name: 'Group Class', billingFrequency: 'month', unitPriceInclTax: 20 });

function project(cadence: typeof MONTH | typeof FOUR_WEEKS, anchorDate: string, prepaid = 0, items = [LOCKER, GROUP]) {
  const shared = {
    planName: 'Full Access',
    duration: toPlanDuration(0, prepaid, 0, prepaid, cadence, false, false),
    cadence,
    anchorDate,
  };
  return {
    events: computePlanBillingEventSimulation({ ...shared, membershipFeeInclTax: 70, items }),
    fees: computePlanExampleTimeline({ ...shared, priceInclTax: 70 }),
  };
}

const charge = (r: ReturnType<typeof project>['events'], date: string, label: string) =>
  r.dates.find((g) => g.date === date)?.lines.find((l) => l.label === label)?.actual_charge;

describe('#4378 — the issue\'s example: a monthly plan started on 13 Dec 2026', () => {
  const { events, fees } = project(MONTH, '2026-12-13', 2);

  it('charges each item\'s prorated stretch, and the Pre-paid lump, in the first payment', () => {
    const first = events.dates[0];
    expect(first.date).toBe('2026-12-13');
    // Fee: 19 of December's 31 days of €70, plus the two pre-paid months.
    expect(charge(events, '2026-12-13', 'Full Access')).toBe(182.9);
    // Group Class: 19/31 of €20, to 1 January.
    expect(charge(events, '2026-12-13', 'Group Class')).toBe(12.26);
    // Locker Rental: 15 of the grid period's 28 days of €10, to the grid date 28 December.
    expect(charge(events, '2026-12-13', 'Locker Rental')).toBe(5.36);
    const fee = first.lines.find((l) => l.label === 'Full Access')!;
    expect(fee.proration).toEqual({ prorated_days: 19, period_days: 31 });
  });

  it('bills monthly items on the 1st and 4-weekly items on the gym-wide grid afterwards', () => {
    const datesOf = (label: string) => events.dates
      .filter((g) => g.lines.some((l) => l.label === label))
      .map((g) => g.date);
    expect(datesOf('Group Class').slice(0, 4)).toEqual(['2026-12-13', '2027-01-01', '2027-02-01', '2027-03-01']);
    expect(datesOf('Locker Rental').slice(0, 4)).toEqual(['2026-12-13', '2026-12-28', '2027-01-25', '2027-02-22']);
    // Neither recurs on the enrollment date's anniversary.
    expect(events.dates.map((g) => g.date)).not.toContain('2027-01-13');
    expect(events.dates.map((g) => g.date)).not.toContain('2027-01-10');
  });

  it('honours the Pre-paid Duration in the periods it covers, then charges the full fee', () => {
    expect(charge(events, '2027-01-01', 'Full Access')).toBe(0);
    expect(charge(events, '2027-02-01', 'Full Access')).toBe(0);
    expect(charge(events, '2027-03-01', 'Full Access')).toBe(70);
  });

  it('agrees with the Membership Fee Simulation beside it, row by row', () => {
    expect(fees.periods.map((p) => [p.startsOn, p.status, p.prepaidPeriods])).toEqual([
      ['2026-12-13', 'prepaid_plan', 2],
      ['2027-01-01', 'prepaid_plan', null],
      ['2027-02-01', 'prepaid_plan', null],
      ['2027-03-01', 'pay_regular', null],
      ['2027-04-01', 'pay_regular', null],
    ]);
    expect(fees.periods[0]).toMatchObject({
      endsOn: '2026-12-31', amount: 182.9, proration: { proratedDays: 19, periodDays: 31 },
    });
    // Every fee row inside the events' horizon is one of their billing dates, with the same amount
    // (the table's open-ended last row runs past it by design).
    for (const row of fees.periods.filter((p) => p.startsOn <= events.horizon_date!)) {
      const amount = charge(events, row.startsOn, 'Full Access');
      expect(amount, row.startsOn).toBe(row.waived ? 0 : row.amount);
    }
  });

  it('keeps each date\'s total equal to the sum of its lines', () => {
    for (const g of events.dates) {
      const sum = Math.round(g.lines.reduce((n, l) => n + l.actual_charge, 0) * 100) / 100;
      expect(g.total, g.date).toBe(sum);
    }
  });
});

describe('#4378 — a 4-weekly plan follows the gym-wide 28-day grid', () => {
  it('prorates to the next grid date and never anchors a cycle on the start date', () => {
    const { events, fees } = project(FOUR_WEEKS, '2026-12-13', 0, []);
    expect(events.dates.map((g) => g.date)).toEqual(['2026-12-13', '2026-12-28', '2027-01-25']);
    // 15 of 28 days of €70.
    expect(charge(events, '2026-12-13', 'Full Access')).toBe(37.5);
    expect(charge(events, '2026-12-28', 'Full Access')).toBe(70);
    expect(fees.periods.slice(0, 3).map((p) => p.startsOn)).toEqual(['2026-12-13', '2026-12-28', '2027-01-25']);
  });
});

describe('#4378 — an enrollment on a calendar date has no stretch', () => {
  it('reads exactly as a plan billed from its own start', () => {
    const { events, fees } = project(MONTH, '2027-01-01', 0, [GROUP]);
    expect(events.dates.slice(0, 3).map((g) => g.date)).toEqual(['2027-01-01', '2027-02-01', '2027-03-01']);
    expect(events.dates[0].total).toBe(90);
    expect(events.dates[0].lines.every((l) => l.proration == null)).toBe(true);
    expect(fees.periods[0]).not.toHaveProperty('proration');
  });
});
