// Unit tests for `computePlanBillingEventSimulation` (#915) — a pure projection
// over the Billing Simulation engine, so no DB, no HTTP and no test gym
// (CLAUDE.md: unit tests vs integration tests).
//
// The ticket's five load-bearing rules are each asserted here: events are grouped
// by their actual billing date, different frequencies stay independent, a `Once`
// item appears once, a waived line is still shown at €0, and the projection's
// length is derived from the frequencies present rather than being a fixed number
// of months.

import { describe, expect, it } from 'vitest';
import {
  PlanSimulationItem,
  SIMULATED_CYCLES,
  computePlanBillingEventSimulation,
} from '../domain/planBillingEventSimulation';
import { toPlanDuration } from '../domain/planDuration';
import { NO_PRODUCT_BENEFIT } from '../domain/productBenefitActions';

const MONTHLY = { interval: 1, unit: 'month' as const };
const FOUR_WEEKLY = { interval: 4, unit: 'week' as const };
// #4378 — a date of the gym's 28-day grid (2026-11-02 minus 28 days), so the 4-weekly fee these
// cases are about starts on its calendar and has no prorated stretch; the stretch is gated below.
const ANCHOR = '2026-10-05';

function item(over: Partial<PlanSimulationItem> = {}): PlanSimulationItem {
  return {
    productId: 1,
    name: 'Item',
    category: 'periodical',
    billingFrequency: 'month',
    unitPriceInclTax: 20,
    quantity: 1,
    // #918 — no renewal Frequency unless a case configures one.
    sessionFrequency: null,
    benefit: NO_PRODUCT_BENEFIT,
    mandatory: false,
    ...over,
  };
}

function simulate(over: {
  cadence?: { interval: number; unit: 'day' | 'week' | 'month' | 'year' } | null;
  fee?: number | null;
  items?: PlanSimulationItem[];
  duration?: { free?: number; paid?: number; prepaid?: number; bonus?: number };
  anchorDate?: string;
} = {}) {
  const cadence = over.cadence === undefined ? FOUR_WEEKLY : over.cadence;
  const d = over.duration ?? {};
  return computePlanBillingEventSimulation({
    planName: 'Full Access',
    duration: toPlanDuration(
      d.free ?? 0, d.paid ?? 0, d.bonus ?? 0, d.prepaid ?? 0, cadence ?? MONTHLY,
    ),
    cadence,
    membershipFeeInclTax: over.fee === undefined ? 70 : over.fee,
    items: over.items ?? [],
    anchorDate: over.anchorDate ?? ANCHOR,
  });
}

const dates = (r: ReturnType<typeof simulate>) => r.dates.map((g) => g.date);
const labels = (r: ReturnType<typeof simulate>, date: string) =>
  r.dates.find((g) => g.date === date)!.lines.map((l) => l.label);

describe('computePlanBillingEventSimulation', () => {
  it('is unavailable, with a reason, for a Plan with no billing frequency', () => {
    const result = simulate({ cadence: null });
    expect(result.available).toBe(false);
    expect(result.reason).toBeTruthy();
    expect(result.dates).toEqual([]);
  });

  it('is unavailable for a Plan with neither a price nor a benefit', () => {
    const result = simulate({ fee: null, items: [] });
    expect(result.available).toBe(false);
    expect(result.dates).toEqual([]);
  });

  // The ticket's own example: a 4-weekly €70 Membership Fee, on a grid date.
  it('spans two complete cycles of the only recurring frequency present', () => {
    const result = simulate();
    expect(result.available).toBe(true);
    expect(dates(result)).toEqual(['2026-10-05', '2026-11-02', '2026-11-30']);
    expect(result.dates.map((g) => g.total)).toEqual([70, 70, 70]);
    expect(result.total).toBe(210);
    expect(result.horizon_date).toBe('2026-11-30');
    expect(result.anchor_date).toBe(ANCHOR);
  });

  it('derives its length from the slowest frequency, not from a month count', () => {
    const result = simulate({
      items: [item({ productId: 9, name: 'Insurance', billingFrequency: 'year', unitPriceInclTax: 20 })],
    });
    // Two complete cycles of the yearly item, so the projection runs two years —
    // and the 4-weekly fee is carried out with it rather than stopping early.
    expect(result.horizon_date).toBe('2028-10-05');
    expect(dates(result).length).toBeGreaterThan(26);
    // A yearly item keeps its own anniversary (#3046), never a calendar grid.
    expect(labels(result, '2027-10-05')).toContain('Insurance');
    expect(labels(result, '2028-10-05')).toContain('Insurance');
    expect(SIMULATED_CYCLES).toBe(2);
  });

  it('groups every line that falls on one date under that date', () => {
    const result = simulate({
      items: [
        item({ productId: 2, name: 'Registration Fee', category: 'oneoff', billingFrequency: 'once', unitPriceInclTax: 100 }),
        item({ productId: 3, name: 'Insurance Fee', category: 'oneoff', billingFrequency: 'once', unitPriceInclTax: 20, mandatory: true }),
        item({ productId: 4, name: 'Locker Rental', billingFrequency: 'month', unitPriceInclTax: 15 }),
      ],
    });
    expect(labels(result, '2026-10-05')).toEqual(
      expect.arrayContaining(['Registration Fee', 'Insurance Fee', 'Full Access', 'Locker Rental']),
    );
    // #4378 — the monthly Locker joins its own calendar (the 1st): 27 of October's 31 days.
    expect(result.dates[0].total).toBe(203.06);
    // A one-off item is billed once and never repeats.
    expect(labels(result, '2026-11-02')).toEqual(['Full Access']);
    expect(result.dates.filter((g) => g.lines.some((l) => l.label === 'Registration Fee'))).toHaveLength(1);
  });

  it('marks a Mandatory item so the line can say so', () => {
    const result = simulate({
      items: [item({ productId: 3, name: 'Insurance Fee', category: 'oneoff', billingFrequency: 'once', mandatory: true })],
    });
    const line = result.dates[0].lines.find((l) => l.label === 'Insurance Fee')!;
    expect(line.mandatory).toBe(true);
    expect(result.dates[0].lines.find((l) => l.kind === 'membership_fee')!.mandatory).toBe(false);
  });

  // Different frequencies stay independent — nothing is converted to a common
  // cadence — but two that land on the same day share a group.
  it('keeps frequencies independent while still sharing a coinciding date', () => {
    // A monthly plan starting on its calendar date (#4378: the 1st), so the yearly
    // item's anniversary coincides with a monthly date.
    const result = simulate({
      cadence: MONTHLY,
      anchorDate: '2026-09-01',
      items: [item({ productId: 5, name: 'Insurance', billingFrequency: 'year', unitPriceInclTax: 20 })],
    });
    expect(labels(result, '2026-09-01').sort()).toEqual(['Full Access', 'Insurance']);
    expect(labels(result, '2026-10-01')).toEqual(['Full Access']);
    // The yearly item recurs on its own anniversary, not on a monthly boundary.
    expect(labels(result, '2027-09-01').sort()).toEqual(['Full Access', 'Insurance']);
    expect(labels(result, '2027-08-01')).toEqual(['Full Access']);
  });

  it('still shows a waived line, at €0, with its reason attached', () => {
    const result = simulate({
      items: [item({
        productId: 6, name: 'Locker Rental', billingFrequency: 'four_weeks',
        unitPriceInclTax: 15, benefit: { action: 'waive', value: null },
      })],
    });
    const line = result.dates[0].lines.find((l) => l.label === 'Locker Rental')!;
    expect(line.regular_price).toBe(15);
    expect(line.actual_charge).toBe(0);
    expect(line.benefits.map((b) => b.action)).toEqual(['waive']);
    expect(result.dates[0].total).toBe(70);
  });

  it('applies a percentage discount to the whole line', () => {
    const result = simulate({
      items: [item({
        productId: 7, name: 'Towel', billingFrequency: 'four_weeks', unitPriceInclTax: 10, quantity: 3,
        benefit: { action: 'percentage_discount', value: 50 },
      })],
    });
    const line = result.dates[0].lines.find((l) => l.label === 'Towel')!;
    expect(line.unit_price).toBe(10);
    expect(line.quantity).toBe(3);
    expect(line.regular_price).toBe(30);
    expect(line.actual_charge).toBe(15);
  });

  // The Plan's Billing & Duration waives the Membership Fee, and the projection
  // still reaches the first period that actually charges it.
  it('waives the fee in a Free Period and runs on to the first charged period', () => {
    const result = simulate({ cadence: MONTHLY, duration: { free: 4, paid: 12 }, anchorDate: '2026-10-01' });
    const fee = (date: string) =>
      result.dates.find((g) => g.date === date)!.lines.find((l) => l.kind === 'membership_fee')!;
    expect(fee('2026-10-01').actual_charge).toBe(0);
    expect(fee('2026-10-01').benefits.map((b) => b.period_status)).toEqual(['free_plan']);
    expect(fee('2027-02-01').actual_charge).toBe(70);
    expect(result.horizon_date).toBe('2027-02-01');
  });

  it('reports the amounts as tax-inclusive and charges nothing', () => {
    const result = simulate();
    expect(result.tax_included).toBe(true);
    expect(result.currency).toBe('EUR');
    expect(result.truncated).toBe(false);
  });

  // #918 — a Session Benefit with a renewal Frequency. The ticket thread's own
  // worked example, on the card the gym actually reads: 4-weekly billing, 2
  // Personal Training Classes per week at 50% off, EUR 50 each.
  it('summarises a weekly session allowance onto each 4-weekly billing date', () => {
    const result = simulate({
      items: [item({
        productId: 9, name: 'Personal Training Class', category: 'session',
        billingFrequency: 'per_session', unitPriceInclTax: 50, quantity: 2,
        sessionFrequency: 'week', benefit: { action: 'percentage_discount', value: 50 },
      })],
    });
    expect(dates(result)).toEqual(['2026-10-05', '2026-11-02', '2026-11-30']);
    for (const date of dates(result)) {
      const line = result.dates.find((g) => g.date === date)!
        .lines.find((l) => l.product_id === 9)!;
      // 4 weekly renewals x 2 = 8 sessions; 8 x EUR 50 less 50% of the line.
      expect(line).toMatchObject({ quantity: 8, regular_price: 400, actual_charge: 200 });
    }
  });

  it('keeps a session benefit with no Frequency on the enrollment date alone', () => {
    const result = simulate({
      items: [item({
        productId: 9, name: 'Personal Training Class', category: 'session',
        billingFrequency: 'per_session', unitPriceInclTax: 50, quantity: 2,
      })],
    });
    const sessionDates = result.dates
      .filter((g) => g.lines.some((l) => l.product_id === 9))
      .map((g) => g.date);
    expect(sessionDates).toEqual(['2026-10-05']);
  });
});
