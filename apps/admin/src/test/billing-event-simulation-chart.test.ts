import { describe, expect, it } from 'vitest';
import {
  billingDateAtX, billingDateToX, billingEventChartPoints, chartLineQuantity, fillMissingMonths, selectedBillingGroup, visibleBillingDates,
} from '@/lib/billingEventSimulation';

const group = (date: string, total: number) => ({ date, total, lines: [] });
const fmtD = (d: string) => `D${d}`;
const fmtA = (a: number) => `€${a.toFixed(2)}`;

describe('billing event chart (#1808)', () => {
  it('plots one chronological point per date with the server total', () => {
    const points = billingEventChartPoints(
      [group('2026-03-01', 10), group('2026-01-01', 5.5)], fmtD, fmtA,
    );
    expect(points.map((p) => p.date)).toEqual(['2026-01-01', '2026-03-01']);
    expect(points.map((p) => p.y)).toEqual([5.5, 10]);
    expect(points[0].valueLabel).toBe('€5.50');
  });

  it('keeps zero and negative totals and skips unparseable dates', () => {
    const points = billingEventChartPoints(
      [group('2026-01-01', 0), group('2026-02-01', -3), group('nope', 1)], fmtD, fmtA,
    );
    expect(points.map((p) => p.y)).toEqual([0, -3]);
  });

  it('handles empty and single-date simulations', () => {
    expect(billingEventChartPoints([], fmtD, fmtA)).toEqual([]);
    expect(billingEventChartPoints([group('2026-01-01', 1)], fmtD, fmtA)).toHaveLength(1);
  });

  it('maps a clicked x back to its date and selects its group', () => {
    const dates = [group('2026-01-01', 1), group('2026-02-01', 2)];
    const points = billingEventChartPoints(dates, fmtD, fmtA);
    const date = billingDateAtX(points, billingDateToX('2026-02-01')!);
    expect(date).toBe('2026-02-01');
    expect(selectedBillingGroup(dates, date)?.total).toBe(2);
    expect(selectedBillingGroup(dates, '2030-01-01')).toBeNull();
    expect(selectedBillingGroup(dates, null)).toBeNull();
    expect(billingDateAtX(points, 1)).toBeNull();
  });

  it('follows the Show €0 option on the Membership Plans chart (#1810)', () => {
    const dates = [group('2026-01-01', 0), group('2026-02-01', 4)];
    const hidden = billingEventChartPoints(visibleBillingDates(dates, false), fmtD, fmtA);
    const shown = billingEventChartPoints(visibleBillingDates(dates, true), fmtD, fmtA);
    expect(hidden.map((p) => p.y)).toEqual([4]);
    expect(shown.map((p) => p.y)).toEqual([0, 4]);
  });
});

describe('billing event chart point details (#1808)', () => {
  it('lists each billing item with its final price and the total', () => {
    const line = (label: string, actual_charge: number) => ({
      kind: 'product' as const, label, product_id: 1, mandatory: false, quantity: 1,
      unit_price: actual_charge, regular_price: actual_charge, actual_charge, prepaid_periods: null, benefits: [],
    });
    const [p] = billingEventChartPoints(
      [{ date: '2027-10-19', total: 35, lines: [line('Membership Plan', 20), line('Personal Training', 15)] } as never],
      fmtD, fmtA, undefined, (t) => `Total: ${t}`,
    );
    expect(p.detailLines).toEqual(['Membership Plan — €20.00', 'Personal Training — €15.00']);
    expect(p.valueLabel).toBe('Total: €35.00');
  });

  it('says a Product line was prorated (#1867 stage 4)', () => {
    const line = (label: string, actual_charge: number, proration: { prorated_days: number; period_days: number } | null) => ({
      kind: 'product' as const, label, product_id: 1, mandatory: false, quantity: 1,
      unit_price: 31, regular_price: 31, actual_charge, prepaid_periods: null, proration, benefits: [],
    });
    const [p] = billingEventChartPoints(
      [{ date: '2026-10-24', total: 29, lines: [line('Trainer', 28, { prorated_days: 28, period_days: 31 }), line('Locker', 1, null)] } as never],
      fmtD, fmtA, undefined, undefined,
      (l) => (l.proration ? `Prorated: ${l.proration.prorated_days} of ${l.proration.period_days} days` : null),
    );
    expect(p.detailLines).toEqual(['Trainer — €28.00 (Prorated: 28 of 31 days)', 'Locker — €1.00']);
  });
});

describe('continuous monthly timeline (#2090)', () => {
  const pts = (dates: string[]) => billingEventChartPoints(dates.map((d) => group(d, 10)), fmtD, fmtA);

  it('adds an explicit zero point for every skipped month, in order', () => {
    const filled = fillMissingMonths(pts(['2026-01-15', '2026-04-15']), fmtD, fmtA);
    expect(filled.map((p) => p.date)).toEqual(['2026-01-15', '2026-02-15', '2026-03-15', '2026-04-15']);
    expect(filled.map((p) => p.y)).toEqual([10, 0, 0, 10]);
  });

  it('clamps the day to short months', () => {
    const filled = fillMissingMonths(pts(['2026-01-31', '2026-03-31']), fmtD, fmtA);
    expect(filled[1].date).toBe('2026-02-28');
  });

  it('leaves monthly and 4-weekly sequences untouched', () => {
    const monthly = pts(['2026-01-01', '2026-02-01', '2026-03-01']);
    expect(fillMissingMonths(monthly, fmtD, fmtA)).toEqual(monthly);
    const fourWeekly = pts(['2026-01-01', '2026-01-29', '2026-02-26', '2026-03-26']);
    expect(fillMissingMonths(fourWeekly, fmtD, fmtA)).toEqual(fourWeekly);
  });
});

describe('simulationLineName (#2486)', () => {
  const t = (key: string) => (key === 'simulation_membership_fee' ? 'Membership Fee' : key);
  const base = {
    product_id: null, mandatory: false, quantity: 1, unit_price: 10, regular_price: 10,
    actual_charge: 10, prepaid_periods: null, benefits: [],
  };
  it('names the recurring fee as the Membership Fee beside the plan, and leaves Products alone', async () => {
    const { simulationLineName } = await import('@/lib/billingEventSimulation');
    expect(simulationLineName({ ...base, kind: 'membership_fee', label: 'Gold' } as never, t)).toBe('Membership Fee · Gold');
    expect(simulationLineName({ ...base, kind: 'membership_fee', label: 'Membership Fee' } as never, t)).toBe('Membership Fee');
    expect(simulationLineName({ ...base, kind: 'product', label: 'Locker' } as never, t)).toBe('Locker');
  });
});

describe('chart tooltip quantity (#3684)', () => {
  const line = (quantity: number, session_allowance: any = null, actual_charge = 0) => ({
    kind: 'product' as const, label: 'Clase individual', product_id: 1, mandatory: false,
    quantity, unit_price: 0, regular_price: 0, actual_charge, prepaid_periods: null,
    session_allowance, benefits: [],
  });
  const weekly = { per_renewal: 1, renewals: 5, frequency: 'week', cadence: { interval: 1, unit: 'month' } };

  it('states the detail quantity above 1, and nothing at 1', () => {
    expect(chartLineQuantity(line(4), '2026-11-01')).toEqual({ count: 4, weeksMonth: null });
    expect(chartLineQuantity(line(1), '2026-11-01')).toBeNull();
  });

  it('names the billing month for a weekly allowance summing several renewals', () => {
    expect(chartLineQuantity(line(5, weekly), '2026-11-01')).toEqual({ count: 5, weeksMonth: 11 });
  });

  it('gives no weekly month to another frequency or a breakdown that no longer matches', () => {
    expect(chartLineQuantity(line(5, { ...weekly, frequency: 'month' }), '2026-11-01')?.weeksMonth).toBeNull();
    expect(chartLineQuantity(line(6, weekly), '2026-11-01')?.weeksMonth).toBeNull();
  });

  it('appends the quantity to the tooltip line and leaves amounts and totals as they were', () => {
    const points = billingEventChartPoints(
      [{ date: '2026-11-01', total: 12, lines: [line(5, weekly, 12)] }], fmtD, fmtA,
      undefined, undefined, undefined,
      (l, date) => {
        const q = chartLineQuantity(l, date);
        return q ? `×${q.count}${q.weeksMonth != null ? ` (weeks M${q.weeksMonth})` : ''}` : null;
      },
    );
    expect(points[0].detailLines).toEqual(['Clase individual ×5 (weeks M11) — €12.00']);
    expect(points[0].valueLabel).toBe('€12.00');
  });
});
