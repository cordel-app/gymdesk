// #4200 stage 3 — when a plan line and a Promotion grant both price the same Product, the member
// keeps the better offer: a grant never makes a plan line cost more than the plan's own treatment.
// Pure engine cases (no DB).

import { describe, expect, it } from 'vitest';
import {
  computeBillingSimulation,
  type SimulationAssignment,
  type SimulationGrant,
  type SimulationPlanBenefit,
  type SimulationPromotion,
} from '../domain/billingSimulation';
import { NO_PERSONAL_FEE_BENEFIT } from '../domain/personalFeeBenefit';
import { NO_PRODUCT_BENEFIT } from '../domain/productBenefitActions';
import { NO_PLAN_DURATION } from '../domain/planDuration';

const START = '2026-01-01';

const assignment = (over: Partial<SimulationAssignment>): SimulationAssignment => ({
  userMembershipId: 1, planName: 'Standard', startsAt: START, endsAt: null, membershipFeePrice: 100,
  recurringInterval: 1, recurringUnit: 'month', promotions: [], services: [], planBenefits: [],
  planDuration: NO_PLAN_DURATION, personalFeeBenefit: NO_PERSONAL_FEE_BENEFIT, ...over,
});
const promotion = (grants: SimulationGrant[]): SimulationPromotion => ({
  name: 'Welcome', appliedAt: START, revokedAt: null, freeMonths: 0, paidMonths: 0,
  payBeforehandMonths: 0, bonusMonths: 0, membershipFeeBenefits: [], grants,
});
const tshirt = (over: Partial<SimulationPlanBenefit> = {}): SimulationPlanBenefit => ({
  productId: 9, name: 'T-shirt', category: 'oneoff', billingFrequency: 'once', unitPrice: 25,
  quantity: 1, sessionFrequency: null, benefit: NO_PRODUCT_BENEFIT, ...over,
});
const tshirtGrant = (over: Partial<SimulationGrant> = {}): SimulationGrant => ({
  productId: 9, name: 'T-shirt', category: 'oneoff', billingFrequency: 'once', unitPrice: 25,
  quantity: 1, benefit: { action: 'fixed_price', value: 10 }, ...over,
});
const lineFor = (result: ReturnType<typeof computeBillingSimulation>, productId: number) =>
  result.sections.flatMap((s) => s.events).flatMap((e) => e.lines)
    .find((l: any) => l.kind === 'product' && l.product_id === productId) as any;

describe('a Promotion grant on a Product the plan already prices', () => {
  it('keeps the plan\'s free T-shirt rather than the Promotion\'s 10.00', () => {
    const line = lineFor(computeBillingSimulation({ assignments: [assignment({
      planBenefits: [tshirt({ benefit: { action: 'waive', value: null } })],
      promotions: [promotion([tshirtGrant()])],
    })] }), 9);
    expect(line.actual_charge).toBe(0);
    expect(line.benefits.map((b: any) => b.source)).toEqual(['membership_plan']);
  });

  it('takes the Promotion when it is the cheaper offer', () => {
    const line = lineFor(computeBillingSimulation({ assignments: [assignment({
      planBenefits: [tshirt()],
      promotions: [promotion([tshirtGrant()])],
    })] }), 9);
    expect(line.actual_charge).toBe(10);
    expect(line.benefits).toEqual([expect.objectContaining({ source: 'promotion', action: 'fixed_price', value: 10 })]);
  });

  it('keeps a recurring plan line\'s own discount over a dearer Fixed Price grant', () => {
    const line = lineFor(computeBillingSimulation({ assignments: [assignment({
      planBenefits: [tshirt({ productId: 7, name: 'Locker', category: 'periodical', billingFrequency: 'month',
        unitPrice: 20, benefit: { action: 'percentage_discount', value: 50 } })],
      promotions: [promotion([tshirtGrant({ productId: 7, name: 'Locker', category: 'periodical',
        billingFrequency: 'month', unitPrice: 20, quantity: 2, benefit: { action: 'fixed_price', value: 15 } })])],
    })] }), 7);
    expect(line.actual_charge).toBe(10);
    expect(line.benefits.every((b: any) => b.source !== 'promotion')).toBe(true);
  });
});
