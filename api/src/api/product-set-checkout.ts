import { startCheckoutDeadline } from './checkout-deadline';
import { methodForNewEvent } from './billing-event-method-default';
import { confirmationStage, noteConfirmation } from '../infra/cartConfirmation';
import { planSnapshotInheritedSql } from './plan-snapshot-lines';
import { recordPaymentAttempt } from './payment-attempt';
import { AttemptMethod } from '../domain/paymentAttemptMethod';
import { payerCheckoutUrl } from './checkout-url';
import crypto from 'crypto';
import { db, Tx } from '../infra/db';
import { payerForNewEvent } from './payer-resolution';

type Exec = { query: Tx['query'] };
import { getPaymentProvider } from '../payments';
import { toMinorUnits } from '../payments/money';
import { BlockingEvent, blockingEvents, LockEvent } from '../domain/billingEventEditLock';
import { normaliseProviderStatus } from '../domain/providerPaymentStatus';
import { BillingEventLineRow, lineFromSimulation, lineSource, linesTotal } from '../domain/billingEventLines';
import { addedPlansFirstCycle, firstCycleEvents, firstCycleProjection, planScheduledEvents } from './product-set-configuration';

// #3441: moved beside `planScheduledEvents()`, which activation also asks; kept exported here.
export { firstCycleEvents };
import { PLAN_SCHEDULE_KEY } from '../domain/scheduleAllocation';
import type { SimulationLine } from '../domain/billingSimulation';
import { advanceBillingDate } from '../domain/billingDate';
import { scheduleOwnerOfSetSql } from '../domain/scheduleOwner';
import { chargeableSetPurchases, linkSetPurchasesToEvent, purchaseChargeLine } from './set-purchases';
import { cartChargeLine, cartPurchasesForCharge, joinCartPurchasesToEvent } from './cart-checkout';
import { nameSetCheckoutFromContents, paymentDescriptionForEvent, purchaseName, purchaseOfSet, stampEventPurchase } from './purchases';
import { writeEventLines } from './billing-event-lines-writer';
import { initialEventNameFor } from './billing-event-name';
import { loadInitialChargeTaxRates } from './initial-charge-taxes';
import { initialLineTaxRate, withLineTax } from '../domain/initialChargeTaxes';
import { applyInitialPaymentWaivers, applyWaiversToSimulationLines, initialPaymentLineKeys, lineWaivable, splitPrepaidMembershipFees, obligationKey, type LineIdentity } from '../domain/initialPaymentWaiver';
import { applyFutureStart, startsInFuture } from '../domain/futureStart';
import { loadInitialPaymentChoices } from './initial-payment-waivers';
import { recordBillingEventCreatedAudit } from './billing-event-audit';
import { onScheduleSql } from '../domain/billingEventPersistedStatus';
import { checkoutStartsRecurringSequence } from './checkout-tokenisation';

/**
 * #1325 PR 2d — the editing lock's SQL half, and the checkout of a ProductSet.
 *
 * `domain/billingEventEditLock.ts` decides; this reads the owner's events and
 * their latest attempts, and writes the initial obligation and its payment
 * request. Like `plan-checkout.ts` it writes the **initial real Billing Event
 * before the money moves**, so the ledger already shows the charge pending and
 * the payment webhook settles that event rather than appending a second one —
 * and it is that same webhook, through `activateWithEvents()`, that activates
 * the set. A return from the hosted page activates nothing.
 */

/**
 * The unresolved, past-due events of an owner who holds an **active** Product
 * Set, if any. #2125 M5d-2: every Product Set of the owner (their whole
 * history), not one chain — there is no chain identity any more.
 */
export async function loadEditLock(gymId: string, ownerMemberId: number, today: string): Promise<BlockingEvent[]> {
  const { rows } = await db.query<any>(
    `SELECT be.id, be.billing_date, ${onScheduleSql('be')} AS on_schedule, be.event_type, be.cancelled_at,
            (SELECT pr.method FROM payment_requests pr WHERE pr.billing_event_id = be.id
              ORDER BY pr.created_at DESC, pr.id DESC LIMIT 1) AS method,
            (SELECT pr.provider_status FROM payment_requests pr WHERE pr.billing_event_id = be.id
              ORDER BY pr.created_at DESC, pr.id DESC LIMIT 1) AS provider_status,
            (SELECT pr.status FROM payment_requests pr WHERE pr.billing_event_id = be.id
              ORDER BY pr.created_at DESC, pr.id DESC LIMIT 1) AS attempt_status,
            (SELECT COUNT(*) FROM payment_requests pr WHERE pr.billing_event_id = be.id) AS attempts
       FROM billing_events be
       JOIN product_sets ps ON ps.id = be.product_set_id
      WHERE be.gym_id = ? AND ps.owner_member_id = ?
        AND EXISTS (SELECT 1 FROM product_sets a
                     WHERE a.gym_id = ? AND a.owner_member_id = ? AND a.status = 'active')
        AND be.event_type NOT IN ('status_changed')`,
    [gymId, ownerMemberId, gymId, ownerMemberId],
  );
  const events: LockEvent[] = rows.map((r: any) => ({
    id: Number(r.id),
    billingDate: r.billing_date instanceof Date ? r.billing_date.toISOString().slice(0, 10) : String(r.billing_date ?? '').slice(0, 10) || null,
    onSchedule: Number(r.on_schedule) === 1,
    eventType: String(r.event_type),
    cancelled: r.cancelled_at != null,
    latestAttempt: Number(r.attempts) > 0
      ? { method: (r.method ?? 'provider') as AttemptMethod, providerStatus: normaliseProviderStatus(r.provider_status), status: String(r.attempt_status) }
      : null,
  }));
  return blockingEvents(events, today);
}

async function carriesInheritedNativePlans(gymId: string, productSetId: number, exec: Exec): Promise<boolean> {
  const { rows } = await exec.query(
    `SELECT SUM(${planSnapshotInheritedSql('s', 'psj.product_set_id')}) AS inherited,
            SUM(NOT ${planSnapshotInheritedSql('s', 'psj.product_set_id')}) AS added
       FROM product_set_plan_snapshots psj JOIN plan_snapshots s ON s.id = psj.plan_snapshot_id
      WHERE s.gym_id = ? AND psj.product_set_id = ? AND psj.entitlement_only = 0`, [gymId, productSetId]);
  // A version that adds a plan beside running ones holds both kinds; a plain clone is all inherited.
  return Number(rows[0]?.inherited ?? 0) > 0 && Number(rows[0]?.added ?? 0) > 0;
}

const todayUtc = () => new Date().toISOString().slice(0, 10);

export interface InitialCharge {
  amount: number;
  /** The same lines in the simulation's own shape (#1867), for the Draft forecast. */
  simulationLines: SimulationLine[];
  lines: BillingEventLineRow[];
  scheduleKey: string | null;
  /**
   * #2949 stage 5: the standalone cart purchases (no Product Set carries them) this charge includes,
   * with the amount each was charged at; the initial event joins exactly these.
   */
  cartPurchases?: Array<{ id: number; amount: number; product_name: string }>;
  /**
   * #3046: the date the first payment falls due when the version's lines start after its own
   * start date (a Product added to a Draft later). Absent means the start date.
   */
  billingDate?: string;
  /** #3167: every date whose engine events this charge covers (the forecast shows them once, here). */
  coveredDates?: string[];
  /**
   * #3508 — for each recurring Product line of `lines` (by index), the schedule and period its
   * charge pays for, so `ensureInitialEvent()` can persist them on the line (`schedule_id`,
   * `period_start`, `period_end`) and the line's paid-through date (`loadPaidThroughForSchedule()`)
   * sees a first stretch paid by the initial payment. Carried, resolved to an id when written.
   */
  /**
   * #3508 — the last day the initial event's own period (on `scheduleKey`) pays for, when the
   * records establish one other than the schedule's cadence: a plan joining its calendar mid-period
   * pays a prorated stretch, which ends after its prorated days rather than one cadence later.
   */
  periodEnd?: string | null;
  /**
   * #4696 — the future obligations this charge settles (pre-paid or waived), so the forecast shows
   * each on its own date owing only what is left. A deferred line settles nothing.
   */
  futureSettled?: Array<{ date: string; kind: string; product_id: number | null; label: string; amount: number; as: 'prepaid' | 'waived' }>;
  linePeriods?: Array<{ index: number; scheduleKey: string; periodStart: string; periodEnd: string | null }>;
}

/**
 * What the version's first obligation is: every line due by today. #4696: an item whose first charge
 * falls after today is listed too, at €0.00 (`deferred`), unless staff chose to pre-pay it; its
 * obligation stays on its own date (`domain/futureStart.ts`).
 */
export async function initialCharge(
  gymId: string, productSetId: number, startsAt: string, exec: Exec = db,
  /**
   * #1521 — a version that replaces a running one (a recurring Product added to
   * a member who already holds a plan) owes only what is **new** relative to it:
   * the plan's fee and every line the previous version already carried belong to
   * a payment that was made, so they are not asked for again. A line whose
   * quantity grew owes the added units alone.
   */
  opts: {
    previousProductSetId?: number | null;
    /** #2949 stage 5: include the owner's standalone cart purchases (default); a plan preview does not. */
    includeCart?: boolean;
    /**
     * #3284 stage 2: apply the cart's stored Initial Payment waivers (default). Only the waive
     * route asks for the charge as priced, to judge a new waiver against it.
     */
    applyWaivers?: boolean;
  } = {},
): Promise<InitialCharge | null> {
  // #2125 stage 14: a version that adds a plan beside the running ones carries them as inherited
  // native snapshots; what it owes now is the added plan alone, never the plans already paid.
  const addsAPlan = opts.previousProductSetId == null && await carriesInheritedNativePlans(gymId, productSetId, exec);
  const today = todayUtc();
  // #3762: a first version whose start date is in the past projects every period elapsed since
  // then (not one cycle). A replacing version keeps one cycle: what it adds is decided below.
  const projection = opts.previousProductSetId == null
    ? firstCycleProjection(startsAt, today) : firstCycleProjection(today, today);
  const planned = await planScheduledEvents(gymId, productSetId, startsAt, projection.cycles, exec,
    { newPlansOnly: addsAPlan, ...projection.opts });
  let first = firstCycleEvents(planned, startsAt, today);
  // #4861: a charge dated in the past still settles today for a replacing version (what the running
  // plan owed today was paid by its own version), so the forecast must not list today again.
  let coversToday = false;
  // #3167: a recurring Product added to a first version whose plan starts later starts today, on
  // its own; its first stretch (prorated, or a whole year) is due now, beside the plan's first cycle.
  if (opts.previousProductSetId == null && !addsAPlan) {
    first = [...await linesDueBeforeStart(exec, gymId, productSetId, startsAt, today), ...first];
  }

  if (opts.previousProductSetId != null) {
    // #2899: the first cycle of a plan this version *adds* (one the previous version does not carry)
    // is owed now, as it is for a first version; only an inherited plan was already paid.
    // `newPlansOnly` is the one answer to "which plans are new" (`planSnapshotInheritedSql()`).
    // #3441: that first cycle is the added plan's own, counted from its own start date exactly as a
    // first version's is (`firstCycleEvents()`), never only what happens to fall on today: a plan
    // added beside a running one that starts tomorrow, or started last week, owed nothing at all.
    const { events: addedFirst, assignments: addedAssignments } = await addedPlansFirstCycle(gymId, productSetId, today, exec);
    const previous = await planScheduledEvents(gymId, opts.previousProductSetId, startsAt, 1, exec);
    // #4861: a new recurring Product line back-dated by staff owes every period since its start.
    const backdated = await backdatedLinesDue(exec, gymId, productSetId, opts.previousProductSetId, today);
    // #3165: a recurring line is recognised across versions by its purchase (`line_ref`, #1865),
    // never by its Product: a second line of a Product the member already holds is a new
    // obligation, owed in full. A plan's own Product lines carry no `line_ref` and match by Product.
    const carried = new Map<string, number>();
    for (const e of previous.filter((p) => p.date === startsAt)) {
      for (const l of e.lines) {
        const key = carriedLineKey(l);
        if (key != null) carried.set(key, (carried.get(key) ?? 0) + Number(l.quantity));
      }
    }
    first = first
      .map((e) => ({
        ...e,
        lines: e.lines.flatMap((l) => {
          // An added plan's lines are its own first cycle's (below); a running plan's fee was paid.
          // (Recurring Product lines ride on the first plan's assignment, so the line's source decides.)
          if (lineSource(l) === 'plan' && addedAssignments.has(l.user_membership_id)) return [];
          if (l.kind === 'membership_fee' || l.product_id == null) return [];
          if (l.line_ref != null && backdated.refs.has(Number(l.line_ref))) return [];
          const had = carried.get(carriedLineKey(l)!) ?? 0;
          const quantity = Number(l.quantity);
          if (quantity <= had) return [];
          if (had === 0) return [l];
          const ratio = (quantity - had) / quantity;
          const charge = Math.round(Number(l.actual_charge) * ratio * 100) / 100;
          return [{
            ...l,
            quantity: quantity - had,
            // #4916: a Product's prorated stretch is its whole charge, so it is the added units' too.
            ...(l.fee_split?.prorated
              ? { fee_split: { ...l.fee_split, prorated: { ...l.fee_split.prorated, amount: charge } } } : {}),
            // #3645: the added units are no longer the cycle's renewals, so no breakdown applies.
            session_allowance: null,
            actual_charge: charge,
            // #3360: the regular price is the added units' too, so "before discounts" and the
            // discount describe the units charged, not the whole line.
            regular_price: Math.round(Number(l.regular_price) * ratio * 100) / 100,
          }];
        }),
      }))
      .filter((e) => e.lines.length > 0);
    // The added plans' first cycle, its fee and its own included Products, beside what else is new.
    first = mergeEvents(first, addedFirst);
    first = mergeEvents(first, backdated.events);
    coversToday = backdated.events.length > 0;
  }
  // #4696: only what is due by today is charged; what starts later is listed with its own date.
  first = first.filter((e) => !startsInFuture(e.date, today));
  const future = await futureFirstLines(exec, gymId, productSetId, today, opts.previousProductSetId ?? null);
  // #2746: the one-time Products in the cart are paid by the same initial payment, at their frozen amount.
  const chargeable = await chargeableSetPurchases(exec, gymId, productSetId);
  const setPurchaseIds = chargeable.map((p) => p.id);
  const setPurchases = chargeable.map(purchaseChargeLine);
  // #2949 stage 5: and so are the owner's standalone cart purchases, so one Save & Pay pays the whole cart.
  const cart = opts.includeCart === false ? [] : await cartPurchasesForCharge(exec, gymId, productSetId);
  const purchases = [...setPurchases, ...cart.map(cartChargeLine)];
  if (first.length === 0 && purchases.length === 0 && future.length === 0) return null;
  // #2947: every line states the rate it is charged at and its net, after its discounts.
  const engineLines = first.flatMap((e) => e.lines);
  const engineEvents = first.flatMap((e) => e.lines.map(() => e));
  const taxRates = await loadInitialChargeTaxRates(exec, gymId, productSetId,
    [...engineLines, ...future.map((f) => f.line)].map((l) => l.product_id).filter((id): id is number => id != null));
  const priced = [
    ...engineLines.map((l) => withLineTax(lineFromSimulation(l), initialLineTaxRate(l, taxRates))),
    ...purchases.map((p) => withLineTax(p.line, initialLineTaxRate({ ...p.line, frozen_rate: p.line.tax_rate_percent }, taxRates))),
  ];
  // #3284 stage 2: every line's stable identity, then the staff waivers stored on the cart.
  const keys = initialPaymentLineKeys([
    ...engineLines.map(lineIdentity),
    ...[...setPurchaseIds, ...cart.map((p) => p.id)].map((id) => ({ kind: 'product' as const, purchaseId: id })),
    ...future.map((f) => lineIdentity(f.line)),
  ]);
  // #3440 stage 2: a Membership Fee's prorated stretch and its prepayment are two lines, each with
  // its own key, so either can be waived alone; `index` maps each priced line to its first part.
  const split = splitPrepaidMembershipFees(priced.map((l, i) => ({ ...l, line_key: keys[i] })));
  const keyed = split.lines;
  const futureKeyed = future.map((f, i) => ({
    ...withLineTax(lineFromSimulation(f.line), initialLineTaxRate(f.line, taxRates)),
    line_key: keys[priced.length + i], future_date: f.date, covers_key: obligationKey(lineIdentity(f.line)),
  }));
  let dueLines: BillingEventLineRow[];
  let futureLines: BillingEventLineRow[];
  if (opts.applyWaivers === false) {
    dueLines = keyed.map((l) => ({ ...l, waived: false, waivable: lineWaivable(l) }));
    futureLines = futureKeyed;
  } else {
    const waived = await loadInitialPaymentChoices(exec, gymId, productSetId, 'waive');
    const prepaid = await loadInitialPaymentChoices(exec, gymId, productSetId, 'prepay');
    dueLines = applyInitialPaymentWaivers(keyed, waived);
    futureLines = futureKeyed.map((l) => applyFutureStart(l, waived, prepaid));
  }
  const lines = [...dueLines, ...futureLines];
  const settledFuture = future.flatMap((f, i) => {
    const l = futureLines[i];
    return l.covers_as ? [{ ...f, row: l, as: l.covers_as }] : [];
  });
  const chargeDate = earliestDate(first) ?? (startsInFuture(startsAt, today) ? today : startsAt);
  // #4696: before the version starts nothing due is the plan's first period, even a Product line billed on
  // the plan's schedule (it carries its own period, #3508): claiming it would leave the plan uncharged.
  const planEvent = startsInFuture(startsAt, today) ? undefined : first.find((e) => e.scheduleKey === PLAN_SCHEDULE_KEY);
  return {
    amount: linesTotal(lines), lines,
    // #3606: the forecast's Initial Payment shows the same waivers the review charges.
    // #4696: a pre-paid or waived future line is part of it; a deferred one stays on its own date.
    simulationLines: [
      ...applyWaiversToSimulationLines(
        [...first.flatMap((e) => e.lines), ...purchases.map((p) => p.simulation)], dueLines, split.index),
      ...applyWaiversToSimulationLines(
        settledFuture.map((f) => f.line), settledFuture.map((f) => f.row), settledFuture.map((_, i) => i)),
    ],
    futureSettled: settledFuture.map((f) => ({
      date: f.date, kind: f.line.kind, product_id: f.line.product_id, label: f.line.label,
      amount: Number(f.row.future_amount), as: f.as,
    })),
    scheduleKey: planEvent && opts.previousProductSetId == null ? PLAN_SCHEDULE_KEY : null,
    periodEnd: planEvent && opts.previousProductSetId == null ? initialPeriodEnd(planEvent, first, planned) : null,
    cartPurchases: cart.map((p) => ({ id: p.id, amount: p.amount, product_name: p.product_name })),
    // #4696: money is never dated in the future: what is collected before the start date is dated today.
    ...(chargeDate !== startsAt ? { billingDate: chargeDate } : {}),
    coveredDates: [...new Set([...first.map((e) => e.date), ...(coversToday ? [today] : [])])].sort(),
    linePeriods: engineLines.flatMap((l, index) => {
      const period = recurringLinePeriod(l, engineEvents[index]);
      return period ? [{ index: split.index[index], ...period }] : [];
    }),
  };
}

/**
 * #3762 — the last day the initial payment pays for on the plan's schedule: a back-dated plan's
 * payment covers every period elapsed since its start, so it runs to the day before the plan
 * schedule's next date after the last of them (`proratedPeriodEnd()` when it covers only the first).
 */
export function initialPeriodEnd(
  planEvent: { date: string; scheduleKey: string | null; periodEnd: string | null; lines: SimulationLine[] },
  covered: Array<{ date: string; scheduleKey: string | null; periodEnd: string | null }>,
  planned: Array<{ date: string; scheduleKey: string | null }>,
): string | null {
  const onPlan = covered.filter((e) => e.scheduleKey === planEvent.scheduleKey && e.date > planEvent.date);
  if (onPlan.length === 0) return proratedPeriodEnd(planEvent);
  const last = onPlan.map((e) => e.date).sort().pop()!;
  const next = planned.filter((e) => e.scheduleKey === planEvent.scheduleKey && e.date > last).map((e) => e.date).sort()[0];
  if (next != null) return advanceBillingDate(next, -1, 'day');
  return covered.find((e) => e.scheduleKey === planEvent.scheduleKey && e.date === last)?.periodEnd ?? null;
}

/**
 * #3508 — the end of a plan's initial period when its Membership Fee is a prorated stretch (the
 * plan joined its calendar mid-period), else the engine's own end (`null` for a calendar month,
 * which the reader closes by the schedule's cadence).
 */
function proratedPeriodEnd(event: { date: string; periodEnd: string | null; lines: SimulationLine[] }): string | null {
  const fee = event.lines.find((l) => l.kind === 'membership_fee' && l.proration?.prorated_days);
  return fee ? advanceBillingDate(event.date, fee.proration!.prorated_days - 1, 'day') : event.periodEnd;
}

/**
 * #3508 — the period a recurring Product line's initial charge pays for: from the event's date to
 * the day before the line's next billing date. A prorated stretch ends after its own prorated days
 * (a Product joining the 1st-of-month calendar on the 27th pays the 27th to the 30th); a whole
 * period keeps the engine's own end, or none, which the reader closes by the schedule's cadence.
 * A plan's own lines, one-time lines and a line with no schedule carry none.
 */
export function recurringLinePeriod(
  line: SimulationLine, event: { scheduleKey: string | null; date: string; periodEnd: string | null },
): { scheduleKey: string; periodStart: string; periodEnd: string | null } | null {
  if (event.scheduleKey == null || line.line_ref == null || lineSource(line) !== 'product') return null;
  const prorated = line.proration?.prorated_days;
  const periodEnd = prorated != null && prorated > 0
    ? advanceBillingDate(event.date, prorated - 1, 'day')
    : event.periodEnd;
  return { scheduleKey: event.scheduleKey, periodStart: event.date, periodEnd };
}

/** Events of two lists, one per `(schedule, date)`, their lines concatenated. */
function mergeEvents<T extends { date: string; scheduleKey: string | null; lines: unknown[] }>(a: T[], b: T[]): T[] {
  const byKey = new Map<string, T>();
  for (const e of [...a, ...b]) {
    const key = `${e.scheduleKey ?? '~'}|${e.date}`;
    const had = byKey.get(key);
    byKey.set(key, had ? { ...had, lines: [...had.lines, ...e.lines] } : e);
  }
  return [...byKey.values()];
}

/** #3165 — what identifies a line across versions for the replacement delta. */
function carriedLineKey(l: SimulationLine): string | null {
  if (l.line_ref != null) return `ref:${l.line_ref}`;
  return l.product_id != null ? `product:${l.product_id}` : null;
}

const earliestDate = (events: Array<{ date: string }>): string | null =>
  events.length > 0 ? events.map((e) => e.date).sort()[0] : null;

/**
 * #3167 — the events of a first version dated before its own start date and due by today: the
 * first stretch of a recurring Product line that starts before the plan does and, when staff
 * back-dated the line (#4861), every period since; a later date of the line's schedule is a
 * scheduled obligation, never part of the initial payment.
 */
async function linesDueBeforeStart(exec: Exec, gymId: string, productSetId: number, startsAt: string, today: string) {
  const { rows } = await exec.query<{ earliest: unknown }>(
    `SELECT MIN(s.starts_at) AS earliest
       FROM product_set_periodical_snapshots lnk
       JOIN product_periodical_snapshots s ON s.id = lnk.product_periodical_snapshot_id
      WHERE s.gym_id = ? AND lnk.product_set_id = ? AND s.ends_at IS NULL`,
    [gymId, productSetId]);
  const raw = rows[0]?.earliest;
  if (raw == null) return [];
  const earliest = (raw instanceof Date ? raw.toISOString() : String(raw)).slice(0, 10);
  if (earliest >= startsAt) return [];
  const { cycles, opts } = firstCycleProjection(earliest, today);
  const planned = await planScheduledEvents(gymId, productSetId, earliest, Math.max(cycles, MAX_EARLY_CYCLES), exec, opts);
  return planned
    .filter((e) => e.date < startsAt && e.date <= today)
    // Before today only the Product lines' own periods are owed here, never a plan's.
    .map((e) => (e.date < today ? { ...e, lines: e.lines.filter((l) => l.line_ref != null) } : e))
    .filter((e) => e.lines.length > 0);
}

/**
 * #4861 — what a replacing version owes for the recurring Product lines it adds with a start date in
 * the past: the prorated first stretch and every period of the line's schedule up to today, today
 * included. A back-dated plan leaves today's period to the scheduled obligations; a line may share
 * its schedule with obligations the replaced version already persisted, where a period of that
 * `(schedule, date)` is never generated again, so it is charged here, as a line starting today is.
 */
async function backdatedLinesDue(
  exec: Exec, gymId: string, productSetId: number, previousProductSetId: number, today: string,
) {
  const refsByStart = await newLineRefsByStart(exec, gymId, productSetId, previousProductSetId, '<', today);
  const events: Awaited<ReturnType<typeof planScheduledEvents>> = [];
  for (const [start, refs] of refsByStart) {
    const { cycles, opts } = firstCycleProjection(start, today);
    for (const e of await planScheduledEvents(gymId, productSetId, start, cycles, exec, opts)) {
      if (e.date > today) continue;
      const lines = e.lines.filter((l) => l.line_ref != null && refs.has(Number(l.line_ref)));
      if (lines.length > 0) events.push({ ...e, lines });
    }
  }
  return { events, refs: new Set([...refsByStart.values()].flatMap((refs) => [...refs])) };
}

/**
 * The recurring Product lines this version adds (absent from the version it replaces, by `line_ref`)
 * that start before (`<`) or after (`>`) today, grouped by start date.
 */
async function newLineRefsByStart(
  exec: Exec, gymId: string, productSetId: number, previousProductSetId: number | null, side: '<' | '>', today: string,
): Promise<Map<string, Set<number>>> {
  const { rows } = await exec.query<{ line_ref: number; starts_at: unknown }>(
    `SELECT s.line_ref, s.starts_at
       FROM product_set_periodical_snapshots lnk
       JOIN product_periodical_snapshots s ON s.id = lnk.product_periodical_snapshot_id
      WHERE s.gym_id = ? AND lnk.product_set_id = ? AND s.starts_at ${side} ? AND s.line_ref IS NOT NULL
        AND (s.ends_at IS NULL OR s.ends_at >= s.starts_at)
        AND NOT EXISTS (SELECT 1 FROM product_set_periodical_snapshots pl
                          JOIN product_periodical_snapshots p ON p.id = pl.product_periodical_snapshot_id
                         WHERE pl.product_set_id = ? AND p.line_ref = s.line_ref)
      ORDER BY s.starts_at, s.source_id`,
    [gymId, productSetId, today, previousProductSetId ?? 0]);
  const refsByStart = new Map<string, Set<number>>();
  for (const r of rows) {
    const start = (r.starts_at instanceof Date ? r.starts_at.toISOString() : String(r.starts_at)).slice(0, 10);
    refsByStart.set(start, (refsByStart.get(start) ?? new Set()).add(Number(r.line_ref)));
  }
  return refsByStart;
}

/** The identity of an engine line (`initialPaymentLineKeys()`, `obligationKey()`). */
export const lineIdentity = (l: SimulationLine): LineIdentity => ({
  kind: l.kind, assignmentId: l.user_membership_id, productId: l.product_id,
  assignedMemberId: l.assigned_member_id ?? null, lineRef: l.line_ref ?? null,
});

/**
 * #4696 — the first charge of every item this version adds that starts after today, each with its own
 * date: a plan's first cycle on its own start date (`addedPlansFirstCycle()`) and a recurring Product
 * line's first charge. What the version it replaces already carries is not new, so it is not listed.
 */
async function futureFirstLines(
  exec: Exec, gymId: string, productSetId: number, today: string, previousProductSetId: number | null,
): Promise<Array<{ date: string; line: SimulationLine }>> {
  const out: Array<{ date: string; line: SimulationLine }> = [];
  const { events } = await addedPlansFirstCycle(gymId, productSetId, today, exec);
  for (const e of events) {
    if (startsInFuture(e.date, today)) out.push(...e.lines.map((line) => ({ date: e.date, line })));
  }
  const refsByStart = await newLineRefsByStart(exec, gymId, productSetId, previousProductSetId, '>', today);
  for (const [start, refs] of refsByStart) {
    for (const e of await planScheduledEvents(gymId, productSetId, start, 1, exec)) {
      for (const line of e.lines) {
        if (line.line_ref != null && refs.delete(Number(line.line_ref))) out.push({ date: e.date, line });
      }
    }
  }
  return out;
}

/** Enough cycles for the stretch before a plan's start to be projected in full. */
const MAX_EARLY_CYCLES = 60;

/** #3508 — the charge's lines, each recurring Product line carrying the schedule and period it pays. */
async function withLinePeriods(tx: Tx, productSetId: number, charge: InitialCharge): Promise<BillingEventLineRow[]> {
  const periods = charge.linePeriods ?? [];
  if (periods.length === 0) return charge.lines;
  const { rows } = await tx.query<{ id: number; schedule_key: string }>(
    `SELECT id, schedule_key FROM product_set_schedules WHERE ${scheduleOwnerOfSetSql()}`, [productSetId]);
  const ids = new Map(rows.map((r) => [String(r.schedule_key), Number(r.id)]));
  const lines = [...charge.lines];
  for (const p of periods) {
    const scheduleId = ids.get(p.scheduleKey);
    if (scheduleId == null || !lines[p.index]) continue;
    lines[p.index] = { ...lines[p.index], schedule_id: scheduleId, period_start: p.periodStart, period_end: p.periodEnd };
  }
  return lines;
}

export async function writeLines(tx: Tx, gymId: string, eventId: number, lines: BillingEventLineRow[]) {
  await writeEventLines(tx, gymId, eventId, lines);
}

/**
 * Writes the initial `payment_recorded` event of a ProductSet with its lines
 * (idempotent: an unpaid one is reused) and returns its id.
 */
export async function ensureInitialEvent(tx: Tx, input: InitialEventInput): Promise<number> {
  const id = await confirmationStage('write_initial_billing_event', () => writeInitialEvent(tx, input),
    { gymId: input.gymId, productSetId: input.productSetId });
  noteConfirmation({ billingEventId: Number(id) });
  return id;
}

interface InitialEventInput {
  gymId: string; productSetId: number; memberId: number; startsAt: string; charge: InitialCharge; chargeTypeId: number | null;
  /** #1182: the plain-text actor snapshot written as `created_by`. */
  actor: string | null;
}

async function writeInitialEvent(tx: Tx, input: InitialEventInput): Promise<number> {
  // #3553: a waived Admin commit writes its event before the version moves; its cart is named first
  // (a no-op once the cart has left `in_cart`, so a retry keeps the name already sent).
  await nameSetCheckoutFromContents(tx, input.gymId, input.productSetId);
  const { rows: existing } = await tx.query<{ id: number }>(
    `SELECT be.id FROM billing_events be
      WHERE be.gym_id = ? AND be.product_set_id = ? AND be.event_type = 'payment_recorded'
        -- #3309: a checkout the member cancelled keeps its event as history; the next Save & Pay writes a new one.
        AND be.cancelled_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM payment_requests pr WHERE pr.billing_event_id = be.id AND pr.status = 'completed')
      ORDER BY be.id DESC LIMIT 1 FOR UPDATE`,
    [input.gymId, input.productSetId]);
  if (existing[0]) {
    // #3251 stage 2: the checkout's initial event is its cart's.
    await stampEventPurchase(tx, input.gymId, Number(existing[0].id), await purchaseOfSet(tx, input.gymId, input.productSetId));
    await linkSetPurchasesToEvent(tx, input.gymId, input.productSetId, Number(existing[0].id));
    await joinCartPurchasesToEvent(tx, {
      gymId: input.gymId, productSetId: input.productSetId, billingEventId: Number(existing[0].id),
      purchases: input.charge.cartPurchases ?? [], actor: input.actor,
    });
    return Number(existing[0].id);
  }

  let scheduleId: number | null = null;
  if (input.charge.scheduleKey) {
    const { rows } = await tx.query<{ id: number }>(
      `SELECT id FROM product_set_schedules WHERE ${scheduleOwnerOfSetSql()} AND schedule_key = ?`,
      [input.productSetId, input.charge.scheduleKey]);
    scheduleId = rows[0] ? Number(rows[0].id) : null;
  }
  // #2940: the event's name, decided once from what this version adds or modifies.
  const name = await initialEventNameFor(tx, input.gymId, input.productSetId, input.startsAt,
    (input.charge.cartPurchases ?? []).map((p) => p.product_name));
  if (scheduleId != null) {
    // #2887 follow-up: a checkout cancelled before it was paid (#2747) keeps its
    // initial event as history, but that event billed nothing, so it holds no
    // period of the member's shared schedule. Without releasing it, a new Save &
    // Pay the same period answered 500 on `billing_events_schedule_period_key`.
    // A paid event (a refund's cancellation included) keeps its slot.
    await tx.query(
      `UPDATE billing_events be SET be.schedule_id = NULL
        WHERE be.gym_id = ? AND be.schedule_id = ? AND be.period_start = ? AND be.cancelled_at IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM payment_requests pr
                           WHERE pr.billing_event_id = be.id AND pr.status = 'completed')`,
      [input.gymId, scheduleId, input.startsAt]);
    // A plan replaced on the day it renews keeps that renewal (`replaceFutureScheduledEvents()`), and
    // with it the period on the shared schedule. The new version's payment then claims no period, as a
    // replacing version paid from the cart never does (`initialCharge()`'s `scheduleKey`).
    const { rows: held } = await tx.query(
      `SELECT id FROM billing_events
        WHERE gym_id = ? AND schedule_id = ? AND period_start = ? AND product_set_id <> ? LIMIT 1 FOR UPDATE`,
      [input.gymId, scheduleId, input.startsAt, input.productSetId]);
    if (held.length > 0) scheduleId = null;
  }
  const billingDate = input.charge.billingDate ?? input.startsAt;
  const payerId = await payerForNewEvent(tx, input.gymId, input.memberId);
  const { insertId } = await tx.query(
    // #4669: the payer is recorded at creation, like every other writer (`payerForNewEvent()`).
    `INSERT INTO billing_events
       (gym_id, member_id, payer_member_id, payment_method, event_type, name, source, amount, charge_type_id, product_set_id, schedule_id,
        period_start, period_end, billing_date, created_by, defers_future_start)
     VALUES (?, ?, ?, ?, 'payment_recorded', ?, 'customer', ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
    [input.gymId, input.memberId, payerId, await methodForNewEvent(tx, input.gymId, payerId),
      name, input.charge.amount.toFixed(2), input.chargeTypeId, input.productSetId,
      // #4696: an event paid before the version starts pays for no period of its own.
      scheduleId, billingDate < input.startsAt ? billingDate : input.startsAt,
      scheduleId != null ? input.charge.periodEnd ?? null : null,
      billingDate, input.actor],
  );
  // #4696: a deferred line is owed on its own date, so this event says nothing about it.
  await writeLines(tx, input.gymId, insertId,
    (await withLinePeriods(tx, input.productSetId, input.charge)).filter((l) => l.deferred !== true));
  // #3865: the checkout's 24 hours start with its event (each attempt restarts them).
  await startCheckoutDeadline(tx, input.gymId, Number(insertId));
  await recordBillingEventCreatedAudit(tx, input.gymId, Number(insertId));
  // #3251 stage 2: the checkout's initial event is its cart's.
  await stampEventPurchase(tx, input.gymId, Number(insertId), await purchaseOfSet(tx, input.gymId, input.productSetId));
  // #2746: each one-time Product of the cart reaches its payment through this event.
  await linkSetPurchasesToEvent(tx, input.gymId, input.productSetId, insertId);
  // #2949 stage 5: and so does every standalone cart purchase the charge included (pending_payment now).
  await joinCartPurchasesToEvent(tx, {
    gymId: input.gymId, productSetId: input.productSetId, billingEventId: insertId,
    purchases: input.charge.cartPurchases ?? [], actor: input.actor,
  });
  return insertId;
}

/**
 * Save & Pay: the version becomes `pending_payment`, its initial event and a
 * payment request linked to it are written, and the hosted checkout URL is
 * returned. The Active version and its future events are untouched; nothing is
 * activated until the trusted webhook confirms the money.
 */
/** The amount of the version's open (uncancelled, unpaid) initial event, or `null` when it has none. */
async function openInitialEvent(gymId: string, productSetId: number): Promise<{ id: number; amount: number } | null> {
  return openInitialEventIn(db, gymId, productSetId);
}

async function openInitialEventIn(exec: Exec, gymId: string, productSetId: number): Promise<{ id: number; amount: number } | null> {
  const { rows } = await exec.query<{ id: number; amount: string | number }>(
    `SELECT be.id, be.amount FROM billing_events be
      WHERE be.gym_id = ? AND be.product_set_id = ? AND be.event_type = 'payment_recorded'
        AND be.cancelled_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM payment_requests pr WHERE pr.billing_event_id = be.id AND pr.status = 'completed')
      ORDER BY be.id DESC LIMIT 1`,
    [gymId, productSetId]);
  return rows[0] ? { id: Number(rows[0].id), amount: Number(rows[0].amount) } : null;
}

export async function createProductSetCheckout(input: {
  gymId: string; productSetId: number; memberId: number; memberEmail: string; startsAt: string; charge: InitialCharge;
  /** #1182: who caused the checkout (staff request actor, or the member). */
  actor: string | null;
  /** #1480: the caller's language, only when the caller is the member paying. */
  requestLocale?: string | null;
}): Promise<{ paymentRequestId: number; billingEventId: number; checkoutUrl: string }> {
  const { rows: ct } = await db.query<{ id: number }>("SELECT id FROM charge_types WHERE code = 'membership_fee' LIMIT 1");
  const chargeTypeId = ct[0]?.id ?? null;
  // #4121: Save & Pay to the Members App writes no initial event; the member's Pay creates it (below,
  // under the version's lock) with its first attempt. An event that already exists — the member's
  // earlier Pay — is charged at its own amount, never one re-priced for the click.
  const open = await openInitialEvent(input.gymId, input.productSetId);
  const charge: InitialCharge = open != null ? { ...input.charge, amount: open.amount } : input.charge;
  // #4121: a Pay repeated before the hosted page was opened reuses that attempt rather than raising a
  // second payment request (and a second provider order) on the same event.
  if (open != null) {
    const reused = await reusablePendingAttempt(db, input.gymId, open.id);
    if (reused) {
      return {
        paymentRequestId: reused.paymentRequestId, billingEventId: reused.billingEventId,
        checkoutUrl: await payerCheckoutUrl({ gymId: input.gymId, memberId: input.memberId, pageToken: reused.pageToken, requestLocale: input.requestLocale }),
      };
    }
  }

  const orderId = crypto.randomUUID();
  const pageToken = crypto.randomUUID();
  const pageTokenExpires = new Date(Date.now() + 10 * 60 * 1000);
  // #3288 / #3727: the payment's description is the name of the Billing Event it settles — the
  // open initial event's when it exists, else the canonical name of the purchase (the set's cart)
  // the event is about to be stamped with (`stampEventPurchase()`); a version no checkout made
  // keeps the generic one.
  const purchaseDescription = (await purchaseName(db, input.gymId, await purchaseOfSet(db, input.gymId, input.productSetId)))
    ?? 'Membership';
  const description = open != null
    ? await paymentDescriptionForEvent(db, input.gymId, open.id, purchaseDescription)
    : purchaseDescription;
  const result = await confirmationStage('create_provider_payment', async () => getPaymentProvider().createPaymentRequest({
    orderId,
    amount: toMinorUnits(charge.amount),
    currency: 'EUR',
    description,
    memberEmail: input.memberEmail,
    okUrl: process.env.PAYMENT_OK_URL ?? '',
    koUrl: process.env.PAYMENT_KO_URL ?? '',
    notificationUrl: process.env.PAYMENT_NOTIFICATION_URL ?? '',
    // #4437: the request is recorded on the owner (no `payer_member_id`), so the card is theirs.
    startRecurringSequence: await checkoutStartsRecurringSequence(db, input.gymId, input.memberId),
  }), { gymId: input.gymId, productSetId: input.productSetId, orderId });

  const out = await confirmationStage('write_payment_request', () => db.transaction(async (tx) => {
    // #4121: the version's row lock serialises two Pays, so the initial event an Admin hand-off to the
    // Members App left unwritten is created exactly once (the second Pay finds and reuses it).
    await tx.query('SELECT id FROM product_sets WHERE id = ? AND gym_id = ? FOR UPDATE', [input.productSetId, input.gymId]);
    const existing = await openInitialEventIn(tx, input.gymId, input.productSetId);
    if (existing != null) {
      const reused = await reusablePendingAttempt(tx, input.gymId, existing.id);
      if (reused) return { paymentRequestId: reused.paymentRequestId, billingEventId: reused.billingEventId, reusedToken: reused.pageToken };
    }
    const billingEventId = await ensureInitialEvent(tx, {
      gymId: input.gymId, productSetId: input.productSetId, memberId: input.memberId,
      startsAt: input.startsAt, charge, chargeTypeId, actor: input.actor,
    });
    const { rows: prev } = await tx.query<{ n: number }>(
      'SELECT COALESCE(MAX(attempt), 0) AS n FROM payment_requests WHERE billing_event_id = ?', [billingEventId]);
    const { insertId } = await tx.query(
      `INSERT INTO payment_requests
         (gym_id, member_id, amount, currency, charge_type_id, billing_event_id, status, provider,
          provider_order, provider_ref, page_token, page_token_expires, consent_given_at, source, attempt, method, created_by)
       VALUES (?, ?, ?, 'EUR', ?, ?, 'pending', 'monei', ?, ?, ?, ?, UTC_TIMESTAMP(), 'customer', ?, 'provider', ?)`,
      [input.gymId, input.memberId, charge.amount.toFixed(2), chargeTypeId, billingEventId,
        orderId, result.providerOrderId, pageToken, pageTokenExpires, Number(prev[0]?.n ?? 0) + 1, input.actor],
    );
    await recordPaymentAttempt(tx, insertId);
    await tx.query('UPDATE product_sets SET payment_request_id = ? WHERE id = ?', [insertId, input.productSetId]);
    return { paymentRequestId: Number(insertId), billingEventId, reusedToken: null as string | null };
  }), { gymId: input.gymId, productSetId: input.productSetId, orderId });
  noteConfirmation({ billingEventId: out.billingEventId, paymentRequestId: out.paymentRequestId });

  const checkoutUrl = await payerCheckoutUrl({
    gymId: input.gymId, memberId: input.memberId, pageToken: out.reusedToken ?? pageToken, requestLocale: input.requestLocale,
  });
  return { paymentRequestId: out.paymentRequestId, billingEventId: out.billingEventId, checkoutUrl };
}

/**
 * #4121 — the pending hosted-page attempt on an initial event whose link has not been opened yet
 * (`page_token` is cleared when the page is opened, #789) and has not expired: a repeated Pay hands
 * the member that same page instead of writing a second payment request.
 */
async function reusablePendingAttempt(exec: Exec, gymId: string, billingEventId: number)
  : Promise<{ paymentRequestId: number; billingEventId: number; pageToken: string } | null> {
  const { rows } = await exec.query<{ id: number; page_token: string }>(
    `SELECT id, page_token FROM payment_requests
      WHERE gym_id = ? AND billing_event_id = ? AND transaction_type = 'payment' AND status = 'pending'
        AND method = 'provider' AND page_token IS NOT NULL AND page_token_expires > UTC_TIMESTAMP()
      ORDER BY id DESC LIMIT 1`,
    [gymId, billingEventId]);
  return rows[0] ? { paymentRequestId: Number(rows[0].id), billingEventId, pageToken: String(rows[0].page_token) } : null;
}

/**
 * What committing `set` asks for **today** — the one answer Save & Pay, the
 * free activation and the "Review your changes" preview all use, so the figure a
 * member is shown is the figure charged (#1537). A version that replaces a
 * running one owes only what is new relative to it, dated today; a first
 * version owes its first cycle from its own start date.
 */
export async function commitCharge(gymId: string, set: any, exec: Exec = db, opts: { applyWaivers?: boolean } = {}) {
  const nextVersion = set.previous_product_set_id != null;
  const startsAt = nextVersion
    ? todayUtc()
    : (set.starts_at instanceof Date ? set.starts_at.toISOString() : String(set.starts_at)).slice(0, 10);
  const charge = await confirmationStage('price_initial_payment', () => initialCharge(gymId, Number(set.id), startsAt, exec, {
    previousProductSetId: nextVersion ? Number(set.previous_product_set_id) : null,
    applyWaivers: opts.applyWaivers,
  }), { gymId, productSetId: Number(set.id) });
  return { startsAt, charge };
}

