// #4912 — the Payments Dashboard's analysis charts label the API's figures and compute none.
import { describe, expect, it } from 'vitest';
import { debtAgingBars, drawnSlices, shareRows } from '@/app/[locale]/payments/dashboard/analyticsView';
import { DEFAULT_GYM_FORMAT } from '@/lib/gymFormat';

describe('shareRows', () => {
  const rows = shareRows([
    { key: 'paid', amount: 1234.5, percent: 66.7 }, { key: 'failed', amount: 0, percent: 0 }, { key: 'other', amount: 10, percent: 33.3 },
  ], (key) => key.toUpperCase(), DEFAULT_GYM_FORMAT);

  it('keeps a part worth 0 in the legend and out of the ring', () => {
    expect(rows.map((r) => [r.slice.name, r.amountLabel, r.percentLabel])).toEqual([
      ['PAID', '1.234,50 €', '66,7 %'], ['FAILED', '0,00 €', '0 %'], ['OTHER', '10,00 €', '33,3 %'],
    ]);
    expect(drawnSlices(rows).map((s) => s.id)).toEqual(['paid', 'other']);
  });

  it('gives a slice a colour that does not depend on which ones are drawn', () => {
    const alone = shareRows([{ key: 'paid', amount: 1, percent: 100 }], (k) => k, DEFAULT_GYM_FORMAT);
    expect(alone[0].slice.colorIndex).toBe(rows[0].slice.colorIndex);
    expect(rows[2].slice.muted).toBe(true);
  });
});

describe('debtAgingBars', () => {
  it('draws every bucket, one with no debt at 0', () => {
    const bars = debtAgingBars({
      today: '2027-01-15', total: 20, not_overdue: 0,
      buckets: [{ key: 'days_1_7', amount: 0, count: 0 }, { key: 'days_8_30', amount: 20, count: 1 }],
    }, (k) => k, DEFAULT_GYM_FORMAT);
    expect(bars).toEqual([
      { category: 'days_1_7', value: 0, valueLabel: '0,00 €' }, { category: 'days_8_30', value: 20, valueLabel: '20,00 €' },
    ]);
  });
});
