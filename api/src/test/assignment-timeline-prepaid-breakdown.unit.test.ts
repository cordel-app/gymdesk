// #3960 stage 3 — the Assigned Plan's Membership Fee Simulation explains the Pay Beforehand lump
// an applied Promotion collects, period by period, and reports that lump for the card's
// Membership Fee Benefit table whether or not its row is still among the periods shown.
// Everything is the engine's own resolution (`prepaidBreakdownOf()`); pure, no DB, no HTTP.

import { describe, expect, it } from 'vitest';
import { computeAssignmentExampleTimeline } from '../domain/assignmentExampleTimeline';
import { computePlanExampleTimeline } from '../domain/planExampleTimeline';
import type { MembershipFeeContext } from '../domain/billingSimulation';
import type { AppliedPromotionForBilling } from '../domain/promotionApplication';
import { PlanDurationCadence, toPlanDuration } from '../domain/planDuration';

const MONTHLY: PlanDurationCadence = { interval: 1, unit: 'month' };

const fixedPrice = (appliedAt: string, over: Partial<AppliedPromotionForBilling> = {}): AppliedPromotionForBilling => ({
  name: 'Fixed', appliedAt, revokedAt: null,
  freeMonths: 0, paidMonths: 4, payBeforehandMonths: 4, bonusMonths: 0,
  membershipFeeBenefits: [{
    action: 'fixed_price', value: 10, enabled: true, durationMonths: 3, durationUnit: 'billing_periods',
  }],
  ...over,
} as AppliedPromotionForBilling);

function run(opts: {
  startsAt?: string; today: string; free?: number; fee?: number;
  promotions?: AppliedPromotionForBilling[]; alignTo?: string | null;
  personal?: MembershipFeeContext['personalFeeBenefit'];
}) {
  const startsAt = opts.startsAt ?? '2027-01-01';
  return computeAssignmentExampleTimeline({
    context: {
      startsAt,
      planDuration: toPlanDuration(opts.free ?? 0, 0, 0, 0, MONTHLY),
      personalFeeBenefit: opts.personal ?? { action: 'no_benefit', value: null },
      promotions: opts.promotions ?? [],
      contractStartsAt: startsAt,
    } as MembershipFeeContext,
    cadence: MONTHLY,
    regularFeeOn: () => opts.fee ?? 100,
    alignTo: opts.alignTo ?? null,
    today: opts.today,
  });
}

const explained = (groups: { periods: number; amount: number }[] | undefined) =>
  Math.round((groups ?? []).reduce((sum, g) => sum + g.periods * g.amount, 0) * 100) / 100;

describe('the issue\'s example: Plan Free Period 1, Promotion €10 for 3 periods, 4 prepaid', () => {
  const t = run({ today: '2027-01-01', free: 1, promotions: [fixedPrice('2027-01-01')] });

  it('the first row charges €120 and states the four periods it collects', () => {
    const first = t.periods[0];
    expect(first.amount).toBe(120);
    expect(first.prepaidPeriods).toBe(4);
    expect(first.prepaidBreakdown).toEqual([
      { source: 'plan_waiver', periods: 1, amount: 0 },
      { source: 'promotion', periods: 2, amount: 10 },
      { source: 'regular', periods: 1, amount: 100 },
    ]);
    expect(explained(first.prepaidBreakdown)).toBe(first.amount);
  });

  it('the periods the lump covers charge nothing and explain nothing', () => {
    for (const row of t.periods.slice(1, 4)) {
      expect(row.waived).toBe(true);
      expect(row.amount).toBeNull();
      expect(row.prepaidBreakdown).toBeUndefined();
    }
    // The contract then settles into its regular price, unexplained.
    expect(t.periods[4].amount).toBe(100);
    expect(t.periods[4].prepaidBreakdown).toBeUndefined();
  });

  it('reports the same lump for the Membership Fee Benefit table', () => {
    expect(t.prepaidLump).toEqual({ startsOn: '2027-01-01', breakdown: t.periods[0].prepaidBreakdown });
  });
});

describe('the lump reported for the benefit table', () => {
  it('is still reported once its period has gone by, though no row shows it', () => {
    const later = run({ today: '2027-03-15', free: 1, promotions: [fixedPrice('2027-01-01')] });
    expect(later.periods.some((row) => row.prepaidBreakdown)).toBe(false);
    expect(later.prepaidLump).toEqual({
      startsOn: '2027-01-01',
      breakdown: [
        { source: 'plan_waiver', periods: 1, amount: 0 },
        { source: 'promotion', periods: 2, amount: 10 },
        { source: 'regular', periods: 1, amount: 100 },
      ],
    });
  });

  it('follows the configuration: 3 prepaid periods at the Promotion price, no Plan benefit', () => {
    const t = run({
      today: '2027-01-01', fee: 80,
      promotions: [fixedPrice('2027-01-01', {
        paidMonths: 3, payBeforehandMonths: 3,
        membershipFeeBenefits: [{ action: 'fixed_price', value: 25, enabled: true, durationMonths: 3, durationUnit: 'billing_periods' }],
      } as Partial<AppliedPromotionForBilling>)],
    });
    expect(t.periods[0].amount).toBe(75);
    expect(t.prepaidLump?.breakdown).toEqual([{ source: 'promotion', periods: 3, amount: 25 }]);
  });

  it('carries the Personal Membership Fee Benefit in every explained price', () => {
    const t = run({
      today: '2027-01-01', free: 1, promotions: [fixedPrice('2027-01-01')],
      personal: { action: 'percentage_discount', value: 10 },
    });
    expect(t.periods[0].amount).toBe(108);
    expect(explained(t.periods[0].prepaidBreakdown)).toBe(108);
  });

  it('is null when no applied Promotion prepays', () => {
    expect(run({ today: '2027-01-01' }).prepaidLump).toBeNull();
    expect(run({
      today: '2027-01-01',
      promotions: [fixedPrice('2027-01-01', { payBeforehandMonths: 0 })],
    }).prepaidLump).toBeNull();
    // A single prepaid period is that period's own charge, not a lump.
    expect(run({
      today: '2027-01-01',
      promotions: [fixedPrice('2027-01-01', { payBeforehandMonths: 1 })],
    }).prepaidLump).toBeNull();
  });
});

describe('a plan joining its schedule mid-period', () => {
  const t = run({
    startsAt: '2026-12-05', today: '2026-12-05', alignTo: '2026-12-01',
    promotions: [fixedPrice('2026-12-05')],
  });

  it('keeps the prorated stretch apart from the full prepaid periods it explains', () => {
    const stretch = t.periods[0];
    expect(stretch.proration).toBeDefined();
    // The stretch is the Promotion's first period, prorated; the breakdown is the three full
    // periods collected beside it, and never the prorated part.
    expect(stretch.prepaidBreakdown).toEqual([
      { source: 'promotion', periods: 2, amount: 10 },
      { source: 'regular', periods: 1, amount: 100 },
    ]);
    expect(stretch.amount).toBeGreaterThan(explained(stretch.prepaidBreakdown));
    expect(stretch.amount).toBeLessThan(explained(stretch.prepaidBreakdown) + 10);
    expect(t.periods.slice(1, 4).every((row) => row.waived && !row.prepaidBreakdown)).toBe(true);
    expect(t.prepaidLump).toEqual({ startsOn: '2026-12-05', breakdown: stretch.prepaidBreakdown });
  });
});

describe('a Membership Plan preview', () => {
  it('reports no Promotion lump: a Plan has no applied Promotion', () => {
    const t = computePlanExampleTimeline({
      priceInclTax: 100, cadence: MONTHLY, duration: toPlanDuration(1, 4, 0, 2, MONTHLY), anchorDate: '2027-01-01',
    });
    expect(t.available).toBe(true);
    expect(t.periods.some((row) => (row.prepaidPeriods ?? 0) > 1)).toBe(true);
    expect(t.prepaidLump).toBeUndefined();
    expect(t.periods.some((row) => row.prepaidBreakdown)).toBe(false);
  });
});
