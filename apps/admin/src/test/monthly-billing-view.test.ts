// #3576 — the Finance Dashboard's monthly billing bars label the API's totals and compute nothing.

import { describe, expect, it } from 'vitest';
import { euroAxisLabel, monthlyBillingBars } from '@/app/[locale]/financials/monthlyBillingView';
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
