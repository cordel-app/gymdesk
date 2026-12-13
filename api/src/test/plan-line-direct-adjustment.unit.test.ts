// #4338 stage 1 — an Assigned Membership Plan's Direct Adjustment: the five actions on a plan
// line and on the Membership Fee (the Personal Membership Fee Benefit), with the stack / lowest
// wins rule, a fixed amount per unit and per period, and the reasons a line records.

import { describe, expect, it } from 'vitest';
import { SimulationAssignment, SimulationPlanBenefit } from '../domain/billingSimulation';
import { computeAssignmentBillingEventSimulation } from '../domain/assignmentBillingEventSimulation';
import { NO_PERSONAL_FEE_BENEFIT, applyPersonalFeeBenefit, toPersonalFeeBenefit } from '../domain/personalFeeBenefit';
import { NO_PLAN_DURATION } from '../domain/planDuration';
import { planBenefitPrices } from '../domain/planBenefitPrices';
import { planLineAdjustment } from '../domain/billingSimulation';

const TODAY = '2026-11-01';

const line = (over: Partial<SimulationPlanBenefit>): SimulationPlanBenefit => ({
  productId: 1, name: 'Locker', category: 'periodical', billingFrequency: 'month',
  unitPrice: 20, quantity: 1, sessionFrequency: null,
  benefit: { action: 'no_benefit', value: null }, directDiscountPercent: null, ...over,
});

const assignment = (planBenefits: SimulationPlanBenefit[], extra: Partial<SimulationAssignment> = {}): SimulationAssignment => ({
  userMembershipId: 1, planName: 'Plan', startsAt: TODAY, endsAt: null,
  membershipFeePrice: 50, recurringInterval: 1, recurringUnit: 'month',
  promotions: [], services: [], planBenefits,
  planDuration: NO_PLAN_DURATION, personalFeeBenefit: NO_PERSONAL_FEE_BENEFIT,
  membershipFeeUnits: 1,
  ...extra,
});

const linesOf = (a: SimulationAssignment, label: string) =>
  computeAssignmentBillingEventSimulation({ assignment: a, from: TODAY }).dates
    .flatMap((g) => g.lines.filter((l) => l.label === label));
const feesOf = (a: SimulationAssignment) =>
  computeAssignmentBillingEventSimulation({ assignment: a, from: TODAY }).dates
    .flatMap((g) => g.lines.filter((l) => l.kind === 'membership_fee'));

describe('a plan line with each Direct Adjustment', () => {
  it('a Fixed Discount stacks after the treatment and is per unit', () => {
    // 2 × 20 → 50% treatment → 20 → 2 × 3 off → 14
    const a = assignment([line({ quantity: 2, benefit: { action: 'percentage_discount', value: 50 },
      directAdjustment: { action: 'fixed_discount', value: 3 } })]);
    const first = linesOf(a, 'Locker')[0];
    expect(first.actual_charge).toBe(14);
    expect(first.benefits.map((b) => b.source)).toEqual(['membership_plan', 'personal']);
    expect(first.benefits[1]).toMatchObject({ action: 'fixed_discount', value: 3, code: 'direct_fixed_discount' });
  });

  it('a Fixed Discount larger than the price makes the line free, never negative', () => {
    const a = assignment([line({ directAdjustment: { action: 'fixed_discount', value: 50 } })]);
    expect(linesOf(a, 'Locker').every((l) => l.actual_charge === 0)).toBe(true);
  });

  it('a Fixed Price wins only when lower, and then records only itself', () => {
    const treated = { action: 'percentage_discount' as const, value: 50 };
    // 20 → 50% → 10: a Fixed Price of 12 is higher, so the treatment stays.
    const higher = linesOf(assignment([line({ benefit: treated, directAdjustment: { action: 'fixed_price', value: 12 } })]), 'Locker')[0];
    expect(higher.actual_charge).toBe(10);
    expect(higher.benefits.map((b) => b.source)).toEqual(['membership_plan']);
    // A Fixed Price of 8 is lower: it prices the line, and the treatment's reason is dropped.
    const lower = linesOf(assignment([line({ benefit: treated, directAdjustment: { action: 'fixed_price', value: 8 } })]), 'Locker')[0];
    expect(lower.actual_charge).toBe(8);
    expect(lower.benefits).toEqual([expect.objectContaining({ source: 'personal', action: 'fixed_price', code: 'direct_fixed_price' })]);
  });

  it('a Fixed Price is per unit', () => {
    const a = assignment([line({ quantity: 3, directAdjustment: { action: 'fixed_price', value: 15 } })]);
    expect(linesOf(a, 'Locker')[0].actual_charge).toBe(45);
  });

  it('a Waive makes the line free and records only itself', () => {
    const l = linesOf(assignment([line({ directAdjustment: { action: 'waive', value: null } })]), 'Locker')[0];
    expect(l.actual_charge).toBe(0);
    expect(l.benefits).toEqual([expect.objectContaining({ source: 'personal', action: 'waive', code: 'direct_waive' })]);
  });

  it('a legacy percentage keeps its meaning, and an explicit pair overrides it', () => {
    expect(linesOf(assignment([line({ directDiscountPercent: 25 })]), 'Locker')[0].actual_charge).toBe(15);
    expect(linesOf(assignment([line({ directAdjustment: { action: 'percentage_discount', value: 25 } })]), 'Locker')[0].actual_charge).toBe(15);
    expect(linesOf(assignment([line({ directDiscountPercent: 25, directAdjustment: null })]), 'Locker')[0].actual_charge).toBe(20);
    expect(planLineAdjustment({ directDiscountPercent: 25 })).toEqual({ action: 'percentage_discount', value: 25 });
  });

  it('a one-off line takes it too', () => {
    const a = assignment([line({ productId: 3, name: 'Kit', category: 'oneoff', billingFrequency: 'once', unitPrice: 40, quantity: 2,
      directAdjustment: { action: 'fixed_price', value: 25 } })]);
    expect(linesOf(a, 'Kit')[0].actual_charge).toBe(50);
  });
});

describe('the Membership Fee with each Direct Adjustment (the Personal Membership Fee Benefit)', () => {
  const withFee = (action: string, value: number | null, extra: Partial<SimulationAssignment> = {}) =>
    assignment([], { personalFeeBenefit: toPersonalFeeBenefit(action, value), ...extra });

  it('reads the five actions, and an unusable value as none', () => {
    expect(toPersonalFeeBenefit('fixed_price', '30.00')).toEqual({ action: 'fixed_price', value: 30 });
    expect(toPersonalFeeBenefit('waive', null)).toEqual({ action: 'waive', value: null });
    expect(toPersonalFeeBenefit('fixed_discount', null)).toEqual(NO_PERSONAL_FEE_BENEFIT);
    expect(toPersonalFeeBenefit('bogus', 5)).toEqual(NO_PERSONAL_FEE_BENEFIT);
  });

  it('a Fixed Price is lowest wins, a Fixed Discount stacks, a Waive is free', () => {
    expect(feesOf(withFee('fixed_price', 30))[0].actual_charge).toBe(30);
    expect(feesOf(withFee('fixed_price', 30))[0].benefits).toEqual([expect.objectContaining({ action: 'fixed_price', code: 'personal_fee_benefit' })]);
    const above = feesOf(withFee('fixed_price', 60))[0];
    expect(above.actual_charge).toBe(50);
    expect(above.benefits).toEqual([]);
    expect(feesOf(withFee('fixed_discount', 5))[0].actual_charge).toBe(45);
    expect(feesOf(withFee('waive', null))[0].actual_charge).toBe(0);
    expect(feesOf(withFee('percentage_discount', 10))[0].actual_charge).toBe(45);
  });

  it('a fixed amount is per fee period inside a pre-paid lump', () => {
    expect(applyPersonalFeeBenefit(150, { action: 'fixed_price', value: 30 }, 3)).toBe(90);
    expect(applyPersonalFeeBenefit(150, { action: 'fixed_discount', value: 5 }, 3)).toBe(135);
  });

  it('a per-member fee takes each member\'s own adjustment', () => {
    const a = withFee('no_benefit', null, {
      membershipFeeUnits: 2,
      membershipFeeMemberDiscounts: [{ action: 'fixed_price', value: 30 }, null],
    });
    expect(feesOf(a)[0].actual_charge).toBe(80);
  });
});

describe('the displayed Final Price uses the same arithmetic', () => {
  it('quotes each action VAT-inclusive', () => {
    const none = { action: 'no_benefit' as const, value: null };
    expect(planBenefitPrices(20, 3, none, { action: 'fixed_price', value: 15 }).final_line_price_incl_tax).toBe(45);
    expect(planBenefitPrices(20, 3, none, { action: 'fixed_discount', value: 2 }).final_price_incl_tax).toBe(18);
    expect(planBenefitPrices(20, 3, none, { action: 'waive', value: null }).final_line_price_incl_tax).toBe(0);
    expect(planBenefitPrices(20, 1, none, 10).final_price_incl_tax).toBe(18);
  });
});
