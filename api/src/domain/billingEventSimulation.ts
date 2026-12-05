// The shape every **Billing Event Simulation** reports, and the one re-grouping
// that produces it: one group per billing *date*, listing every line that falls
// on it.
//
// #915 built this for the Membership Plan card as a thin adapter over
// `domain/billingSimulation.ts`. #922 asks for the same projection on the
// Promotion card, with the ticket's own load-bearing clause:
//
//   > Ideally, the two simulations should share the same underlying simulation
//   > engine rather than implementing two independent versions. The only
//   > difference should be the input/context.
//
// So the parts that are not the context live here — the result types, the
// horizon floor and the date grouping — and each caller is only the adapter
// that expresses its entity as the hypothetical assignment the engine prices:
//
//   * `planBillingEventSimulation.ts` — the Plan a member enrolls on today:
//     its Membership Fee plus every Product it carries.
//   * `promotionBillingEventSimulation.ts` — the Promotion applied to that
//     member today: the Products it grants, at the price its own
//     `(action, value)` pair gives them.
//
// Nothing here decides a date, an amount or a period status: that is the
// engine's (`computeBillingSimulation()`, `applyLineBenefit()`,
// `advanceBillingDate()`, `classifyPlanDurationPeriod()`). Nothing is persisted
// and nothing is charged.

import { BillingSimulationResult, FeeChargeSplit, PrepaidBreakdownGroup, LineSource, SessionAllowanceBreakdown, SimulationBenefit } from './billingSimulation';
import { ExampleTimelineCycle } from './exampleTimeline';

/**
 * How many complete cycles of every recurring billing frequency a simulation
 * spans. Two, per #915 and #922 alike ("two complete cycles of all recurring
 * billing events"), so a yearly item stretches the projection to two years and
 * drags the 4-weekly ones along with it: the length is derived from the
 * frequencies present rather than being a fixed number of months.
 *
 * Because an event lands on the horizon itself, the fastest stream shows three
 * charges — the Sep 30 / Oct 28 / Nov 25 shape both tickets' examples have.
 */
export const SIMULATED_CYCLES = 2;

/** One line of one billing event. The money fields are the engine's, verbatim. */
export interface BillingEventLine {
  kind: 'membership_fee' | 'product';
  label: string;
  product_id: number | null;
  /** True when this line exists because the Product is Mandatory (#832). */
  mandatory: boolean;
  quantity: number;
  unit_price: number;
  /** Before the configured treatment — what both tickets call "Regular price". */
  regular_price: number;
  /** After it. `0` for a waived line, which is still shown as a €0 event. */
  actual_charge: number;
  /**
   * #946 — how many Pre-paid periods this line covers. Set only on the
   * Membership Fee charge that collects a Plan's Pre-paid Duration up front, so
   * the card can say "3 periods prepaid" beside an amount that is the fee times
   * that count; `null` on every other line.
   */
  prepaid_periods: number | null;
  /** #2883 — the cadence `prepaid_periods` is counted in, beside it; `null` on every other line. */
  prepaid_cadence: { interval: number; unit: string } | null;
  /**
   * #3925 — a Pre-paid period the first charge already collected: shown as *Prepaid (€0.00)*, never
   * as its nominal fee. Present only on a display projection that asked the engine for it.
   */
  prepaid_covered?: boolean;
  /**
   * #3925 — on a Promotion-only preview, how many of a prepaid lump's periods are charged at the
   * Plan's regular Membership Fee, which the Promotion card does not know: the line's amount is the
   * periods the Promotion prices, and these are added by the Plan the Promotion is applied with.
   */
  plan_priced_periods?: number;
  /** #1867 stage 4 — the partial first period of a Product that joined an existing schedule; `null` otherwise. */
  proration?: { prorated_days: number; period_days: number } | null;
  /** #2970 — a Membership Fee's first charge as a prorated stretch plus full prepaid periods; `null` otherwise. */
  fee_split?: FeeChargeSplit | null;
  /** #3960 stage 2 — the full prepaid periods a Promotion's Pay Beforehand lump collects on this line; `null` otherwise. */
  prepaid_breakdown?: PrepaidBreakdownGroup[] | null;
  /**
   * #3684 — the engine's own breakdown of a renewing Session Benefit's quantity
   * (#3645), passed through so the chart's tooltip can say which month a weekly
   * allowance's renewals fall in; `null` where the engine reported none.
   */
  session_allowance?: SessionAllowanceBreakdown | null;
  /** Why `actual_charge` differs from `regular_price`; empty at the regular price. */
  benefits: SimulationBenefit[];
  /** #3235 — the assignment whose forecast the line came from; set only by the member's forecast. */
  user_membership_id?: number;
  /** #3572 — the engine line's own origin (#3254, `plan` | `product`); absent where the builder set none. */
  source?: LineSource;
}

/** Every line that falls on one billing date, and what that date costs. */
export interface BillingEventDate {
  date: string;
  lines: BillingEventLine[];
  total: number;
  /** #3045 — the simulated Billing Event's name (`simulatedEventNames()`), set by `nameSimulatedEvents()`; absent until then. */
  name?: string | null;
  /**
   * #1130 stage 3 — which iteration of the contract's configured cycle this
   * date falls in, counted from 1, or `null` where there is no iteration to
   * name it with (no cycle configured, or one of the regular dates a
   * non-repeating contract settles into after its single pass).
   *
   * It is `planDurationCycleIteration()`'s answer, reported rather than
   * derived — the same rule the Membership Fee Simulation's rows are grouped
   * by, so a card and a row describing the same cycle cannot disagree, and a
   * frontend that counted its own iterations could group cards the nightly run
   * bills differently with nothing at runtime noticing.
   */
  cycle: number | null;
}

export interface BillingEventSimulationResult {
  available: boolean;
  /** Why there is nothing to simulate, for the caller to render in its own words. */
  reason: string | null;
  currency: 'EUR';
  /** The hypothetical enrollment date the dates were counted from. */
  anchor_date: string | null;
  /** The last date the projection runs to. */
  horizon_date: string | null;
  /** The amounts are gross — every adapter denominates the engine in VAT-inclusive euros. */
  tax_included: boolean;
  /** True when the engine's safety cap was reached before the horizon rule was met. */
  truncated: boolean;
  dates: BillingEventDate[];
  total: number;
  /**
   * #1130 stage 3 — the cycle those dates belong to, as the engine reports it:
   * how long one iteration is, whether it starts again and how many iterations
   * the projection shows. `null` for a contract with no Billing & Duration
   * configured, for a Promotion (which has none at all) and on an unavailable
   * projection — and a `null` here is what renders the section exactly as it
   * did before the ticket.
   *
   * It is the **same** value the Membership Fee Simulation beside it reports
   * (`timelineCycleFor()`), which is #1130 §3 in the wire shape: the two
   * sections of one card are told the same story by one answer.
   */
  cycle: ExampleTimelineCycle | null;
  /**
   * #3726 — the last day of a contract that ends after one complete cycle (the
   * engine's `assignmentContractEnd()`): nothing is billed after it, and the
   * chart draws the cycle up to it. `null` for a contract that does not end.
   */
  contract_end: string | null;
}

/** What a caller may bound the grouping by. */
export interface GroupBillingEventsOptions {
  /**
   * The earliest billing date a group may carry, `YYYY-MM-DD`. Omitted by the
   * two hypothetical-assignment adapters, whose projection starts today
   * anyway; passed by an adapter projecting a contract that already exists
   * (#924 stage 4), whose engine input is anchored on a real `starts_at` and
   * therefore produces the dates it has already been charged on as well.
   */
  from?: string | null;
  /**
   * #1130 stage 3 — which iteration of the contract's cycle a billing date
   * falls in. Supplied by the adapters whose entity has a cycle (a Plan's and
   * an assignment's), omitted by the Promotion's, which has none: every group
   * then carries `cycle: null` and the section renders ungrouped.
   */
  iterationOf?: ((date: string) => number | null) | null;
}

export const round2 = (n: number): number => Math.round(n * 100) / 100;

/** Today, UTC, as the `YYYY-MM-DD` string every date in these projections is. */
export function todayUtc(): string {
  return new Date().toISOString().slice(0, 10);
}

export const emptyBillingEventSimulation = (
  reason: string | null,
): BillingEventSimulationResult => ({
  available: false, reason, currency: 'EUR', anchor_date: null, horizon_date: null,
  tax_included: true, truncated: false, dates: [], total: 0, cycle: null, contract_end: null,
});

/**
 * Re-groups the engine's cadence sections into one group per billing date — the
 * central rule of both tickets: the grouping is by **actual billing date**,
 * while the recurrence of each billing event remains independent.
 *
 * Independence is the engine's, not this function's: each item is its own
 * stream advancing at its own frequency, so nothing is converted to a common
 * cadence or merged into a single recurring definition. Two streams whose dates
 * happen to coincide simply land in the same group — which is exactly what
 * "Membership Fee (every 4 weeks) + Insurance Fee (monthly) on Oct 28" asks
 * for.
 *
 * Within a date the lines keep the engine's section order (one-off first, then
 * year, month, 4 weeks, …), so a one-off Registration Fee heads the first
 * group.
 */
export function groupBillingEventsByDate(
  simulation: BillingSimulationResult,
  mandatoryByCharge: Map<number, boolean>,
  opts?: GroupBillingEventsOptions,
): { dates: BillingEventDate[]; total: number } {
  const from = opts?.from ?? null;
  const iterationOf = opts?.iterationOf ?? null;
  const byDate = new Map<string, BillingEventDate>();
  for (const section of simulation.sections) {
    for (const event of section.events) {
      // #924 stage 4 — a billing date already behind us is history, and the
      // Assigned Plan card has a Billing Events ledger of what was actually
      // charged two sections below. Dropping it here rather than never
      // generating it is deliberate: the engine must still walk the contract
      // from its own `starts_at`, because that is what decides which period a
      // future date falls in and therefore what it costs.
      if (from != null && event.date < from) continue;
      let group = byDate.get(event.date);
      if (!group) {
        group = { date: event.date, lines: [], total: 0, cycle: iterationOf?.(event.date) ?? null };
        byDate.set(event.date, group);
      }
      for (const line of event.lines) {
        group.lines.push({
          kind: line.kind,
          label: line.label,
          product_id: line.product_id,
          mandatory: line.product_id != null && mandatoryByCharge.get(line.product_id) === true,
          quantity: line.quantity,
          unit_price: line.unit_price,
          regular_price: line.regular_price,
          actual_charge: line.actual_charge,
          prepaid_periods: line.prepaid_periods,
          prepaid_cadence: line.prepaid_cadence ?? null,
          ...(line.prepaid_covered ? { prepaid_covered: true } : {}),
          proration: line.proration ?? null,
          fee_split: line.fee_split ?? null,
          prepaid_breakdown: line.prepaid_breakdown ?? null,
          session_allowance: line.session_allowance ?? null,
          benefits: line.benefits,
          ...(line.source ? { source: line.source } : {}),
        });
      }
    }
  }

  const dates = [...byDate.values()].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  for (const group of dates) {
    group.total = round2(group.lines.reduce((sum, line) => sum + line.actual_charge, 0));
  }
  return { dates, total: round2(dates.reduce((sum, group) => sum + group.total, 0)) };
}
