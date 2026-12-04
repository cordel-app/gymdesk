// #3881 — a Promotion's Pay Beforehand periods are paid up front: the first of them owes every
// prepaid period at the Membership Fee its own period resolves to, and the periods it covers bill
// no Membership Fee at all (#946's Pre-paid rule for a Plan, one entity over). The engine is the
// one place this is decided, so the Promotion card, an Assigned Plan's forecast and the persisted
// obligations agree. Pure: no DB, no HTTP.

import { describe, expect, it } from 'vitest';
import { SimulationAssignment, SimulationPromotion } from '../domain/billingSimulation';
import { computeAssignmentBillingEventSimulation } from '../domain/assignmentBillingEventSimulation';
import { NO_PERSONAL_FEE_BENEFIT } from '../domain/personalFeeBenefit';
import { NO_PLAN_DURATION } from '../domain/planDuration';

const promo = (appliedAt: string, over: Partial<SimulationPromotion> = {}): SimulationPromotion => ({
  name: 'Prepaid offer', appliedAt, revokedAt: null,
  freeMonths: 0, paidMonths: 3, payBeforehandMonths: 3, bonusMonths: 0,
  membershipFeeBenefits: [{ action: 'percentage_discount', value: 50, enabled: true, durationMonths: null }],
  grants: [],
  ...over,
} as SimulationPromotion);

const feeCharges = (startsAt: string, promotions: SimulationPromotion[], alignTo: string | null = null) => {
  const a: SimulationAssignment = {
    userMembershipId: 1, planName: 'Plan', startsAt, endsAt: null,
    membershipFeePrice: 70, recurringInterval: 1, recurringUnit: 'month',
    promotions, services: [], planBenefits: [],
    planDuration: NO_PLAN_DURATION, personalFeeBenefit: NO_PERSONAL_FEE_BENEFIT,
    ...(alignTo ? { alignTo } : {}),
  };
  return computeAssignmentBillingEventSimulation({ assignment: a, from: startsAt }).dates
    .flatMap((g) => g.lines.filter((l) => l.kind === 'membership_fee').map((l) => [g.date, l.actual_charge] as const))
    .slice(0, 4);
};

describe('a Promotion\'s Pay Beforehand periods (#3881)', () => {
  it('collects three discounted periods up front and bills nothing until the regular price', () => {
    expect(feeCharges('2026-11-01', [promo('2026-11-01')])).toEqual([
      ['2026-11-01', 105], // 3 × (70 × 50%)
      ['2027-02-01', 70],
    ]);
  });

  it('bills the paid periods after the prepaid ones one at a time', () => {
    expect(feeCharges('2026-11-01', [promo('2026-11-01', { paidMonths: 3, payBeforehandMonths: 2 })])).toEqual([
      ['2026-11-01', 70], ['2027-01-01', 35], ['2027-02-01', 70],
    ]);
  });

  it('a single prepaid period is that period\'s own charge, as before', () => {
    expect(feeCharges('2026-11-01', [promo('2026-11-01', { paidMonths: 2, payBeforehandMonths: 1 })])).toEqual([
      ['2026-11-01', 35], ['2026-12-01', 35], ['2027-01-01', 70],
    ]);
  });

  it('joined before the 15th, the prorated stretch is the first prepaid period and collects the rest', () => {
    // 21/30 × 35 = 24.5 for the stretch, plus December and January at 35 each.
    expect(feeCharges('2026-11-10', [promo('2026-11-10')], '2026-11-01')).toEqual([
      ['2026-11-10', 94.5],
      ['2027-02-01', 70],
    ]);
  });

  it('joined after the 15th, the stretch takes one period\'s price and the lump falls on the first schedule date', () => {
    // #3764 — the stretch does not consume a Promotion month: 4/30 × 35, then the 3 months up front.
    expect(feeCharges('2026-11-27', [promo('2026-11-27')], '2026-11-01')).toEqual([
      ['2026-11-27', 4.67],
      ['2026-12-01', 105],
      ['2027-03-01', 70],
    ]);
  });
});

// #3925 — a fixed-price Membership Fee Promotion for three periods, with four Paid and four Pay
// Beforehand periods: the first charge collects €10 × 3 plus the Plan's regular fee for period 4,
// the covered periods bill nothing, and only a display projection draws them as Prepaid (€0.00).
describe('a fixed-price Promotion whose Pay Beforehand outlasts its Duration (#3925)', () => {
  const fixed = (appliedAt: string) => promo(appliedAt, {
    paidMonths: 4, payBeforehandMonths: 4,
    membershipFeeBenefits: [{
      action: 'fixed_price', value: 10, enabled: true, durationMonths: 3, durationUnit: 'billing_periods',
    }],
  } as Partial<SimulationPromotion>);
  const assignment = (): SimulationAssignment => ({
    userMembershipId: 1, planName: 'Plan', startsAt: '2026-11-01', endsAt: null,
    membershipFeePrice: 70, recurringInterval: 1, recurringUnit: 'month',
    promotions: [fixed('2026-11-01')], services: [], planBenefits: [],
    planDuration: NO_PLAN_DURATION, personalFeeBenefit: NO_PERSONAL_FEE_BENEFIT,
  } as SimulationAssignment);
  const fees = (show: boolean) => computeAssignmentBillingEventSimulation({
    assignment: assignment(), from: '2026-11-01', showPrepaidCovered: show,
  }).dates.flatMap((g) => g.lines.filter((l) => l.kind === 'membership_fee')
    .map((l) => ({ date: g.date, charge: l.actual_charge, covered: l.prepaid_covered === true })));

  it('collects €30 plus the regular fee of period 4 up front and charges no covered period again', () => {
    // The persisted obligations come from this projection without the display flag.
    expect(fees(false).slice(0, 2)).toEqual([
      { date: '2026-11-01', charge: 100, covered: false }, // 10 + 10 + 10 + 70
      { date: '2027-03-01', charge: 70, covered: false },
    ]);
  });

  it('a display projection shows each covered period as a €0.00 Prepaid line', () => {
    expect(fees(true).slice(0, 5)).toEqual([
      { date: '2026-11-01', charge: 100, covered: false },
      { date: '2026-12-01', charge: 0, covered: true },
      { date: '2027-01-01', charge: 0, covered: true },
      { date: '2027-02-01', charge: 0, covered: true },
      { date: '2027-03-01', charge: 70, covered: false },
    ]);
  });
});
