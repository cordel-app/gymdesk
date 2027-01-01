/**
 * #4912 — the pure rules of Payment & Billing → Dashboard's analysis charts. The SQL half is
 * `api/src/api/payments-analytics.ts`. Money is added up in cents throughout.
 *
 * Three questions with three different dates:
 *
 *  - **Status by month** places a Billing Event in a month with the monthly billing chart's own
 *    rule (`persistedEventMonth()`), so a slice and that month's bar read the same events.
 *  - **Debt aging** is the balance owed *today*, by how long ago it was due.
 *  - **Collected revenue** is the completed payments of a period, placed on the day the money was
 *    collected, each less everything refunded of it since. A refund therefore lowers the period its
 *    payment belongs to, and no share can be negative.
 */
import { paymentMethodCodeFor } from './paymentAttemptSnapshot';
import { spreadCents } from './centAllocation';
import { type ChartEventInput, type ChartMonth, chartMonths, persistedEventMonth } from './monthlyBillingChart';

const toCents = (n: number | string | null | undefined) => Math.round(Number(n ?? 0) * 100);

/** One part of a whole: its amount and its percentage of the total (one decimal). */
export interface Share<K extends string = string> {
  key: K;
  amount: number;
  percent: number;
}

/** Every key in order, zeros included; a zero total gives 0 % everywhere, never NaN. */
function shares<K extends string>(keys: readonly K[], cents: ReadonlyMap<K, number>): { total: number; parts: Share<K>[] } {
  const total = keys.reduce((s, k) => s + (cents.get(k) ?? 0), 0);
  return {
    total: total / 100,
    parts: keys.map((key) => {
      const c = cents.get(key) ?? 0;
      return { key, amount: c / 100, percent: total > 0 ? Math.round((c / total) * 1000) / 10 : 0 };
    }),
  };
}

const add = <K>(map: Map<K, number>, key: K, cents: number) => map.set(key, (map.get(key) ?? 0) + cents);

// ── 1. Billing Event status by month ─────────────────────────────────────────

export const STATUS_SLICES = ['paid', 'failed', 'scheduled'] as const;
export type StatusSlice = (typeof STATUS_SLICES)[number];

export interface MonthStatusBreakdown extends ChartMonth {
  total: number;
  statuses: Share<StatusSlice>[];
  /** What the month also holds under another status (pending, overdue, waived), in no slice. */
  excluded: { status: string; amount: number }[];
}

/**
 * The chart's months, each with its Billing Event amounts by persisted status. An event counts once,
 * whatever its attempts; one with any other status is reported apart, never folded into a slice.
 */
export function monthlyStatusBreakdown(today: string, events: readonly ChartEventInput[]): MonthStatusBreakdown[] {
  const months = chartMonths(today);
  const byMonth = new Map(months.map((m) => [m.month, new Map<string, number>()]));
  for (const e of events) {
    const where = persistedEventMonth(e, months);
    if (where && e.status) add(byMonth.get(where.month)!, e.status, toCents(e.amount));
  }
  return months.map((m) => {
    const cents = byMonth.get(m.month)!;
    const { total, parts } = shares(STATUS_SLICES, cents as Map<StatusSlice, number>);
    return {
      ...m,
      total,
      statuses: parts,
      excluded: [...cents]
        .filter(([status, c]) => c !== 0 && !(STATUS_SLICES as readonly string[]).includes(status))
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([status, c]) => ({ status, amount: c / 100 })),
    };
  });
}

// ── 2. Debt aging ────────────────────────────────────────────────────────────

/** Whole days overdue, inclusive; the last bucket has no upper bound. */
export const DEBT_AGING_BUCKETS = [
  { key: 'days_1_7', from: 1, to: 7 },
  { key: 'days_8_30', from: 8, to: 30 },
  { key: 'days_31_60', from: 31, to: 60 },
  { key: 'days_over_60', from: 61, to: null },
] as const;
export type DebtAgingKey = (typeof DEBT_AGING_BUCKETS)[number]['key'];

export interface DebtRow {
  /** `YYYY-MM-DD`. */
  due_date: string;
  amount: number | string | null;
  /** Completed payments already received on the event. */
  collected: number | string | null;
}

export interface DebtAging {
  /** The gym's own date the days are counted to. */
  today: string;
  total: number;
  buckets: { key: DebtAgingKey; amount: number; count: number }[];
  /** Failed but due today or later: owed, and not overdue yet. */
  not_overdue: number;
}

export function daysOverdue(dueDate: string, today: string): number {
  return Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${dueDate}T00:00:00Z`)) / 86_400_000);
}

export function debtAging(today: string, rows: readonly DebtRow[]): DebtAging {
  const acc = DEBT_AGING_BUCKETS.map((b) => ({ ...b, cents: 0, count: 0 }));
  let notOverdue = 0;
  for (const r of rows) {
    const balance = toCents(r.amount) - toCents(r.collected);
    if (balance <= 0) continue;
    const days = daysOverdue(r.due_date, today);
    const bucket = acc.find((b) => days >= b.from && (b.to === null || days <= b.to));
    if (!bucket) { notOverdue += balance; continue; }
    bucket.cents += balance;
    bucket.count += 1;
  }
  return {
    today,
    total: acc.reduce((s, b) => s + b.cents, 0) / 100,
    buckets: acc.map(({ key, cents, count }) => ({ key, amount: cents / 100, count })),
    not_overdue: notOverdue / 100,
  };
}

// ── 3 and 4. Collected revenue ───────────────────────────────────────────────

/** The catalogue methods a payment is recorded with today (`paymentMethodCodeFor()`), then the rest. */
export const REVENUE_METHODS = ['monei', 'members_app', 'card', 'cash', 'other'] as const;
export type RevenueMethod = (typeof REVENUE_METHODS)[number];

export const REVENUE_CATEGORIES = ['memberships', 'products', 'professional_services', 'rentals', 'other'] as const;
export type RevenueCategory = (typeof REVENUE_CATEGORIES)[number];

export interface RevenuePayment {
  id: number;
  amount: number | string;
  /** Completed refunds of this payment. */
  refunded: number | string | null;
  method: string;
  source: string;
  /** The method snapshotted on the attempt; absent on one written before the snapshot (#2451). */
  payment_method_code: string | null;
}

/** An amount of one payment in one category. */
export interface RevenueCategoryAmount {
  payment_id: number;
  category: RevenueCategory;
  amount: number | string;
}

export interface RevenueBreakdown {
  total: number;
  by_method: Share<RevenueMethod>[];
  by_category: Share<RevenueCategory>[];
}

/** The method the payment itself was made with, never the member's or the event's current one. */
export function revenueMethod(p: Pick<RevenuePayment, 'method' | 'source' | 'payment_method_code'>): RevenueMethod {
  const code = p.payment_method_code ?? paymentMethodCodeFor(p.method, p.source);
  return (REVENUE_METHODS as readonly (string | null)[]).includes(code) ? (code as RevenueMethod) : 'other';
}

/**
 * What one payment keeps in each category. The payment is spread over its event's lines in
 * proportion to them; a refund of selected lines is taken from those lines, and the rest of what was
 * refunded from what is left, in proportion. A payment whose event has no lines is `other`.
 */
export function allocatePayment(
  netCents: number, paidCents: number,
  lineCents: ReadonlyMap<RevenueCategory, number>, namedRefundCents: ReadonlyMap<RevenueCategory, number>,
): Map<RevenueCategory, number> {
  const keys = REVENUE_CATEGORIES.filter((c) => (lineCents.get(c) ?? 0) > 0);
  if (keys.length === 0) return new Map([['other', netCents]]);
  const paid = spreadCents(keys.map((k) => lineCents.get(k)!), paidCents);
  const left = keys.map((k, i) => Math.max(0, paid[i] - (namedRefundCents.get(k) ?? 0)));
  const weights = left.some((c) => c > 0) ? left : paid;
  const net = spreadCents(weights, netCents);
  return new Map(keys.map((k, i) => [k, net[i]]));
}

export function revenueBreakdown(
  payments: readonly RevenuePayment[],
  lines: readonly RevenueCategoryAmount[],
  namedRefunds: readonly RevenueCategoryAmount[],
): RevenueBreakdown {
  const group = (rows: readonly RevenueCategoryAmount[]) => {
    const out = new Map<number, Map<RevenueCategory, number>>();
    for (const r of rows) {
      const id = Number(r.payment_id);
      if (!out.has(id)) out.set(id, new Map());
      add(out.get(id)!, r.category, toCents(r.amount));
    }
    return out;
  };
  const linesOf = group(lines);
  const refundsOf = group(namedRefunds);
  const none = new Map<RevenueCategory, number>();

  const methods = new Map<RevenueMethod, number>();
  const categories = new Map<RevenueCategory, number>();
  for (const p of payments) {
    const paid = toCents(p.amount);
    const net = Math.max(0, paid - toCents(p.refunded));
    if (net === 0) continue;
    add(methods, revenueMethod(p), net);
    const id = Number(p.id);
    for (const [category, cents] of allocatePayment(net, paid, linesOf.get(id) ?? none, refundsOf.get(id) ?? none)) {
      add(categories, category, cents);
    }
  }
  const byMethod = shares(REVENUE_METHODS, methods);
  return { total: byMethod.total, by_method: byMethod.parts, by_category: shares(REVENUE_CATEGORIES, categories).parts };
}
