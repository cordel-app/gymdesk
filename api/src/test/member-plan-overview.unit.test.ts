import { describe, it, expect } from 'vitest';
import { buildMemberPlanOverview, feePrepaymentOf, prepaidEndDate, withPerMemberProducts } from '../domain/memberPlanOverview';

describe('prepaidEndDate (#2426)', () => {
  const monthly = { interval: 1, unit: 'month' as const };
  it('is the day before the first charging period', () => {
    expect(prepaidEndDate('2026-11-07', 1, 3, monthly)).toBe('2027-03-06');
  });
  it('is null when nothing is pre-paid or there is no cadence', () => {
    expect(prepaidEndDate('2026-11-07', 1, 0, monthly)).toBeNull();
    expect(prepaidEndDate('2026-11-07', 0, 3, null)).toBeNull();
  });
  it('steps by the plan cadence (4 weeks)', () => {
    expect(prepaidEndDate('2026-11-07', 0, 2, { interval: 4, unit: 'week' })).toBe('2027-01-01');
  });
});

describe('buildMemberPlanOverview (#2426)', () => {
  const enriched = {
    free_periods: 1, paid_periods: 6, bonus_periods: 1, pay_beforehand_periods: 2,
    billing_policy: { recurring_billing_interval: 1, recurring_billing_unit: 'month', auto_renew: 1 },
    oneoff_benefits: [{ product_id: 3, product_name: 'Towel', quantity: 1, mandatory: 0, action: 'waive', value: null,
      product_billing_frequency: 'once', original_price_incl_tax: 10, final_price_incl_tax: 0,
      original_line_price_incl_tax: 10, final_line_price_incl_tax: 0 }],
    session_benefits: [], periodical_benefits: [],
    billing_event_simulation: { available: true, tax_included: true, dates: [{ date: '2026-11-07', total: 42.5, lines: [], cycle: 1 }, { date: '2026-12-07', total: 30, lines: [], cycle: 1 }] },
  };
  it('reports the plan as configured and takes the initial payment from the first simulated event', () => {
    const o = buildMemberPlanOverview(enriched, '2026-11-07');
    expect(o.billing_duration).toMatchObject({ free_periods: 1, paid_periods: 6, prepaid_periods: 2, bonus_periods: 1, auto_renew: true });
    expect(o.initial_payment).toBe(42.5);
    expect(o.products[0]).toMatchObject({ name: 'Towel', mandatory: false, final_price_incl_tax: 0, original_price_incl_tax: 10 });
    expect(o.prepaid_end_date).toBe('2027-02-06');
  });
  it('has no initial payment or pre-paid date when unavailable', () => {
    const o = buildMemberPlanOverview({ billing_event_simulation: { available: false, dates: [] } }, '2026-11-07');
    expect(o.initial_payment).toBeNull();
    expect(o.prepaid_end_date).toBeNull();
    expect(o.billing_duration.auto_renew).toBe(false);
  });
});

describe('declined optional Products (#2495)', () => {
  const row = (id: number, mandatory: number) => ({ product_id: id, product_name: `P${id}`, quantity: 1, mandatory,
    product_image_thumbnail_url: `t${id}`, product_image_url: `f${id}` });
  const enriched = {
    oneoff_benefits: [row(1, 1), row(2, 0)], session_benefits: [], periodical_benefits: [],
    declined_benefit_keys: ['oneoff:1', 'oneoff:2'],
    billing_event_simulation: { available: true, dates: [] },
  };
  it('flags only the optional line as declined, never a mandatory one, and keeps it listed', () => {
    const { products } = buildMemberPlanOverview(enriched, '2026-11-07');
    expect(products.map((p) => [p.product_id, p.declined])).toEqual([[1, false], [2, true]]);
  });
  it('reports each product thumbnail and full image', () => {
    const { products } = buildMemberPlanOverview(enriched, '2026-11-07');
    expect(products[1]).toMatchObject({ image_url: 't2', image_full_url: 'f2' });
  });
});

describe('included item recurrence (#3504)', () => {
  it('is recurring for a periodic Product or a renewing Session Benefit, One-off otherwise', () => {
    const { products } = buildMemberPlanOverview({
      oneoff_benefits: [{ product_id: 1, product_billing_frequency: 'once' }],
      session_benefits: [{ product_id: 2, frequency: 'week' }, { product_id: 3, frequency: null }],
      periodical_benefits: [{ product_id: 4, product_billing_frequency: 'month' }],
      billing_event_simulation: { available: false, dates: [] },
    }, '2026-11-07');
    expect(products.map((p) => [p.product_id, p.recurring])).toEqual([[1, false], [2, true], [3, false], [4, true]]);
    expect(products.every((p) => Array.isArray(p.access) && p.access.length === 0)).toBe(true);
  });
});

describe('selected optional Products in the totals (#4042)', () => {
  const line = (id: number) => ({ kind: 'product', product_id: id, label: `P${id}`, actual_charge: 5, regular_price: 5 });
  const periodical = (id: number, mandatory: number, frequency: string, price: number) => ({
    product_id: id, product_name: `P${id}`, quantity: 1, mandatory, product_billing_frequency: frequency,
    final_line_price_incl_tax: price,
  });
  const base = (declined: string[]) => ({
    amount_incl_tax: 40,
    billing_policy: { recurring_billing_interval: 1, recurring_billing_unit: 'month', auto_renew: 1 },
    oneoff_benefits: [{ product_id: 9, product_name: 'Towel', mandatory: 0, product_billing_frequency: 'once', final_line_price_incl_tax: 3 }],
    session_benefits: [],
    periodical_benefits: [periodical(1, 1, 'month', 10), periodical(2, 0, 'month', 12.5), periodical(3, 0, 'year', 99)],
    declined_benefit_keys: declined,
    billing_event_simulation: { available: true, dates: [{ date: '2026-12-07', total: 70, lines: [line(1), line(2), line(9)], cycle: 1 }] },
  });

  it('keeps the plan price when no optional is selected', () => {
    const o = buildMemberPlanOverview(base(['periodical:2', 'periodical:3', 'oneoff:9']), '2026-12-07');
    expect(o.recurring_total_incl_optionals).toBeNull();
    expect(o.initial_includes_optionals).toBe(false);
  });

  it('adds only a selected optional billed on the plan cadence to the recurring total', () => {
    const o = buildMemberPlanOverview(base(['oneoff:9']), '2026-12-07');
    expect(o.recurring_total_incl_optionals).toBe(52.5);
    expect(o.initial_includes_optionals).toBe(true);
  });

  it('flags the initial payment for a selected one-off optional without moving the recurring total', () => {
    const o = buildMemberPlanOverview(base(['periodical:2', 'periodical:3']), '2026-12-07');
    expect(o.recurring_total_incl_optionals).toBeNull();
    expect(o.initial_includes_optionals).toBe(true);
  });
});

describe('the Membership Fee item, first charges and center access (#4200 stage 2)', () => {
  const enriched = {
    amount_incl_tax: 40, membership_fee_scope: 'per_member', center_access_mode: 'specific_centers', online_access: 1,
    centers: [{ id: 2, name: 'South' }, { id: 1, name: 'North' }],
    oneoff_benefits: [{ product_id: 3, product_name: 'Towel', quantity: 1, mandatory: 1, product_billing_frequency: 'once' }],
    periodical_benefits: [{ product_id: 4, product_name: 'Locker', quantity: 1, mandatory: 1, product_billing_frequency: 'month' }],
    session_benefits: [],
    billing_event_simulation: { available: true, dates: [{ date: '2026-12-09', total: 50, lines: [
      { kind: 'membership_fee', product_id: null, regular_price: 40, actual_charge: 20,
        fee_split: { prorated: { days: 23, period_days: 31, start: '2026-12-09', end: '2026-12-31', amount: 20 }, prepaid: null },
        benefits: [{ source: 'promotion', name: 'Summer', action: 'percentage_discount', value: 50 }, { source: 'membership_plan', action: 'no_benefit' }] },
      { kind: 'product', product_id: 4, regular_price: 5, actual_charge: 3.71, proration: { prorated_days: 23, period_days: 31 }, benefits: [] },
    ] }] },
  };
  const o = buildMemberPlanOverview(enriched, '2026-12-09');
  it('reports the fee, its scope and its first charge with the proration basis and the promotion', () => {
    expect(o.membership_fee).toEqual({
      price: 40, scope: 'per_member', units: 1, line_price: 40, prepayment: null,
      first_charge: { regular_price: 40, actual_charge: 20, proration: { prorated_days: 23, period_days: 31 },
        adjustments: [{ source: 'promotion', name: 'Summer', action: 'percentage_discount', value: 50 }] },
    });
  });
  it("gives a Product its own first-date line, and nothing to an item the first date does not charge", () => {
    const locker = o.products.find((p) => p.product_id === 4)!;
    expect(locker.first_charge).toMatchObject({ actual_charge: 3.71, proration: { prorated_days: 23, period_days: 31 } });
    expect(o.products.find((p) => p.product_id === 3)!.first_charge).toBeNull();
  });
  it("reports the plan's centers in name order, with Online", () => {
    expect(o.center_access).toEqual({ mode: 'specific_centers', centers: ['North', 'South'], online: true, default_center_name: null });
  });
  it('quotes a per-member fee for every beneficiary, a per-family fee once (#4255)', () => {
    // The issue's regression: two members at 30.00 each is 60.00.
    expect(buildMemberPlanOverview({ ...enriched, amount_incl_tax: 30 }, '2026-12-09', 2).membership_fee)
      .toMatchObject({ price: 30, units: 2, line_price: 60 });
    expect(buildMemberPlanOverview({ ...enriched, amount_incl_tax: 30 }, '2026-12-09', 1).membership_fee)
      .toMatchObject({ price: 30, units: 1, line_price: 30 });
    expect(buildMemberPlanOverview({ ...enriched, amount_incl_tax: 30, membership_fee_scope: 'per_family' }, '2026-12-09', 3).membership_fee)
      .toMatchObject({ price: 30, scope: 'per_family', units: 1, line_price: 30 });
  });
  it("carries a Promotion's duration onto its adjustment (#4255)", () => {
    const withDuration = { ...enriched, billing_event_simulation: { available: true, dates: [{ date: '2026-12-09', total: 20, lines: [
      { kind: 'membership_fee', product_id: null, regular_price: 40, actual_charge: 20,
        benefits: [{ source: 'promotion', name: 'Promotion 1', action: 'percentage_discount', value: 50, duration: { count: 3, unit: 'month' } }] },
    ] }] } };
    expect(buildMemberPlanOverview(withDuration, '2026-12-09').membership_fee!.first_charge!.adjustments)
      .toEqual([{ source: 'promotion', name: 'Promotion 1', action: 'percentage_discount', value: 50, duration: { count: 3, unit: 'month' } }]);
  });
  it('has no fee item for a plan with no fee', () => {
    expect(buildMemberPlanOverview({ billing_event_simulation: { available: false, dates: [] } }, '2026-12-09').membership_fee).toBeNull();
  });
});

describe('feePrepaymentOf (#4329)', () => {
  it('reads a Promotion lump from prepaid_breakdown, for every fee owed, merging equal prices', () => {
    const line = { kind: 'membership_fee', actual_charge: 600, prepaid_periods: null,
      prepaid_breakdown: [{ source: 'promotion', periods: 2, amount: 100 }, { source: 'regular', periods: 1, amount: 100 }] };
    expect(feePrepaymentOf(line, 2)).toEqual({
      source: 'promotion', periods: 3, cadence: null, groups: [{ periods: 3, amount: 200 }], total: 600,
    });
  });
  it('keeps groups at different prices apart', () => {
    const line = { prepaid_breakdown: [{ source: 'promotion', periods: 2, amount: 50 }, { source: 'regular', periods: 1, amount: 80 }] };
    expect(feePrepaymentOf(line)).toMatchObject({ periods: 3, total: 180, groups: [{ periods: 2, amount: 50 }, { periods: 1, amount: 80 }] });
  });
  it('reads the Plan Pre-paid Duration, from the prepaid part of a split first charge', () => {
    const line = { actual_charge: 650, prepaid_periods: 3, prepaid_cadence: { interval: 1, unit: 'month' },
      fee_split: { prorated: { amount: 50 }, prepaid: { periods: 3, amount: 600 } } };
    expect(feePrepaymentOf(line)).toEqual({
      source: 'plan', periods: 3, cadence: { interval: 1, unit: 'month' }, groups: [{ periods: 3, amount: 200 }], total: 600,
    });
  });
  it('counts the lump once when both are reported (the Promotion one wins)', () => {
    const line = { actual_charge: 300, prepaid_periods: 3, prepaid_breakdown: [{ source: 'promotion', periods: 3, amount: 100 }] };
    expect(feePrepaymentOf(line)).toMatchObject({ source: 'promotion', periods: 3, total: 300 });
  });
  it('is null when the line collects no prepayment', () => {
    expect(feePrepaymentOf({ actual_charge: 30, prepaid_periods: null })).toBeNull();
    expect(feePrepaymentOf(null)).toBeNull();
  });
});

describe('withPerMemberProducts (#4329)', () => {
  const base = buildMemberPlanOverview({
    oneoff_benefits: [
      { product_id: 7, product_name: 'Locker', quantity: 1, mandatory: 1, product_one_per_member: 1,
        product_billing_frequency: 'once', original_price_incl_tax: 15, final_price_incl_tax: 15,
        original_line_price_incl_tax: 15, final_line_price_incl_tax: 15 },
      { product_id: 8, product_name: 'Towel', quantity: 2, mandatory: 1, product_one_per_member: 0,
        product_billing_frequency: 'once', original_price_incl_tax: 5, final_price_incl_tax: 5,
        original_line_price_incl_tax: 10, final_line_price_incl_tax: 10 },
    ],
    billing_event_simulation: { available: false, dates: [] },
  }, '2026-12-13');
  it('splits a One per Member Product per beneficiary; only the owner of it reads Already owned at 0', () => {
    const o = withPerMemberProducts(base, [
      { member_id: 1, name: 'Ana', owned_product_ids: new Set() },
      { member_id: 2, name: 'Ben', owned_product_ids: new Set([7]) },
    ]);
    const lockers = o.products.filter((p) => p.product_id === 7);
    expect(lockers.map((p) => [p.member_id, p.already_owned, p.final_line_price_incl_tax, p.quantity]))
      .toEqual([[1, false, 15, 1], [2, true, 0, 1]]);
    expect(o.products.filter((p) => p.product_id === 8)).toHaveLength(1);
  });
  it('changes nothing with no beneficiary', () => {
    expect(withPerMemberProducts(base, [])).toBe(base);
  });
});
