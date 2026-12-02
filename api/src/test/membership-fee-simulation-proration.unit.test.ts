// #3764 — the Assigned Plan card's Membership Fee Simulation shows the prorated first stretch of a
// plan joining its billing schedule mid-period, priced by the engine's own fee stream, and the
// Promotion's months are counted by #3024's day-15 rule: joined on or after the 15th, the stretch
// takes the Promotion without consuming one of its months.
//
// Each case checks the table against the Billing Event Forecast's Membership Fee lines, which are
// what Save & Pay and the persisted obligations charge, so the two cannot disagree.

import { describe, expect, it } from 'vitest';
import { computeAssignmentExampleTimeline } from '../domain/assignmentExampleTimeline';
import { computeAssignmentBillingEventSimulation } from '../domain/assignmentBillingEventSimulation';
import { SimulationAssignment } from '../domain/billingSimulation';
import { AppliedPromotionForBilling } from '../domain/promotionApplication';
import { NO_PERSONAL_FEE_BENEFIT } from '../domain/personalFeeBenefit';
import { toPlanDuration } from '../domain/planDuration';

const MONTHLY = { interval: 1, unit: 'month' as const };

const oneFreeMonth = (appliedAt: string): AppliedPromotionForBilling => ({
  name: 'Welcome', appliedAt, revokedAt: null,
  freeMonths: 1, paidMonths: 0, payBeforehandMonths: 0, bonusMonths: 0, membershipFeeBenefits: [],
});

function scenario(startsAt: string, promotions: AppliedPromotionForBilling[] = [], prepaid = { paid: 0, prepaid: 0 }) {
  const planDuration = toPlanDuration(0, prepaid.paid, 0, prepaid.prepaid, MONTHLY);
  const timeline = computeAssignmentExampleTimeline({
    context: { startsAt, planDuration, personalFeeBenefit: NO_PERSONAL_FEE_BENEFIT, promotions },
    cadence: MONTHLY,
    regularFeeOn: () => 31,
    alignTo: '2026-12-01',
    today: '2026-12-02',
  });
  const assignment: SimulationAssignment = {
    userMembershipId: 1, planName: 'Monthly', startsAt, endsAt: null,
    membershipFeePrice: 31, recurringInterval: 1, recurringUnit: 'month',
    promotions: promotions.map((p) => ({ ...p, grants: [] })),
    services: [], planBenefits: [], planDuration, personalFeeBenefit: NO_PERSONAL_FEE_BENEFIT,
    alignTo: '2026-12-01',
  };
  const forecast = computeAssignmentBillingEventSimulation({ assignment, from: startsAt }).dates
    .flatMap((g) => g.lines.filter((l) => l.kind === 'membership_fee').map((l) => [g.date, l.actual_charge] as const));
  const rows = timeline.periods.map((p) => [p.startsOn, p.waived ? 0 : p.amount] as const);
  return { timeline, forecast, rows };
}

describe('Membership Fee Simulation: prorated first stretch (#3764)', () => {
  it('shows the stretch before the first schedule date, at the engine\'s prorated amount', () => {
    const { timeline, forecast, rows } = scenario('2026-12-20');
    expect(timeline.periods[0]).toMatchObject({
      period: 0, startsOn: '2026-12-20', endsOn: '2026-12-31', amount: 12,
      proration: { proratedDays: 12, periodDays: 31 },
    });
    expect(timeline.periods[1]).toMatchObject({ period: 1, startsOn: '2027-01-01', endsOn: '2027-01-31', amount: 31 });
    expect(rows.slice(0, 3)).toEqual(forecast.slice(0, 3));
  });

  it('adds no stretch row for a plan starting on a schedule date', () => {
    const { timeline } = scenario('2026-12-01');
    expect(timeline.periods[0]).toMatchObject({ period: 1, startsOn: '2026-12-01' });
    expect(timeline.periods.some((p) => p.proration)).toBe(false);
  });

  it('collects the Pre-paid lump with the stretch and charges nothing on the first schedule date', () => {
    const { rows, forecast } = scenario('2026-12-20', [], { paid: 3, prepaid: 2 });
    expect(rows[0]).toEqual(['2026-12-20', 12 + 62]);
    expect(rows[1]).toEqual(['2027-01-01', 0]);
    // The forecast lists no line for a covered Pre-paid period; the table reads it "No charge".
    expect(rows.slice(0, 4).filter(([, a]) => a !== 0)).toEqual(forecast.slice(0, 2));
  });
});

describe('Membership Fee Promotion months and the day-15 rule (#3764, #3024)', () => {
  it('joined before the 15th: the signup month is the Promotion\'s free month', () => {
    const { rows, forecast } = scenario('2026-12-10', [oneFreeMonth('2026-12-10')]);
    expect(rows.slice(0, 3)).toEqual([['2026-12-10', 0], ['2027-01-01', 31], ['2027-02-01', 31]]);
    expect(rows.slice(0, 3)).toEqual(forecast.slice(0, 3));
  });

  it('joined on the 15th or later: the stretch is free and the free month is still January', () => {
    const { timeline, rows, forecast } = scenario('2026-12-20', [oneFreeMonth('2026-12-20')]);
    expect(rows.slice(0, 3)).toEqual([['2026-12-20', 0], ['2027-01-01', 0], ['2027-02-01', 31]]);
    expect(timeline.periods[1].status).toBe('free_promotion');
    expect(rows.slice(0, 3)).toEqual(forecast.slice(0, 3));
  });

  it('the 15th itself counts as "on or after"', () => {
    const { rows } = scenario('2026-12-15', [oneFreeMonth('2026-12-15')]);
    expect(rows.slice(0, 3)).toEqual([['2026-12-15', 0], ['2027-01-01', 0], ['2027-02-01', 31]]);
  });
});
