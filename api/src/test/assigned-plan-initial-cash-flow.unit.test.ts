// #3960 stage 4 — where an Assigned Plan's projections start, and what the Billing – Plan
// Simulation chart then plots: an unpaid plan's initial cash flow on its charge date. Pure.

import { describe, expect, it } from 'vitest';
import {
  assignmentForecastStart, computeAssignmentBillingEventSimulation,
} from '../domain/assignmentBillingEventSimulation';
import type { SimulationAssignment, SimulationPromotion } from '../domain/billingSimulation';
import { NO_PERSONAL_FEE_BENEFIT } from '../domain/personalFeeBenefit';
import { toPlanDuration } from '../domain/planDuration';

const MONTHLY = { interval: 1, unit: 'month' as const };

describe('assignmentForecastStart()', () => {
  it.each(['in_cart', 'pending_payment'])('an unpaid %s plan that already started is projected from its start', (status) => {
    expect(assignmentForecastStart(status, '2027-01-01', '2027-01-10')).toBe('2027-01-01');
  });

  it.each(['active', 'paused', 'to_be_canceled', 'active_cancel_at_period_end', 'cancelled', 'expired'])(
    'a %s plan is projected from today: what is behind it is the ledger\'s', (status) => {
      expect(assignmentForecastStart(status, '2027-01-01', '2027-01-10')).toBe('2027-01-10');
    });

  it('an unpaid plan starting today or later is projected from today', () => {
    expect(assignmentForecastStart('in_cart', '2027-01-10', '2027-01-10')).toBe('2027-01-10');
    expect(assignmentForecastStart('in_cart', '2027-02-01', '2027-01-10')).toBe('2027-01-10');
  });

  it('an unknown status is projected from today, and timestamps are read as dates', () => {
    expect(assignmentForecastStart(null, '2027-01-01', '2027-01-10')).toBe('2027-01-10');
    expect(assignmentForecastStart(undefined, '2027-01-01', '2027-01-10')).toBe('2027-01-10');
    expect(assignmentForecastStart('in_cart', '2027-01-01T00:00:00.000Z', '2027-01-10T08:00:00.000Z')).toBe('2027-01-01');
  });
});

const fixedPrice = (appliedAt: string): SimulationPromotion => ({
  name: 'Fixed', appliedAt, revokedAt: null,
  freeMonths: 0, paidMonths: 4, payBeforehandMonths: 4, bonusMonths: 0,
  membershipFeeBenefits: [{ action: 'fixed_price', value: 10, enabled: true, durationMonths: 3, durationUnit: 'billing_periods' }],
  grants: [],
} as SimulationPromotion);

const assignment = (over: Partial<SimulationAssignment> = {}): SimulationAssignment => ({
  userMembershipId: 1, planName: 'Plan', startsAt: '2027-01-01', endsAt: null,
  membershipFeePrice: 100, recurringInterval: 1, recurringUnit: 'month',
  promotions: [fixedPrice('2027-01-01')], services: [], planBenefits: [],
  planDuration: toPlanDuration(1, 0, 0, 0, MONTHLY, false), personalFeeBenefit: NO_PERSONAL_FEE_BENEFIT,
  ...over,
} as SimulationAssignment);

const points = (status: string, today: string, a = assignment()) =>
  computeAssignmentBillingEventSimulation({
    assignment: a, showPrepaidCovered: true, from: assignmentForecastStart(status, a.startsAt, today),
  }).dates.map((d) => [d.date, d.total]);

describe('the chart\'s points for the issue\'s example (€120 first payment)', () => {
  it('an unpaid plan viewed after its start still plots the €120 on its charge date', () => {
    expect(points('in_cart', '2027-01-10')).toEqual([
      ['2027-01-01', 120], ['2027-02-01', 0], ['2027-03-01', 0], ['2027-04-01', 0], ['2027-05-01', 100],
    ]);
    expect(points('pending_payment', '2027-01-10')).toEqual(points('in_cart', '2027-01-10'));
  });

  it('the same plan once running shows only what is still ahead, never a second lump', () => {
    expect(points('active', '2027-01-10')).toEqual([
      ['2027-02-01', 0], ['2027-03-01', 0], ['2027-04-01', 0], ['2027-05-01', 100],
    ]);
  });

  it('a plan joining its schedule mid-period plots the prorated stretch plus the lump on the start date', () => {
    const a = assignment({
      startsAt: '2026-12-05', alignTo: '2026-12-01', planDuration: toPlanDuration(0, 0, 0, 0, MONTHLY, false),
      promotions: [fixedPrice('2026-12-05')],
    } as Partial<SimulationAssignment>);
    const unpaid = points('in_cart', '2026-12-20', a);
    expect(unpaid[0][0]).toBe('2026-12-05');
    // The Promotion's first period prorated (27 of 31 days at €10) + €10 + €10 + €100.
    expect(unpaid[0][1]).toBe(128.71);
    expect(unpaid.slice(1, 4).every(([, total]) => total === 0)).toBe(true);
    expect(unpaid[4]).toEqual(['2027-04-01', 100]);
    // Never the regular fee, nor a single period's price, in the lump's place.
    expect(unpaid.some(([date, total]) => date < '2027-04-01' && (total === 100 || total === 10))).toBe(false);
  });
});
