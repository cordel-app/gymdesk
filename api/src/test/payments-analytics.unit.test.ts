// #4912 — the combinations behind the Payments Dashboard's analysis charts.
import { describe, expect, it } from 'vitest';
import { spreadCents } from '../domain/centAllocation';
import type { ChartEventInput } from '../domain/monthlyBillingChart';
import {
  type RevenueCategoryAmount, type RevenuePayment, debtAging, monthlyStatusBreakdown, revenueBreakdown, revenueMethod,
} from '../domain/paymentsAnalytics';

const TODAY = '2027-01-15';

const event = (over: Partial<ChartEventInput>): ChartEventInput => ({
  event_type: 'charge_created', amount: 10, billing_date: '2027-01-20', created_at: '2026-12-01 10:00:00',
  status: 'scheduled', cancelled: false, latest_tx_status: null, paid_at: null, ...over,
});

describe('monthlyStatusBreakdown', () => {
  it('always has the three statuses, at 0 % in a month with nothing', () => {
    const [month] = monthlyStatusBreakdown(TODAY, []);
    expect(month.month).toBe('2027-01');
    expect(month.total).toBe(0);
    expect(month.statuses).toEqual([
      { key: 'paid', amount: 0, percent: 0 }, { key: 'failed', amount: 0, percent: 0 }, { key: 'scheduled', amount: 0, percent: 0 },
    ]);
  });

  it('gives each status its share of the month and leaves the others out, named', () => {
    const months = monthlyStatusBreakdown(TODAY, [
      event({ amount: 50, status: 'paid', paid_at: '2027-01-03 10:00:00' }),
      event({ amount: 30, status: 'failed' }),
      event({ amount: 20 }),
      event({ amount: 7, status: 'pending' }),
      event({ amount: 5, status: 'overdue' }),
      // A waiver is a completed attempt, and no money.
      event({ amount: 9, status: 'waived', paid_at: '2027-01-03 10:00:00' }),
      event({ amount: 99, status: 'cancelled', cancelled: true }),
      event({ amount: 40, billing_date: '2027-02-10' }),
    ]);
    expect(months[0].total).toBe(100);
    expect(months[0].statuses.map((s) => [s.key, s.amount, s.percent])).toEqual([['paid', 50, 50], ['failed', 30, 30], ['scheduled', 20, 20]]);
    expect(months[0].excluded).toEqual([
      { status: 'overdue', amount: 5 }, { status: 'pending', amount: 7 }, { status: 'waived', amount: 9 },
    ]);
    expect(months[1].total).toBe(40);
  });
});

describe('debtAging', () => {
  const owed = (due_date: string, amount = 10, collected = 0) => ({ due_date, amount, collected });

  it('puts each boundary day in exactly one bucket', () => {
    const count = (due: string) => debtAging('2027-03-31', [owed(due)]).buckets.map((b) => b.count);
    expect(count('2027-03-30')).toEqual([1, 0, 0, 0]); // 1 day
    expect(count('2027-03-24')).toEqual([1, 0, 0, 0]); // 7
    expect(count('2027-03-23')).toEqual([0, 1, 0, 0]); // 8
    expect(count('2027-03-01')).toEqual([0, 1, 0, 0]); // 30
    expect(count('2027-02-28')).toEqual([0, 0, 1, 0]); // 31
    expect(count('2027-01-30')).toEqual([0, 0, 1, 0]); // 60
    expect(count('2027-01-29')).toEqual([0, 0, 0, 1]); // 61
  });

  it('counts the balance still owed, and keeps what is not overdue yet apart', () => {
    const aging = debtAging(TODAY, [owed('2027-01-10', 50, 20), owed('2027-01-10', 30, 30), owed(TODAY, 15)]);
    expect(aging.total).toBe(30);
    expect(aging.buckets[0]).toEqual({ key: 'days_1_7', amount: 30, count: 1 });
    expect(aging.not_overdue).toBe(15);
  });
});

describe('spreadCents', () => {
  it('always adds up to the total', () => {
    expect(spreadCents([1, 1, 1], 100)).toEqual([34, 33, 33]);
    expect(spreadCents([0, 0], 100)).toEqual([0, 0]);
  });
});

describe('revenueBreakdown', () => {
  const pay = (over: Partial<RevenuePayment>): RevenuePayment => ({
    id: 1, amount: 100, refunded: null, method: 'provider', source: 'billing_run', payment_method_code: 'monei', ...over,
  });
  const line = (category: RevenueCategoryAmount['category'], amount: number, payment_id = 1) => ({ payment_id, category, amount });
  const categories = (r: ReturnType<typeof revenueBreakdown>) =>
    Object.fromEntries(r.by_category.filter((c) => c.amount > 0).map((c) => [c.key, c.amount]));

  it('reads the method from the payment, and names one it does not know Other', () => {
    expect(revenueMethod(pay({ payment_method_code: 'cash' }))).toBe('cash');
    expect(revenueMethod(pay({ payment_method_code: null, method: 'card_terminal' }))).toBe('card');
    expect(revenueMethod(pay({ payment_method_code: null, source: 'customer' }))).toBe('members_app');
    expect(revenueMethod(pay({ payment_method_code: 'bizum' }))).toBe('other');
  });

  it('spreads a partial payment over the lines in proportion', () => {
    const r = revenueBreakdown([pay({ amount: 50 })], [line('memberships', 75), line('products', 25)], []);
    expect(categories(r)).toEqual({ memberships: 37.5, products: 12.5 });
  });

  it('takes a refund of selected lines from those lines only', () => {
    const r = revenueBreakdown([pay({ refunded: 25 })], [line('memberships', 75), line('products', 25)], [line('products', 25)]);
    expect(categories(r)).toEqual({ memberships: 75 });
    expect(r.total).toBe(75);
  });

  it('spreads any other refund over what the named ones left', () => {
    const r = revenueBreakdown(
      [pay({ refunded: 55 })], [line('memberships', 60), line('products', 40)], [line('products', 25)],
    );
    // 60 + 15 are left after the named refund; the other 30 come off both in proportion.
    expect(categories(r)).toEqual({ memberships: 36, products: 9 });
  });

  it('leaves a fully refunded payment out, and calls a payment with no lines Other', () => {
    const r = revenueBreakdown([pay({ refunded: 100 }), pay({ id: 2, amount: 12 })], [line('memberships', 100)], []);
    expect(categories(r)).toEqual({ other: 12 });
    expect(r.total).toBe(12);
  });

  it('adds up to the collected total in both charts, to the cent', () => {
    const payments = Array.from({ length: 7 }, (_, i) => pay({ id: i + 1, amount: 33.33, refunded: 1.01 * i }));
    const lines = payments.flatMap((p) => [line('memberships', 11.11, p.id), line('products', 11.11, p.id), line('rentals', 11.11, p.id)]);
    const r = revenueBreakdown(payments, lines, []);
    const sum = (parts: { amount: number }[]) => Math.round(parts.reduce((s, p) => s + p.amount, 0) * 100) / 100;
    expect(r.total).toBe(212.1);
    expect(sum(r.by_method)).toBe(212.1);
    expect(sum(r.by_category)).toBe(212.1);
  });
});
