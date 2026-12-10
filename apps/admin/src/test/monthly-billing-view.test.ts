// #3576 — the monthly billing bars label the API's totals and compute nothing;
// #4220 moved them to Payment & Billing → Dashboard and adds a trend line over them.

import { describe, expect, it } from 'vitest';
import {
  euroAxisLabel, monthlyBillingBars, monthlyBillingTrendLine, monthlyBillingTrendValues,
} from '@/app/[locale]/payments/dashboard/monthlyBillingView';
import { DEFAULT_GYM_FORMAT } from '@/lib/gymFormat';

const row = (month: string, total: number) => ({ month, start: `${month}-01`, end: `${month}-28`, paid: 0, scheduled: total, forecasted: 0, total });

describe('monthlyBillingBars', () => {
  it('draws one bar per month with the month on the axis and the total inside', () => {
    const bars = monthlyBillingBars({ today: '2026-11-20', months: [row('2026-11', 1234.5), row('2026-12', 0)] }, DEFAULT_GYM_FORMAT);
    expect(bars).toHaveLength(2);
    expect(bars[0].category).toBe('11/2026');
    expect(bars[0].value).toBe(1234.5);
    expect(bars[0].valueLabel).toBe('1.234,50 €');
    expect(bars[1].value).toBe(0);
    expect(bars[1].valueLabel).toBe('');
  });

  it('labels the euro axis in whole euros', () => {
    expect(euroAxisLabel(2500, DEFAULT_GYM_FORMAT)).toBe('2.500 €');
  });
});

describe('monthlyBillingTrendValues (#4220)', () => {
  const chart = (totals: number[]) => ({
    today: '2026-11-20',
    months: totals.map((total, i) => row(`2027-${String(i + 1).padStart(2, '0')}`, total)),
  });

  it('fits the least-squares line over every month, a zero month included', () => {
    expect(monthlyBillingTrendValues(chart([100, 0, 200]))).toEqual([50, 100, 150]);
  });

  it('is flat for flat totals and absent with fewer than two months', () => {
    expect(monthlyBillingTrendValues(chart([80, 80, 80]))).toEqual([80, 80, 80]);
    expect(monthlyBillingTrendValues(chart([80]))).toBeNull();
  });

  it('never changes the bars it is drawn over', () => {
    const c = chart([100, 0, 200]);
    const before = monthlyBillingBars(c, DEFAULT_GYM_FORMAT);
    monthlyBillingTrendLine(c, DEFAULT_GYM_FORMAT, 'Trend');
    expect(monthlyBillingBars(c, DEFAULT_GYM_FORMAT)).toEqual(before);
    expect(c.months.map((m) => m.total)).toEqual([100, 0, 200]);
  });

  it('becomes a named line, one labelled point per bar', () => {
    const line = monthlyBillingTrendLine(chart([100, 0, 200]), DEFAULT_GYM_FORMAT, 'Trend');
    expect(line?.name).toBe('Trend');
    expect(line?.points).toHaveLength(3);
    expect(line?.points[1]).toEqual({ value: 100, valueLabel: '100,00 €', label: '02/2027' });
  });
});
