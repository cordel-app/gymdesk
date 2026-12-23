import { describe, expect, it } from 'vitest';
import { mergeBillingEventForecasts, tagForecastAssignment } from '../api/me-billing-forecast';
import {
  type BillingEventForecast,
  planNextPayment,
  productNextPayment,
} from '../../../apps/member/src/lib/memberPayments';

// #3235 — a plan or Product card in My Products shows the next scheduled payment
// it is part of, found through the forecast's assignment tag.

const line = (kind: 'membership_fee' | 'product', productId: number | null, amount: number) => ({
  kind, label: 'x', product_id: productId, mandatory: false, quantity: 1, unit_price: amount,
  regular_price: amount, actual_charge: amount, prepaid_periods: null, prepaid_cadence: null, benefits: [],
});

const result = (dates: { date: string; lines: ReturnType<typeof line>[] }[]) => ({
  available: true, reason: null, currency: 'EUR' as const, anchor_date: dates[0]?.date ?? null,
  horizon_date: null, tax_included: true, truncated: false,
  dates: dates.map((d) => ({ ...d, total: d.lines.reduce((s, l) => s + l.actual_charge, 0), cycle: null })),
  total: 0, cycle: null,
}) as any;

describe('tagForecastAssignment + merge', () => {
  it('names the assignment on every line and keeps it through the merge by date', () => {
    const a = tagForecastAssignment(result([{ date: '2026-12-01', lines: [line('membership_fee', null, 40)] }]), 7);
    const b = tagForecastAssignment(result([
      { date: '2026-12-01', lines: [line('membership_fee', null, 30)] },
      { date: '2027-01-01', lines: [line('membership_fee', null, 30), line('product', 9, 5)] },
    ]), 8);
    const merged = mergeBillingEventForecasts([a, b]) as unknown as BillingEventForecast;
    expect(merged.dates[0].total).toBe(70);
    expect(merged.dates[0].lines.map((l) => l.user_membership_id)).toEqual([7, 8]);

    // The plan's next payment is the whole payment it is part of, not its own line.
    expect(planNextPayment(merged, 8)?.date).toBe('2026-12-01');
    expect(planNextPayment(merged, 8)?.total).toBe(70);
    expect(productNextPayment(merged, { product_id: 9 })?.date).toBe('2027-01-01');
  });

  it('answers null with no assignment, no match or no forecast', () => {
    const f = tagForecastAssignment(result([{ date: '2026-12-01', lines: [line('membership_fee', null, 40)] }]), 7) as BillingEventForecast;
    expect(planNextPayment(f, null)).toBeNull();
    expect(planNextPayment(f, 99)).toBeNull();
    expect(productNextPayment(f, { product_id: 3 })).toBeNull();
    expect(planNextPayment({ ...f, available: false }, 7)).toBeNull();
  });
});

describe('#3463 — a zero-amount payment is never the Next payment', () => {
  it('skips a zero-value next cycle and shows the following positive one', () => {
    const f = tagForecastAssignment(result([
      { date: '2026-12-01', lines: [line('membership_fee', null, 0), line('product', 9, 0)] },
      { date: '2027-01-01', lines: [line('membership_fee', null, 40), line('product', 9, 5)] },
    ]), 7) as BillingEventForecast;
    const plan = planNextPayment(f, 7);
    expect(plan?.date).toBe('2027-01-01');
    expect(plan?.total).toBe(45);
    expect(productNextPayment(f, { product_id: 9 })?.date).toBe('2027-01-01');
  });

  it('skips several consecutive zero-value cycles', () => {
    const f = tagForecastAssignment(result([
      { date: '2026-12-01', lines: [line('membership_fee', null, 0)] },
      { date: '2027-01-01', lines: [line('membership_fee', null, 0)] },
      { date: '2027-02-01', lines: [line('membership_fee', null, 0)] },
      { date: '2027-03-01', lines: [line('membership_fee', null, 30)] },
    ]), 7) as BillingEventForecast;
    expect(planNextPayment(f, 7)?.date).toBe('2027-03-01');
    expect(planNextPayment(f, 7)?.total).toBe(30);
  });

  it('answers null when no future cycle charges anything', () => {
    const f = tagForecastAssignment(result([
      { date: '2026-12-01', lines: [line('membership_fee', null, 0), line('product', 9, 0)] },
      { date: '2027-01-01', lines: [line('membership_fee', null, 0), line('product', 9, 0)] },
    ]), 7) as BillingEventForecast;
    expect(planNextPayment(f, 7)).toBeNull();
    expect(productNextPayment(f, { product_id: 9 })).toBeNull();
  });

  it('keeps a date where the plan line is free but the payment it is part of is not', () => {
    const f = mergeBillingEventForecasts([
      tagForecastAssignment(result([{ date: '2026-12-01', lines: [line('membership_fee', null, 0)] }]), 7),
      tagForecastAssignment(result([{ date: '2026-12-01', lines: [line('membership_fee', null, 25)] }]), 8),
    ]) as unknown as BillingEventForecast;
    expect(planNextPayment(f, 7)?.total).toBe(25);
  });
});

describe('#4712 — a Product card states its own next payment', () => {
  const productLine = (over: object) => ({ ...line('product', 9, 5), source: 'product', ...over });

  it('ignores the same Product included in a plan or held on another line', () => {
    const f = tagForecastAssignment(result([
      { date: '2026-12-01', lines: [productLine({ source: 'plan' })] },
      { date: '2026-12-15', lines: [productLine({ line_ref: 70 })] },
      { date: '2027-01-01', lines: [productLine({ line_ref: 71 })] },
    ] as any), 7) as BillingEventForecast;
    expect(productNextPayment(f, { product_id: 9, line_ref: 71 })?.date).toBe('2027-01-01');
    expect(productNextPayment(f, { product_id: 9, line_ref: 72 })).toBeNull();
  });

  it("takes the server's scheduled Billing Event over a forecast date that was pre-paid", () => {
    const f = tagForecastAssignment(result([
      { date: '2027-01-01', lines: [line('membership_fee', null, 40), productLine({ line_ref: 71 })] },
    ] as any), 7) as BillingEventForecast;
    const next_payment = { date: '2027-02-01', amount: 45 };
    expect(planNextPayment(f, 7, next_payment)).toEqual({ date: '2027-02-01', total: 45 });
    expect(productNextPayment(f, { product_id: 9, line_ref: 71, next_payment })).toEqual({ date: '2027-02-01', total: 45 });
  });

  it("reads the server's scheduled Billing Event when the member holds no plan to forecast", () => {
    const none = { ...result([]), available: false } as BillingEventForecast;
    expect(productNextPayment(none, { product_id: 9, next_payment: { date: '2027-01-01', amount: 12.5 } }))
      .toEqual({ date: '2027-01-01', total: 12.5 });
    expect(productNextPayment(none, { product_id: 9, next_payment: null })).toBeNull();
  });
});
