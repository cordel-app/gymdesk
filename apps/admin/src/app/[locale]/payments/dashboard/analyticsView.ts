// #4912 — the analysis charts of Payment & Billing → Dashboard, as slices and bars. Pure: the
// amounts and percentages are the API's (`/payments/dashboard/monthly-status`, `/debt-aging`,
// `/revenue`); this module only labels them in the gym's formats. No `t()`: names are handed in.

import type { ChartBar, ChartSlice } from '@gymdesk/charts';
import { type GymFormatSettings, formatGymAmount, formatGymNumber } from '@/lib/gymFormat';

export interface SharePart { key: string; amount: number; percent: number }

export interface MonthStatus {
  month: string;
  start: string;
  end: string;
  total: number;
  statuses: SharePart[];
  /** Amounts the month holds under a status the chart has no slice for. */
  excluded: { status: string; amount: number }[];
}

export interface MonthlyStatus { today: string; months: MonthStatus[] }

export interface DebtAging {
  today: string;
  total: number;
  buckets: { key: string; amount: number; count: number }[];
  not_overdue: number;
}

export interface Revenue {
  period: 'month' | 'year';
  month: string | null;
  year: number;
  start: string;
  end: string;
  total: number;
  by_method: SharePart[];
  by_category: SharePart[];
}

export interface ShareRow {
  slice: ChartSlice;
  amountLabel: string;
  percentLabel: string;
}

/** Fixed colours where the meaning has one (success, warning, info); otherwise the part's position. */
const STATUS_COLOR: Record<string, number> = { paid: 2, failed: 3, scheduled: 1 };

/** One legend row per part, zeros included, each carrying the slice it is drawn with. */
export function shareRows(parts: SharePart[], name: (key: string) => string, s: GymFormatSettings): ShareRow[] {
  return parts.map((p, i) => {
    const amountLabel = formatGymAmount(p.amount, s);
    const percentLabel = `${formatGymNumber(p.percent, s, 1)} %`;
    return {
      amountLabel,
      percentLabel,
      slice: {
        id: p.key, name: name(p.key), value: p.amount, valueLabel: `${amountLabel} (${percentLabel})`,
        colorIndex: STATUS_COLOR[p.key] ?? i, muted: p.key === 'other',
      },
    };
  });
}

/** The ring's slices: a part worth 0 stays in the legend and draws nothing. */
export function drawnSlices(rows: ShareRow[]): ChartSlice[] {
  return rows.map((r) => r.slice).filter((slice) => slice.value > 0);
}

/** One bar per bucket, a bucket with no debt included at 0. */
export function debtAgingBars(aging: DebtAging, name: (key: string) => string, s: GymFormatSettings): ChartBar[] {
  return aging.buckets.map((b) => ({ category: name(b.key), value: b.amount, valueLabel: formatGymAmount(b.amount, s) }));
}
