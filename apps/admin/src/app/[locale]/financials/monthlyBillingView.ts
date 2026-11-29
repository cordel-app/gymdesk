// #3576 — Finance → Dashboard's monthly billing chart, as bars. Pure: the
// amounts are the API's (`GET /financials/dashboard/monthly-billing`), this
// module only labels them in the gym's formats. No `t()`, no arithmetic beyond
// reading the server's totals.

import type { ChartBar } from '@gymdesk/charts';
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

/** One bar per month, in the API's order; a month billing nothing draws an empty bar with no label. */
export function monthlyBillingBars(chart: MonthlyBillingChart, s: GymFormatSettings): ChartBar[] {
  return chart.months.map((m) => {
    const [y, mo] = m.month.split('-').map(Number);
    const category = monthTickLabel(Date.UTC(y, mo - 1, 1), s);
    return {
      category,
      value: m.total,
      valueLabel: m.total > 0 ? formatGymAmount(m.total, s) : '',
      label: category,
    };
  });
}

/** A value-axis tick: whole euros with the gym's separators. */
export function euroAxisLabel(value: number, s: GymFormatSettings): string {
  return `${formatGymNumber(value, s, 0)} ${s.currency === 'EUR' ? '€' : s.currency}`;
}
