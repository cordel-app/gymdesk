// #3445 stage 2 — which projected obligations the rolling window of future Scheduled Billing Events
// keeps. Pure: `planScheduledEvents()` (positiveOnly) asks it over the engine's per-schedule buckets.
//
// The window is the Product Set's, not each schedule's: the next `cycles` distinct billing DATES
// that owe something, chronologically across every schedule. Every positive obligation on a kept
// date is kept (whichever schedule owns it), so `materialiseScheduledEvents()` can consolidate them
// into one Billing Event; a date that comes later waits until the window advances. Three kinds of
// bucket never hold a slot, as before:
//   - a zero-value obligation (a free, prepaid or fully discounted cycle) is dropped;
//   - a one-off (no schedule) is always kept;
//   - a prorated first stretch (a line joining between two schedule dates, #2125 stage 9) is a stub,
//     not a cycle, and is always kept.

export interface WindowBucket {
  scheduleKey: string | null;
  date: string;
  amount: number;
  /** Every line of the bucket is a prorated stretch. */
  stub: boolean;
}

export interface WindowSelection {
  /** Indexes of the buckets kept, in input order. */
  kept: number[];
  /** The distinct dates holding a slot, ascending. */
  dates: string[];
  /** Fewer than `cycles` dates were found: a wider horizon may find more. */
  short: boolean;
}

export function selectGlobalWindow(buckets: readonly WindowBucket[], cycles: number): WindowSelection {
  const slotDates = [...new Set(buckets
    .filter((b) => b.scheduleKey !== null && !b.stub && b.amount > 0)
    .map((b) => b.date))].sort();
  const dates = slotDates.slice(0, Math.max(0, cycles));
  const inWindow = new Set(dates);
  const kept: number[] = [];
  buckets.forEach((b, i) => {
    if (b.scheduleKey === null || b.stub) { kept.push(i); return; }
    if (b.amount > 0 && inWindow.has(b.date)) kept.push(i);
  });
  return { kept, dates, short: dates.length < cycles };
}

/** #4920 — a Billing Event already holding a planned obligation. */
export interface ObligationHolder {
  id: number;
  /** `billing_events.status`. */
  status: string | null;
  /** A checkout closed (expired or cancelled) without being paid: it billed nothing. */
  unpaidCheckout: boolean;
}

/**
 * #4920 — `unpaidCheckout` over a `billing_events` alias: an initial event whose checkout was closed
 * (expired after 24 hours, or cancelled) with no attempt paid or still unresolved. It billed nothing,
 * so it holds no period, as `ensureInitialEvent()` already decides for a new checkout.
 */
export function unpaidCheckoutSql(alias = 'be'): string {
  return `(${alias}.event_type = 'payment_recorded' AND ${alias}.cancelled_at IS NOT NULL
        AND EXISTS (SELECT 1 FROM payment_requests pr_u WHERE pr_u.billing_event_id = ${alias}.id)
        AND NOT EXISTS (SELECT 1 FROM payment_requests pr_u WHERE pr_u.billing_event_id = ${alias}.id
                         AND pr_u.status IN ('completed', 'pending')))`;
}

/**
 * #4920 — what the events holding an obligation make of it:
 *   - `scheduled`: one of them is still `scheduled`, so it holds a slot of the window;
 *   - `held`: only events in another status. It was settled (paid, waived, cancelled) or is a debt
 *     still to collect (failed, overdue, pending), so it is never written again, and it is no
 *     future scheduled charge either, so it holds no slot;
 *   - `missing`: nothing holds it (an unpaid closed checkout does not), so it is written.
 */
export function obligationState(holders: readonly ObligationHolder[]): 'scheduled' | 'held' | 'missing' {
  const real = holders.filter((h) => !h.unpaidCheckout);
  if (real.length === 0) return 'missing';
  return real.some((h) => h.status === 'scheduled') ? 'scheduled' : 'held';
}

/**
 * #4920 — how many dates to plan next so the window reaches `target` scheduled ones, or `null` when
 * it is done: the target is met, the contract has no more dates, or the scan cap was reached. It
 * widens by exactly what is missing, and each date gives at most one slot, so it never overshoots.
 */
export function nextWindowCycles(input: {
  target: number; slots: number; cycles: number; plannedDates: number; maxCycles: number;
}): number | null {
  const { target, slots, cycles, plannedDates, maxCycles } = input;
  if (slots >= target || plannedDates < cycles || cycles >= maxCycles) return null;
  return Math.min(cycles + target - slots, maxCycles);
}

/**
 * The schedule a consolidated event is filed under (`billing_events.schedule_id`): the plan's own
 * schedule when it has a line on the date, else the oldest schedule (lowest id). Deterministic, so
 * a concurrent writer of the same date collides on `UNIQUE (schedule_id, period_start)`.
 */
export function primaryScheduleIndex(groups: ReadonlyArray<{ scheduleKey: string | null; scheduleId: number | null }>,
  planKey: string): number {
  const plan = groups.findIndex((g) => g.scheduleKey === planKey && g.scheduleId != null);
  if (plan >= 0) return plan;
  let best = -1;
  groups.forEach((g, i) => {
    if (g.scheduleId == null) return;
    if (best < 0 || g.scheduleId < groups[best].scheduleId!) best = i;
  });
  return best >= 0 ? best : 0;
}
