// #3576 — Finance → Dashboard's **monthly billing chart**: what each of the next
// 18 calendar months (the current one first) is expected to bill, decided here.
//
// It reads the two sources the Member card's Payments History and Forecast reads
// (`domain/paymentsTimeline.ts`, #3311/#3446) and invents nothing:
//
//  - the persisted Billing Events: a Scheduled or still unresolved (pending,
//    failed) event counts in the month it is due; an event **paid during the
//    current month** whose due date is in the current month or later counts in
//    the current month only (the issue's allocation rule — it is therefore never
//    counted again in its own future month); every other event (paid before this
//    month, waived, cancelled, or still owed from an earlier month) counts
//    nowhere;
//  - the forecast of each Active Product Set: the engine's obligations
//    (`planScheduledEvents()`) run to the end of the 18th month, minus every
//    obligation already persisted — `buildPaymentsTimeline()`'s own match, so the
//    chart and the Member card cannot disagree about which cycles are forecast.
//
// Months are UTC calendar months, the clock `payments-dashboard.ts` already uses
// for its month windows. Nothing is stored and nothing is written.

import { scheduledExecutionDate } from './memberPaymentView';

export const MONTHLY_BILLING_CHART_MONTHS = 18;

export interface ChartMonth {
  /** `YYYY-MM`. */
  month: string;
  /** First day, `YYYY-MM-DD`. */
  start: string;
  /** Last day, `YYYY-MM-DD`. */
  end: string;
}

const iso = (d: Date) => d.toISOString().slice(0, 10);

/** The `count` calendar months starting with the one `today` falls in. */
export function chartMonths(today: string, count = MONTHLY_BILLING_CHART_MONTHS): ChartMonth[] {
  const d = new Date(`${today.slice(0, 10)}T00:00:00Z`);
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth();
  const out: ChartMonth[] = [];
  for (let i = 0; i < count; i++) {
    const start = new Date(Date.UTC(y, m + i, 1));
    const end = new Date(Date.UTC(y, m + i + 1, 0));
    out.push({ month: iso(start).slice(0, 7), start: iso(start), end: iso(end) });
  }
  return out;
}

export interface ChartEventInput {
  event_type: string;
  amount: number;
  billing_date: Date | string | null;
  created_at: Date | string;
  /** #3816 stage 4: the event's persisted status (`billing_events.status`). */
  status: string | null;
  cancelled: boolean;
  latest_tx_status: string | null;
  /** When the latest completed payment attempt completed; `null` when none did. */
  paid_at: Date | string | null;
}

/** Event types that are no amount billed: a card check, a retired status row, a ledger correction. */
const NOT_BILLED = new Set(['card_verification', 'status_changed', 'adjustment']);

export type ChartBucket = 'paid' | 'scheduled';

/** The persisted statuses of an event still owed: due, in flight, rejected or marked Overdue. */
const STILL_OWED = ['scheduled', 'pending', 'failed', 'overdue'] as const;

/**
 * Which month (`YYYY-MM`) a persisted event counts in, and as what — `null`
 * when it counts nowhere on the chart.
 */
export function persistedEventMonth(
  e: ChartEventInput,
  months: ChartMonth[],
): { month: string; bucket: ChartBucket } | null {
  if (months.length === 0 || e.cancelled || NOT_BILLED.has(e.event_type)) return null;
  const first = months[0];
  const last = months[months.length - 1];
  const due = scheduledExecutionDate(e.billing_date, e.created_at);

  if (e.paid_at != null) {
    // Paid: only money collected this month for something due this month or later.
    const paidDay = scheduledExecutionDate(e.paid_at, e.paid_at);
    if (paidDay < first.start || paidDay > first.end) return null;
    if (due < first.start) return null;
    return { month: first.month, bucket: 'paid' };
  }

  // #3816 stage 4: still owed is read from the persisted status, never the latest attempt.
  if (!(STILL_OWED as readonly (string | null)[]).includes(e.status)) return null;
  if (due < first.start || due > last.end) return null;
  return { month: due.slice(0, 7), bucket: 'scheduled' };
}

export interface ChartForecastPoint {
  date: string;
  amount: number;
}

export interface MonthlyBillingRow extends ChartMonth {
  paid: number;
  scheduled: number;
  forecasted: number;
  total: number;
}

export interface MonthlyBillingChart {
  today: string;
  months: MonthlyBillingRow[];
}

const cents = (n: number) => Math.round(n * 100);

export function buildMonthlyBillingChart(input: {
  today: string;
  events: ChartEventInput[];
  /** Forecast points already cleared of persisted obligations (`buildPaymentsTimeline()`). */
  forecast: ChartForecastPoint[];
  count?: number;
}): MonthlyBillingChart {
  const months = chartMonths(input.today, input.count);
  const acc = new Map(months.map((m) => [m.month, { paid: 0, scheduled: 0, forecasted: 0 }]));

  for (const e of input.events) {
    const where = persistedEventMonth(e, months);
    if (!where) continue;
    acc.get(where.month)![where.bucket] += cents(e.amount);
  }
  for (const f of input.forecast) {
    if (!(f.amount > 0)) continue;
    const slot = acc.get(f.date.slice(0, 7));
    if (slot) slot.forecasted += cents(f.amount);
  }

  return {
    today: input.today.slice(0, 10),
    months: months.map((m) => {
      const a = acc.get(m.month)!;
      return {
        ...m,
        paid: a.paid / 100,
        scheduled: a.scheduled / 100,
        forecasted: a.forecasted / 100,
        total: (a.paid + a.scheduled + a.forecasted) / 100,
      };
    }),
  };
}

export interface BilledMonthTotal {
  /** Sum in euros, two decimals. */
  amount: number;
  /** The persisted Billing Events that add up to it. */
  count: number;
}

/**
 * #4670 — Payment & Billing → Dashboard's **Billed this month** card: the
 * persisted Billing Events the chart places in the month `today` falls in
 * (`persistedEventMonth()` over that one month — collected this month for
 * something due this month or later, plus what is still owed and due this month),
 * summed and counted. It is the current-month bar's `paid + scheduled` by
 * construction; the bar's `forecasted` part is not a Billing Event and is left
 * out of the card, which counts Billing Events.
 */
export function billedInMonth(today: string, events: ChartEventInput[]): BilledMonthTotal {
  const months = chartMonths(today, 1);
  let total = 0;
  let count = 0;
  for (const e of events) {
    if (!persistedEventMonth(e, months)) continue;
    total += cents(e.amount);
    count++;
  }
  return { amount: total / 100, count };
}
