// #3576 — the monthly billing chart, as bars; since #4220 on Payment & Billing →
// Dashboard (it was Finance → Dashboard's). Pure: the amounts are the API's
// (`GET /financials/dashboard/monthly-billing`), this module only labels them in
// the gym's formats. No `t()`. The one arithmetic it does is the trend line
// (#4220), a least-squares fit over the server's own monthly totals that changes
// none of them.

import type { ChartBar, ChartBarLine } from '@gymdesk/charts';
import { type GymFormatSettings, formatGymAmount, formatGymNumber } from '@/lib/gymFormat';
import { monthTickLabel } from '@/lib/monthAxis';

export interface MonthlyBillingRow {
  month: string;
  start: string;
  end: string;
  paid: number;
  scheduled: number;
  forecasted: number;
  total: number;
}

export interface MonthlyBillingChart {
  today: string;
  months: MonthlyBillingRow[];
}

/**
 * One bar per month, in the API's order; a month billing nothing draws an empty bar with no label.
 * #4912: every bar is clickable, and a click selects its month for the charts below; the month's Billing
 * Events open from the link beside the selected month (`isMonthDrillable()`).
 */
export function monthlyBillingBars(chart: MonthlyBillingChart, s: GymFormatSettings): ChartBar[] {
  return chart.months.map((m) => {
    const [y, mo] = m.month.split('-').map(Number);
    const category = monthTickLabel(Date.UTC(y, mo - 1, 1), s);
    return {
      category,
      value: m.total,
      valueLabel: m.total > 0 ? formatGymAmount(m.total, s) : '',
      label: category,
      clickable: true,
    };
  });
}

/** A value-axis tick: whole euros with the gym's separators. */
export function euroAxisLabel(value: number, s: GymFormatSettings): string {
  return `${formatGymNumber(value, s, 0)} ${s.currency === 'EUR' ? '€' : s.currency}`;
}

/**
 * #4220 — the trend of the monthly totals: the ordinary least-squares line over
 * the bars, one value per month in the bars' order, so it overlays them on the
 * same axis. Every month counts, a month billing nothing included (its total is
 * a real 0). Fewer than two months have no direction: no line.
 */
export function monthlyBillingTrendValues(chart: MonthlyBillingChart): number[] | null {
  const ys = chart.months.map((m) => m.total);
  const n = ys.length;
  if (n < 2) return null;
  const meanX = (n - 1) / 2;
  const meanY = ys.reduce((a, b) => a + b, 0) / n;
  let num = 0;
  let den = 0;
  ys.forEach((y, x) => { num += (x - meanX) * (y - meanY); den += (x - meanX) ** 2; });
  const slope = num / den;
  return ys.map((_, x) => Math.round((meanY + slope * (x - meanX)) * 100) / 100);
}

/** #4220 — the trend as the bar chart's overlaid line, labelled in the gym's formats. */
export function monthlyBillingTrendLine(chart: MonthlyBillingChart, s: GymFormatSettings, name: string): ChartBarLine | null {
  const values = monthlyBillingTrendValues(chart);
  if (!values) return null;
  const bars = monthlyBillingBars(chart, s);
  return {
    id: 'trend',
    name,
    colorIndex: 1,
    points: values.map((value, i) => ({ value, valueLabel: formatGymAmount(value, s), label: bars[i].category })),
  };
}
