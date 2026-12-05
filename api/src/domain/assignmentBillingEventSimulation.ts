// #924 stage 4 — the **Billing Event Forecast** of one Assigned Plan: every
// billing event this contract still has ahead of it, grouped by the date it
// falls on.
//
// §8–§10 of the ticket ask the Assigned Plan card for the Membership Plan
// card's Billing Event Simulation (#915), for a contract that really exists,
// and name the one rule that matters:
//
//   > The simulation must use the same billing and pricing logic as the actual
//   > system. Do not implement a separate simulation engine for Assigned Plans.
//
// So this is the **third adapter** over `domain/billingEventSimulation.ts`,
// beside `planBillingEventSimulation.ts` and `promotionBillingEventSimulation.ts`
// (#922's rule: each entity owns only the adapter that expresses itself as the
// engine's input). The difference is what the other two cannot have: this one
// does not *invent* an assignment, it is handed the real one — the very
// `SimulationAssignment` the member-level Billing Simulation (#629) and the
// nightly run's own inputs are built from, frozen snapshot and all — so there
// is nothing here to disagree with billing about.
//
// What it does of its own is exactly two things, both about *where the
// projection runs*, never about what anything costs:
//
//   1. It anchors the horizon on today (`horizonFrom`), because the engine's
//      streams start at the contract's real `starts_at`: without it, a member
//      who enrolled three years ago would have both the two-cycle floor and the
//      engine's 36-month safety cap measured from 2023 and the forecast would
//      be empty.
//   2. It drops the groups before today, which are the dates this assignment
//      has already been charged on — the Billing Events section of the same
//      card is the ledger of those, and this section answers "what is next".
//      The engine still walks from `starts_at`, because that is what decides
//      which period a future date falls in and therefore what it costs.
//
// Everything else is the engine's: which streams exist, the Promotions applied
// to this assignment inside their own agreed windows, its Additional Periodic
// Services, its frozen Plan Benefit rows and their `(action, value)` pairs, its
// Billing & Duration, its Personal Membership Fee Benefit, and every amount.
//
// **Tax.** Unlike the two hypothetical adapters, which gross a catalogue price
// up before handing it over, this projection is denominated in the amounts the
// assignment is actually billed: the frozen Membership Fee that
// `priceMembershipFeeOn()` prices each cycle from, and each benefit line's
// frozen `unit_price`. That is the same figure the Membership Fee Simulation
// above it quotes (stage 3) and the same one the nightly run charges, which is
// what keeps the two tables on one card from naming two prices for one date;
// no tax arithmetic happens here or in the page (#817).
//
// Nothing is persisted and nothing is charged.

import { SimulationAssignment, assignmentContractEnd, assignmentDurationStart, computeBillingSimulation } from './billingSimulation';
import {
  periodContaining,
  timelineCycleFor,
  timelineCycleHorizon,
} from './exampleTimeline';
import { planDurationCycleIteration } from './planDuration';
import {
  BillingEventSimulationResult,
  SIMULATED_CYCLES,
  emptyBillingEventSimulation,
  groupBillingEventsByDate,
  todayUtc,
} from './billingEventSimulation';

export type AssignmentBillingEventSimulationResult = BillingEventSimulationResult;

export interface AssignmentBillingEventSimulationInput {
  /**
   * The assignment as the engine prices it — built by the Billing Simulation's
   * own loader, so the snapshot rules (#635 §13–§17) are already applied and
   * this module has no reads and no fallbacks of its own.
   */
  assignment: SimulationAssignment;
  /**
   * "Today", `YYYY-MM-DD`: where the forecast starts and what the horizon is
   * measured from. Defaults to the UTC date — tests pin it.
   */
  from?: string;
  /** Passed through to the engine's safety cap — tests only. */
  maxMonths?: number;
  /**
   * #1950 — a ProductSet's simulation runs only as far as its configuration
   * needs: each promotion's span plus the first regular-price cycle after it
   * (the engine's own pass 1) and at least `SIMULATED_CYCLES` cycles of every
   * recurring stream. The Plan's repeating Billing & Duration cycle is then not
   * the horizon (`horizonUntil` is left out), which is what stretched a
   * three-month promotion over two full iterations of a long cycle. Nothing is
   * priced differently. Default false: the Assigned Plan card keeps #1130's
   * cycle-bounded projection.
   */
  dynamicHorizon?: boolean;
  /**
   * #3925 — draw each Pre-paid period the first charge already collected as a €0.00 *Prepaid* line.
   * Display only: the Assigned Plan card asks for it; the member's own forecast and the Draft's do
   * not, so nothing they render changes.
   */
  showPrepaidCovered?: boolean;
  /**
   * #3030 — with `dynamicHorizon`, the shared horizon of a Draft: the end of two
   * complete cycles of the longest recurring plan (`sharedCycleHorizon()`).
   * Absent when no plan repeats, which keeps the dynamic fallback. The engine
   * raises its safety cap to contain it.
   */
  sharedHorizonUntil?: string | null;
}

/** The statuses of an assignment whose first payment has not been committed yet. */
const UNPAID_FIRST_PAYMENT_STATUSES: readonly string[] = ['in_cart', 'pending_payment'];

/**
 * #3960 stage 4 — where an Assigned Plan's projections start. A running plan forecasts from today:
 * what is behind it was charged and is the ledger's. A plan still In Cart or awaiting its first
 * payment has charged nothing, so a start date already behind today is **not** history: its
 * initial cash flow (a prorated stretch, a Pay Beforehand lump, the first fee) is still owed, and
 * the projection starts at the contract's own start so the chart and the tables plot it on its
 * charge date instead of opening on the periods it covers. Pure; the one place this is decided.
 */
export function assignmentForecastStart(
  status: string | null | undefined, startsAt: string, today: string = todayUtc(),
): string {
  const day = today.slice(0, 10);
  const start = startsAt.slice(0, 10);
  return status != null && UNPAID_FIRST_PAYMENT_STATUSES.includes(status) && start < day ? start : day;
}

/**
 * #3030 — one horizon for every plan of a Draft: the latest of each repeating
 * plan's own two-cycle horizon (`timelineCycleHorizon()` from the period
 * containing `from`), so the plan with the longest actual calendar cycle decides
 * and a plan with another billing frequency does not extend it. `null` when no
 * plan has a repeating cycle. Dates are compared as `YYYY-MM-DD` strings.
 */
export function sharedCycleHorizon(assignments: SimulationAssignment[], from?: string): string | null {
  const day = (from ?? todayUtc()).slice(0, 10);
  let latest: string | null = null;
  for (const a of assignments) {
    const d = a.planDuration;
    const { startOn } = periodContaining(a.startsAt.slice(0, 10), day, d.cadence);
    const h = timelineCycleHorizon(startOn, d.cadence, timelineCycleFor(d));
    if (h != null && (latest == null || h > latest)) latest = h;
  }
  return latest;
}

const NOTHING_TO_BILL_REASON =
  'This assigned plan has nothing further to bill, so there is nothing to forecast.';

/**
 * The billing events still ahead of this assignment, grouped by date.
 *
 * An assignment whose configuration bills nothing at all (no fee, no cadence,
 * no benefits), and one whose every remaining date falls before `from` — an
 * `ends_at` already passed, a one-off-only configuration already charged —
 * both report `available: false`, so the card says so in the viewer's language
 * rather than rendering an empty table.
 */
export function computeAssignmentBillingEventSimulation(
  input: AssignmentBillingEventSimulationInput,
): AssignmentBillingEventSimulationResult {
  const from = (input.from ?? todayUtc()).slice(0, 10);

  // #1130 stage 3 — the cycle this contract's own frozen `auto_renew` describes,
  // from the same helper the Membership Fee Simulation above this section asks.
  // A repeating one is also the horizon, counted from the **same** period that
  // table starts at (the one containing today), so the two cover the same dates
  // and the card cannot group a third iteration of cards the rows never list.
  const duration = input.assignment.planDuration;
  const startsAt = input.assignment.startsAt.slice(0, 10);
  const durationStart = assignmentDurationStart(input.assignment);
  const cycle = timelineCycleFor(duration);
  const { startOn } = periodContaining(startsAt, from, duration.cadence);
  const simulation = computeBillingSimulation({
    assignments: [input.assignment],
    minimumCycles: SIMULATED_CYCLES,
    showPrepaidCovered: input.showPrepaidCovered === true,
    horizonFrom: from,
    horizonUntil: input.dynamicHorizon ? (input.sharedHorizonUntil ?? undefined) : (timelineCycleHorizon(startOn, duration.cadence, cycle) ?? undefined),
    maxMonths: input.maxMonths,
  });
  if (!simulation.available) return emptyBillingEventSimulation(NOTHING_TO_BILL_REASON);

  // Mandatory is a Membership *Plan*'s question (#832/#893): it says a catalogue
  // item must be part of every Plan benefit section, and it is read when a Plan's
  // sections are composed. An assignment bills what it was agreed with, frozen,
  // so flagging one of its lines from today's catalogue would claim something
  // about this contract that the contract never captured.
  const grouped = groupBillingEventsByDate(simulation, new Map(), {
    from,
    // The real iteration, counted from the contract's own `starts_at`: a member
    // on their third cycle reads `3` and `4` rather than being relabelled `1`
    // and `2`, exactly as the rows above do.
    // #3774 — counted from where the engine counts the Billing & Duration.
    iterationOf: (date) => planDurationCycleIteration(duration, durationStart, date),
  });
  if (grouped.dates.length === 0) return emptyBillingEventSimulation(NOTHING_TO_BILL_REASON);

  return {
    available: true,
    reason: null,
    currency: 'EUR',
    // The date the forecast runs from, not a hypothetical enrollment date: the
    // contract's own anchor is its `starts_at` and the amounts already count
    // from it.
    anchor_date: from,
    horizon_date: simulation.horizon_date,
    tax_included: true,
    truncated: simulation.truncated,
    cycle,
    contract_end: assignmentContractEnd(input.assignment),
    ...grouped,
  };
}
