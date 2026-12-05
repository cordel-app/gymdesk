// The wire shape of a **Billing Event Simulation**
// (`api/src/domain/billingEventSimulation.ts`), and the one label that reads a
// line's price — shared by the two cards that render the section (the Membership
// Plan's and, since #922, the Promotion's).
//
// Pure and JSX-free, so a page's own declaration module can import it without
// pulling the component in; the component beside it is the look.
//
// Every amount is the server's, VAT included. Which events exist, which date
// each falls on, which benefit applies and what it costs are billing rules and
// are never re-derived here.

import type { PrepaidBreakdownGroup } from './prepaidBreakdown';
import type {
  ExampleTimelineCycleInfo,
  ExampleTimelineRowCycle,
} from './exampleTimeline';

/** Why a line's charge differs from its regular price. */
export interface BillingEventSimulationBenefit {
  source: 'promotion' | 'membership_plan' | 'personal';
  name: string | null;
  action: 'no_benefit' | 'waive' | 'percentage_discount' | 'fixed_discount' | 'fixed_price' | 'included';
  value: number | null;
  period_status: string | null;
}

export interface BillingEventSimulationLine {
  kind: 'membership_fee' | 'product';
  label: string;
  product_id: number | null;
  /** #832 — the line exists because the Product is Mandatory. */
  mandatory: boolean;
  quantity: number;
  unit_price: number;
  regular_price: number;
  actual_charge: number;
  /**
   * #946 — how many Pre-paid periods this line covers, on the one line that
   * ever covers more than one: the Membership Fee charge that collects a Plan's
   * Pre-paid Duration up front. `null` on every other line, including every
   * ordinary fee cycle, so the note appears exactly where the server put it.
   */
  prepaid_periods: number | null;
  /** #2883 — the cadence `prepaid_periods` is counted in; `null` (or absent) on every other line. */
  prepaid_cadence?: { interval: number; unit: string } | null;
  /** #3960 stage 2 — the prepaid periods a Promotion's Pay Beforehand lump collects on this line; `null` otherwise. */
  prepaid_breakdown?: PrepaidBreakdownGroup[] | null;
  /**
   * #3925 — a Pre-paid period the first charge already collected: read as *Prepaid (€0.00)*,
   * never as its nominal fee. Absent on every other line.
   */
  prepaid_covered?: boolean;
  /**
   * #3925 — on a Promotion-only preview, the prepaid periods charged at the Plan's regular fee,
   * which the Promotion card does not know; the line's amount is only what the Promotion prices.
   */
  plan_priced_periods?: number;
  /** #1867 stage 4 — the partial first period of a Product that joined an existing schedule. */
  proration?: { prorated_days: number; period_days: number } | null;
  /**
   * #3684 — the engine's breakdown of a renewing Session Benefit's quantity
   * (#3645): `quantity` is already `per_renewal × renewals`; absent or `null`
   * when the cycle holds a single renewal.
   */
  session_allowance?: {
    per_renewal: number;
    renewals: number;
    frequency: string;
    cadence: { interval: number; unit: string };
  } | null;
  benefits: BillingEventSimulationBenefit[];
}

export interface BillingEventSimulationDate {
  date: string;
  lines: BillingEventSimulationLine[];
  total: number;
  /** #3045 — the simulated Billing Event's name, decided by the API's `simulatedEventNames()`; shown as is. */
  name?: string | null;
  /**
   * #1130 stage 3 — which iteration of the contract's configured cycle this
   * billing date falls in, or `null` where there is none to name it with. The
   * server's answer (`planDurationCycleIteration()`), never derived here: the
   * cards must group by the iterations the engine bills, not by a count the
   * page keeps for itself.
   */
  cycle?: number | null;
  /** #1867 stage 3 — a Draft's forecast marks today's charge (what Save & Pay asks for); absent elsewhere. */
  kind?: 'initial_payment' | 'scheduled';
}

export interface BillingEventSimulationData {
  available: boolean;
  reason: string | null;
  currency: string;
  anchor_date: string | null;
  horizon_date: string | null;
  tax_included: boolean;
  truncated: boolean;
  dates: BillingEventSimulationDate[];
  total: number;
  /**
   * #1130 stage 3 — the cycle those dates belong to, as the engine reports it;
   * `null` for a contract with no Billing & Duration, for a Promotion and on an
   * unavailable projection. It is the very value the Membership Fee Simulation
   * beside it carries, so `exampleTimelineCycleNote()` words both markers.
   */
  cycle?: ExampleTimelineCycleInfo | null;
  /**
   * #3726 — the last day of a contract that ends after one complete cycle: the
   * projection bills nothing after it. `null`/absent for a contract that does not end.
   */
  contract_end?: string | null;
}

/**
 * #3726 — the x span of a non-renewing contract's one complete cycle on the
 * chart: from the contract's anchor to the day after its last day (where the
 * next cycle would have started), or `null` when the contract does not end.
 * The dates are the server's; nothing here decides where a cycle ends.
 */
export function contractCycleBand(
  simulation: Pick<BillingEventSimulationData, 'anchor_date' | 'contract_end' | 'dates'> | null | undefined,
): { from: number; to: number } | null {
  const end = simulation?.contract_end ? billingDateToX(simulation.contract_end) : null;
  if (end == null) return null;
  const startDate = simulation?.anchor_date ?? simulation?.dates?.[0]?.date ?? null;
  const from = startDate ? billingDateToX(startDate) : null;
  if (from == null) return null;
  const to = end + 24 * 60 * 60 * 1000;
  return to > from ? { from, to } : null;
}

/**
 * The `simulation_price_*` key describing what a line's price is, in the
 * tickets' own vocabulary: a line at its regular price reads "Regular price", a
 * waived one reads "Waived", and a discounted one names the discount. The key
 * is resolved in the calling page's namespace, which is why a Plan can say
 * *Benefit* where a Promotion says *Promotion* for the very same action.
 *
 * All five actions are mapped even though a Membership Plan can only configure
 * three of them (#896 §16) — the shape is the shared engine's, and a Promotion
 * configures all five.
 */
export function simulationPriceLabelKey(
  benefit: BillingEventSimulationBenefit | undefined,
): string {
  switch (benefit?.action) {
    case undefined:
    case 'no_benefit': return 'simulation_price_regular';
    case 'waive':
    case 'included': return 'simulation_price_waived';
    case 'percentage_discount': return 'simulation_price_percentage';
    case 'fixed_discount': return 'simulation_price_fixed_discount';
    case 'fixed_price': return 'simulation_price_fixed_price';
    default: return 'simulation_price_regular';
  }
}


/* ── Collapsible billing-period cards (#955) ──────────────────────────────── */
//
// The section is one collapsible card per billing *date*, so the three pure
// decisions that layout needs live here rather than inside the component: which
// of the Example Timeline's three tones a line reads in, which cards start
// open, and whether the global control currently says *Expand all* or
// *Collapse all*. None of them touches an amount, a date or a treatment — those
// are the server's and are only formatted.

/**
 * The Example Timeline's three tones (`ExampleTimelineTone`), spelled here so
 * this module stays JSX-free; the component maps them onto that table's own
 * exported colours rather than declaring any of its own (#955: "do not
 * introduce new colors specifically for this component").
 */
export type SimulationLineTone = 'free' | 'benefit' | 'regular';

/**
 * What a line's row is drawn in, in the Example Timeline's own semantics: green
 * for an occurrence that charges nothing, amber for one a benefit or a Pre-paid
 * Duration changed, grey for an ordinary charge.
 *
 * It reads the treatment the server already reported — a `waive`d (or the
 * pre-#896 `included`) line is free, a line carrying any other action or the
 * `prepaid_periods` count of #946's lump is the promotional tone — and never
 * compares amounts, because €0.00 is also what an item with no price costs.
 */
export function simulationLineTone(line: BillingEventSimulationLine): SimulationLineTone {
  const actions = line.benefits.map((b) => b.action);
  if (actions.some((a) => a === 'waive' || a === 'included')) return 'free';
  if (actions.some((a) => a !== 'no_benefit')) return 'benefit';
  if (line.prepaid_periods != null) return 'benefit';
  return 'regular';
}

/**
 * The initial state of the cards: the **first** billing period open and every
 * other one closed (#955 — "the first billing period should be expanded by
 * default"), keyed by the group's own date.
 */
export function initialExpandedPeriods(
  dates: readonly BillingEventSimulationDate[],
): Record<string, boolean> {
  return Object.fromEntries(dates.map((group, i) => [group.date, i === 0]));
}

/** Every card open or closed — what the global control applies. */
export function allExpandedPeriods(
  dates: readonly BillingEventSimulationDate[],
  expanded: boolean,
): Record<string, boolean> {
  return Object.fromEntries(dates.map((group) => [group.date, expanded]));
}

/**
 * Whether every card is currently open, which is what the global control
 * reflects ("the global control always reflects whether all cards are currently
 * expanded"). A section with no periods is not "all expanded" — its control is
 * not rendered at all.
 */
export function everyPeriodExpanded(
  dates: readonly BillingEventSimulationDate[],
  expanded: Record<string, boolean>,
): boolean {
  return dates.length > 0 && dates.every((group) => expanded[group.date] === true);
}


/* ── #1130 stage 3: the cycle a billing-period card belongs to ─────────────── */
//
// Stage 2 gave the Membership Fee Simulation a `Cycle` column, one thin line per
// displayed iteration and a marker saying whether the cycle starts again. §2 of
// the ticket asks the Billing Event Simulation for the same story over its
// existing cards — "a lightweight presentation layer around the existing
// billing-event cards", no table, no bordered container, no horizontal divider.
//
// So this is the card-shaped counterpart of `exampleTimelineRowCycle()`, and it
// derives **nothing** about the cycle: which iteration a date belongs to is the
// server's `group.cycle`, and all that is left is where one iteration's run of
// cards ends so its line can stop short of the next one's.

/**
 * The cycle gutter of each billing-period card, in order: the iteration's
 * number on the **first** card of its run (and on the first card rendered,
 * which for an Assigned Plan's forecast may be mid-iteration), and whether the
 * thin line beside it stops here so the next iteration's does not touch it.
 *
 * `null` for a card that belongs to no displayed iteration — the regular billing
 * dates a non-repeating contract settles into after its single pass, which carry
 * neither a number nor a line, exactly as the fee table's trailing rows do.
 *
 * The cell shape is the fee table's own (`ExampleTimelineRowCycle`), because it
 * is one grouping language rendered over two layouts.
 */
export function billingEventCycleCells(
  dates: readonly Pick<BillingEventSimulationDate, 'cycle'>[],
): (ExampleTimelineRowCycle | null)[] {
  return dates.map((group, index) => {
    const iteration = group.cycle ?? null;
    if (iteration == null) return null;
    const previous = dates[index - 1]?.cycle ?? null;
    const next = dates[index + 1]?.cycle ?? null;
    return {
      label: index === 0 || previous !== iteration ? String(iteration) : null,
      endsSegment: next !== iteration,
    };
  });
}

/**
 * #1536 — whether a billing event's final amount is exactly zero. The amount is
 * the server's (after discounts, benefits and tax); this only compares it.
 */
export function isZeroAmount(amount: number | null | undefined): boolean {
  return amount != null && Math.round(amount * 100) === 0;
}

/**
 * #1536 — the billing dates a card lists: with the toggle off, a date whose
 * final total is exactly 0.00 is hidden. Presentation only; nothing is deleted
 * or recomputed.
 */
export function visibleBillingDates<T extends { total: number }>(
  dates: readonly T[],
  showZero: boolean,
): T[] {
  return showZero ? [...dates] : dates.filter((group) => !isZeroAmount(group.total));
}


/* ── Interactive chart (#1808) ─────────────────────────────────────────────── */
//
// The chart under a Promotion's Billing Event Simulation plots the simulation's
// own per-date totals and selects a date for the detail below it. Nothing here
// prices or aggregates anything: `BillingEventSimulationDate.total` is already
// the server's sum of that date's lines (one group per date), so a chart point
// can never disagree with the cards.

export interface BillingEventChartPoint {
  /** Midnight UTC of the billing date, in milliseconds — a date-only value is never zone-shifted. */
  x: number;
  y: number;
  /** The billing date (`YYYY-MM-DD`), the key of the shared selection. */
  date: string;
  label: string;
  valueLabel: string;
  /** One `Item — €x` line per billing line on the date, for the tooltip (#1808). */
  detailLines: string[];
}

/** Midnight UTC of a `YYYY-MM-DD`, or `null` for anything that is not one. */
export function billingDateToX(date: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(date);
  if (!match) return null;
  const ms = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return Number.isFinite(ms) ? ms : null;
}

/**
 * #2486 — what a simulation line is called. The recurring Membership Fee is its
 * own line, so it reads "Membership Fee" (with the plan's name beside it) in the
 * table and the chart alike; a Product keeps its own name. `t` is the page's
 * translator and must resolve `simulation_membership_fee`.
 */
export function simulationLineName(
  line: BillingEventSimulationLine,
  t: (key: string) => string,
): string {
  if (line.kind !== 'membership_fee') return line.label;
  const fee = t('simulation_membership_fee');
  return line.label && line.label !== 'Membership Fee' ? `${fee} · ${line.label}` : fee;
}

/**
 * #3684 — the quantity a chart tooltip states for one line, the same `×N` the
 * event detail shows (only above 1), plus — for a weekly Session Benefit whose
 * quantity sums several renewals (the engine's own `session_allowance`) — the
 * month those weekly renewals refer to: the billing date's month, `1`–`12`.
 * `null` when the detail shows no quantity. Reads the server's figures only.
 */
export function chartLineQuantity(
  line: Pick<BillingEventSimulationLine, 'quantity' | 'session_allowance'>,
  date: string,
): { count: number; weeksMonth: number | null } | null {
  if (!(line.quantity > 1)) return null;
  const a = line.session_allowance;
  const weekly = a != null && a.frequency === 'week' && a.renewals > 1
    && a.per_renewal * a.renewals === line.quantity;
  const month = /^\d{4}-(\d{2})-\d{2}/.exec(date);
  return {
    count: line.quantity,
    weeksMonth: weekly && month ? Number(month[1]) : null,
  };
}

/** Chronological chart points over the dates being listed; the formatters are the page's. */
export function billingEventChartPoints(
  dates: readonly BillingEventSimulationDate[],
  formatDate: (date: string) => string,
  formatAmount: (amount: number) => string,
  lineName: (line: BillingEventSimulationLine) => string = (line) => line.label,
  totalLabel: (formattedTotal: string) => string = (formattedTotal) => formattedTotal,
  /** #1867 stage 4 — an explanation appended to a line's tooltip entry (its proration); `null` for none. */
  lineNote: (line: BillingEventSimulationLine) => string | null = () => null,
  /** #3684 — the quantity appended to a line's name (`×4`, `×5 (weeks November)`); `null` for none. */
  lineQuantity: (line: BillingEventSimulationLine, date: string) => string | null = () => null,
): BillingEventChartPoint[] {
  const points: BillingEventChartPoint[] = [];
  for (const group of dates) {
    const x = billingDateToX(group.date);
    if (x == null) continue;
    points.push({
      x, y: group.total, date: group.date,
      label: formatDate(group.date), valueLabel: totalLabel(formatAmount(group.total)),
      detailLines: group.lines.map((line) => {
        const note = lineNote(line);
        const quantity = lineQuantity(line, group.date);
        return `${lineName(line)}${quantity ? ` ${quantity}` : ''} — ${formatAmount(line.actual_charge)}${note ? ` (${note})` : ''}`;
      }),
    });
  }
  return points.sort((a, b) => a.x - b.x);
}

/**
 * #2090 — a continuous monthly timeline: a calendar month that falls between two
 * points and has none is added as an explicit zero point (same day of month as
 * the previous point, clamped), so a month with nothing due is drawn as 0 rather
 * than skipped. Cadences shorter than a month (4 weeks) never leave a gap, so they
 * are untouched. The added points carry no `date` match in the simulation, so
 * selecting one shows no detail. Nothing is priced here.
 */
export function fillMissingMonths(
  points: readonly BillingEventChartPoint[],
  formatDate: (date: string) => string,
  formatAmount: (amount: number) => string,
  totalLabel: (formattedTotal: string) => string = (formattedTotal) => formattedTotal,
): BillingEventChartPoint[] {
  const out: BillingEventChartPoint[] = [];
  for (let i = 0; i < points.length; i++) {
    const current = points[i];
    out.push(current);
    const next = points[i + 1];
    if (!next) continue;
    const a = new Date(current.x);
    const b = new Date(next.x);
    const gap = (b.getUTCFullYear() - a.getUTCFullYear()) * 12 + (b.getUTCMonth() - a.getUTCMonth());
    for (let k = 1; k < gap; k++) {
      const monthStart = Date.UTC(a.getUTCFullYear(), a.getUTCMonth() + k, 1);
      const daysInMonth = new Date(Date.UTC(a.getUTCFullYear(), a.getUTCMonth() + k + 1, 0)).getUTCDate();
      const x = monthStart + (Math.min(a.getUTCDate(), daysInMonth) - 1) * 86400000;
      const date = new Date(x).toISOString().slice(0, 10);
      out.push({
        x, y: 0, date, label: formatDate(date),
        valueLabel: totalLabel(formatAmount(0)), detailLines: [],
      });
    }
  }
  return out;
}

/** The group a chart click selected, or `null` when the date is not (or no longer) listed. */
export function selectedBillingGroup<T extends { date: string }>(
  dates: readonly T[],
  selectedDate: string | null,
): T | null {
  if (selectedDate == null) return null;
  return dates.find((group) => group.date === selectedDate) ?? null;
}

/** The date a clicked `x` stands for. */
export function billingDateAtX(
  points: readonly BillingEventChartPoint[],
  x: number,
): string | null {
  return points.find((point) => point.x === x)?.date ?? null;
}
