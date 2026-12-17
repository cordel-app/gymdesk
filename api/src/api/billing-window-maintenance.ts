/**
 * #3445 — keeps the rolling window of future Billing Events of every Active Product Set full.
 *
 * Each Active set should hold its next `MAX_COVERED_CYCLES` distinct positive billing dates,
 * across all its schedules (stage 2: the window is the set's, not each schedule's), as persisted
 * Scheduled Billing Events, the obligations of several schedules on one date consolidated into one. Activation (`activateWithEvents()`) fills the
 * window on payment confirmation; this pass replenishes it as cycles stop being future, and
 * recovers a set whose activation-time generation was cut short. It is the same writer
 * (`materialiseScheduledEvents()`), so nothing here prices, charges or creates a payment attempt,
 * and an event that already exists for its `(schedule, period)` is never touched.
 *
 * #3444: each set's outcome is reported (`product_sets`): at target, replenished, a legitimate
 * shortfall (the contract owes fewer future obligations) or incomplete (fewer persisted than the
 * window planned, which fails the run like an error does) — `windowTargetStatus()` decides it.
 *
 * Each set is handled in its own transaction, under its row lock, so a concurrent activation or a
 * second pass serialises on the set; `UNIQUE (schedule_id, period_start)` is the backstop. A set
 * that fails is counted and does not stop the others.
 */

import { db, type Tx } from '../infra/db';
import {
  MAX_COVERED_CYCLES, emptyWindowEventOutcomes, materialiseScheduledEvents,
  type MaterialiseResult, type WindowEventOutcomes,
} from './product-set-configuration';
import { scheduleOwnerOfSetSql } from '../domain/scheduleOwner';
import { windowTargetStatus, type WindowTargetStatus } from '../domain/billingWindowStatus';
import type { JobRunOptions } from '../domain/jobDiagnostics';
import { buildOutcomeMetrics, type JobMetrics } from '../domain/jobRuns';
import type { JobReport } from '../infra/job-run-log';

/** #3444 — one Product Set's outcome, so the run is auditable per set. */
export interface ProductSetWindowReport {
  product_set_id: number;
  gym_id: string;
  status: WindowTargetStatus | 'failed';
  /** Planned window dates that hold a Billing Event after the pass. */
  future_events: number;
  /** Distinct future positive dates the window planned (the contract's own obligations). */
  planned_events: number;
  events_created: number;
  /** Why the set holds fewer than the target, when it does. */
  reason?: 'fewer_future_obligations' | 'window_not_persisted' | 'error';
}

export interface WindowMaintenanceResult {
  product_sets_examined: number;
  product_sets_updated: number;
  events_created: number;
  /** #3445 stage 2 — obligations (schedule × date) examined across the window. */
  obligations_examined: number;
  /** Obligations folded into another schedule's event on the same date. */
  lines_consolidated: number;
  /** Zero-value obligations not persisted. */
  zero_value_skipped: number;
  /** Obligations already persisted or paid by an initial payment. */
  already_covered: number;
  /** Product Sets whose pass threw (a Product Set count, not a Billing Event one). */
  failures: number;
  /** #3444 — the target each set is held to: distinct future positive dates. */
  target_events: number;
  /** Sets that already held the target before the pass. */
  product_sets_at_target: number;
  /** Sets that hold fewer because their contract owes fewer future obligations (legitimate). */
  product_sets_shortfall: number;
  /** Sets that hold fewer than the window planned: the run is operationally incomplete. */
  product_sets_incomplete: number;
  product_sets: ProductSetWindowReport[];
  /**
   * #4531 — the six standard metrics, whose unit is the **Billing Event**, never the Product Set:
   * `created` the events inserted (or, in a Sandbox, that would be), `skipped` the existing events
   * found already holding a planned obligation (each once, however many consolidated obligations it
   * holds), `failed` an identified event whose insert threw; the pass never updates or deletes one.
   * A Product Set with nothing to materialise adds nothing, and a set that failed outside any event
   * insert adds no `failed`. The Product Set counters above are supplementary diagnostics.
   */
  metrics: JobMetrics;
}

/**
 * How many of the window's planned dates hold a Billing Event of the set: a Scheduled event of one
 * of the owner's schedules, or the set's own payment that already covered the date (the initial
 * payment, #1521). Read back from the ledger after the pass, independently of what the pass reports
 * having written; like the writer's own idempotency check, any event on the date counts (a
 * cancelled or attempted one is the record of that obligation and is never written again).
 */
async function coveredWindowDates(tx: Tx, gymId: string, productSetId: number, dates: string[]): Promise<number> {
  if (dates.length === 0) return 0;
  const { rows } = await tx.query<{ n: number }>(
    `SELECT COUNT(DISTINCT be.billing_date) AS n FROM billing_events be
      WHERE be.gym_id = ?
        AND be.billing_date IN (${dates.map(() => '?').join(',')})
        AND (be.product_set_id = ?
             OR be.schedule_id IN (SELECT id FROM product_set_schedules WHERE ${scheduleOwnerOfSetSql()}))`,
    [gymId, ...dates, productSetId, productSetId]);
  return Number(rows[0]?.n ?? 0);
}

type SetPass = MaterialiseResult & { persisted: number; status: WindowTargetStatus };

/**
 * One Active Product Set's pass, the same for the scheduled run, Debug and Sandbox.
 *
 * - The ordinary pass (and Debug): the row lock, `materialiseScheduledEvents()` and the read-back of
 *   the covered window dates, in the set's own transaction. `null` when the set is no longer active.
 * - Sandbox: the same writer's `simulate` path over the pool — the same planning and decisions, no
 *   lock and no write. A Sandbox cannot see a write fail, so every planned date counts as covered.
 */
async function passProductSet(
  row: { id: number; gym_id: string }, today: string, sandbox: boolean, eventOutcomes: WindowEventOutcomes,
): Promise<SetPass | null> {
  const gymId = String(row.gym_id);
  const productSetId = Number(row.id);
  const out = sandbox
    ? await (async () => {
      const m = await materialiseScheduledEvents(db, { gymId, productSetId, today, simulate: true, eventOutcomes });
      return { ...m, persisted: m.window_dates.length };
    })()
    : await db.transaction(async (tx) => {
      const { rows: locked } = await tx.query<{ status: string }>(
        'SELECT status FROM product_sets WHERE id = ? AND gym_id = ? FOR UPDATE', [productSetId, gymId]);
      // Superseded or cancelled since the list was read: its successor holds the window.
      if (locked[0]?.status !== 'active') return null;
      const m = await materialiseScheduledEvents(tx, { gymId, productSetId, today, eventOutcomes });
      return { ...m, persisted: await coveredWindowDates(tx, gymId, productSetId, m.window_dates) };
    });
  if (!out) return null;
  const status = windowTargetStatus({
    target: MAX_COVERED_CYCLES, persistedDates: out.persisted,
    plannedDates: out.window_dates.length, created: out.created,
  });
  return { ...out, status };
}

/**
 * #4531 — the run's tally: the Product Set counters (#3444, #3445) and the Billing Events behind the
 * standard metrics, by id, so an event is counted once across the run and in exactly one outcome.
 */
class WindowTally {
  readonly result: WindowMaintenanceResult = {
    product_sets_examined: 0, product_sets_updated: 0, events_created: 0,
    obligations_examined: 0, lines_consolidated: 0, zero_value_skipped: 0, already_covered: 0, failures: 0,
    target_events: MAX_COVERED_CYCLES, product_sets_at_target: 0, product_sets_shortfall: 0,
    product_sets_incomplete: 0, product_sets: [], metrics: buildOutcomeMetrics({}),
  };
  private created = 0;
  private failed = 0;
  private readonly createdIds = new Set<number>();
  private readonly coveredIds = new Set<number>();

  /** A set whose pass finished: its events count, its target status is reported. */
  passed(row: { id: number; gym_id: string }, out: SetPass, outcomes: WindowEventOutcomes): void {
    const r = this.result;
    r.events_created += out.created;
    r.obligations_examined += out.obligations_examined;
    r.lines_consolidated += out.lines_consolidated;
    r.zero_value_skipped += out.zero_value_skipped;
    r.already_covered += out.already_covered;
    if (out.created > 0) r.product_sets_updated += 1;
    if (out.status === 'at_target') r.product_sets_at_target += 1;
    if (out.status === 'shortfall') r.product_sets_shortfall += 1;
    if (out.status === 'incomplete') r.product_sets_incomplete += 1;
    r.product_sets.push({
      product_set_id: Number(row.id), gym_id: String(row.gym_id), status: out.status,
      future_events: out.persisted, planned_events: out.window_dates.length, events_created: out.created,
      ...(out.status === 'shortfall' ? { reason: 'fewer_future_obligations' as const } : {}),
      ...(out.status === 'incomplete' ? { reason: 'window_not_persisted' as const } : {}),
    });
    // A Sandbox inserts nothing, so its would-be events have no id: they are counted by number.
    this.created += out.created - outcomes.created.size;
    for (const id of outcomes.created) this.createdIds.add(id);
    for (const id of outcomes.covered) this.coveredIds.add(id);
  }

  /**
   * A set whose pass threw: its transaction rolled back, so nothing it inserted exists and no event
   * counts as created. The event whose insert threw, when there is one, is `failed`; the existing
   * events it had found holding their obligations are unchanged, and `skipped`.
   */
  threw(row: { id: number; gym_id: string }, outcomes: WindowEventOutcomes): void {
    this.result.failures += 1;
    this.result.product_sets.push({
      product_set_id: Number(row.id), gym_id: String(row.gym_id), status: 'failed',
      future_events: 0, planned_events: 0, events_created: 0, reason: 'error',
    });
    this.failed += outcomes.failed;
    for (const id of outcomes.covered) if (!outcomes.created.has(id)) this.coveredIds.add(id);
  }

  finish(): WindowMaintenanceResult {
    let skipped = 0;
    for (const id of this.coveredIds) if (!this.createdIds.has(id)) skipped += 1;
    this.result.metrics = buildOutcomeMetrics({
      created: this.created + this.createdIds.size, skipped, failed: this.failed,
    });
    return this.result;
  }
}

export async function maintainBillingWindow(
  today: string,
  log?: { error: (obj: object, msg: string) => void },
): Promise<WindowMaintenanceResult> {
  const { rows } = await db.query<{ id: number; gym_id: string }>(
    `SELECT id, gym_id FROM product_sets WHERE status = 'active' ORDER BY id`,
  );
  const tally = new WindowTally();
  for (const row of rows) {
    tally.result.product_sets_examined += 1;
    const outcomes = emptyWindowEventOutcomes();
    try {
      const out = await passProductSet(row, today, false, outcomes);
      if (!out) continue;
      tally.passed(row, out, outcomes);
      if (out.status === 'incomplete') {
        log?.error({ productSetId: row.id, persisted: out.persisted, planned: out.window_dates.length },
          'billing window maintenance: set left below its planned window');
      }
    } catch (err) {
      tally.threw(row, outcomes);
      log?.error({ err: (err as Error).message, productSetId: row.id }, 'billing window maintenance: set failed');
    }
  }
  return tally.finish();
}

/**
 * #3808 stage 3 — the Billing Window Maintenance Debug / Sandbox pass. It evaluates every Active
 * Product Set of the gym scope (the scope is applied in the selection, never to the report) and
 * writes one report row per set: Gym, Member (the set's owner), Entity (the Product Set), Amount
 * (euros of the Billing Events created, or that would be), and the set's target status as the
 * internal message.
 *
 * #4531: each set goes through the scheduled run's own pass (`passProductSet()`) and tally, so the
 * counters — the standard Billing Event metrics and the Product Set ones — have the scheduled run's
 * definitions and units. The report rows stay per Product Set, a supplementary view: a set that
 * gains (or would gain) an event is Processed, one at target or a legitimate shortfall Skipped, an
 * error or an incomplete window Failed.
 */
export async function diagnoseBillingWindow(
  today: string, options: JobRunOptions, report: JobReport,
): Promise<WindowMaintenanceResult> {
  const sandbox = options.mode === 'sandbox';
  const { rows } = await db.query<{
    id: number; gym_id: string; gym_name: string | null; member_id: number | null; member_name: string | null;
  }>(
    `SELECT ps.id, ps.gym_id, g.name AS gym_name, ps.owner_member_id AS member_id, m.name AS member_name
       FROM product_sets ps
       JOIN gyms g ON g.id = ps.gym_id
       LEFT JOIN members m ON m.id = ps.owner_member_id
      WHERE ps.status = 'active' ${options.gymId ? 'AND ps.gym_id = ?' : ''}
      ORDER BY g.name, ps.id`,
    options.gymId ? [options.gymId] : [],
  );
  const tally = new WindowTally();
  for (const row of rows) {
    tally.result.product_sets_examined += 1;
    const base = {
      gym_id: row.gym_id, gym_name: row.gym_name, member_id: row.member_id, member_name: row.member_name,
      entity_name: `Product Set #${row.id}`, entity_id: row.id,
      related_entity_name: null, related_entity_id: null, provider_status: null, provider_message: null,
    };
    const outcomes = emptyWindowEventOutcomes();
    try {
      const out = await passProductSet(row, today, sandbox, outcomes);
      if (!out) {
        await report.add({ ...base, process_status: 'skipped', amount: null,
          internal_message: 'Skipped: the Product Set is no longer active' });
        continue;
      }
      tally.passed(row, out, outcomes);
      const { status } = out;
      const dates = out.window_dates.length > 0 ? ` (window: ${out.window_dates.join(', ')})` : '';
      const events = `${out.created} Billing Event${out.created === 1 ? '' : 's'}`;
      const message = status === 'replenished'
        ? `${sandbox ? 'Would create' : 'Created'} ${events}${dates}`
        : status === 'at_target'
          ? `At target: ${MAX_COVERED_CYCLES} future billing dates already persisted${dates}`
          : status === 'shortfall'
            ? `${out.created > 0 ? `${sandbox ? 'Would create' : 'Created'} ${events}; ` : ''}`
              + `the contract owes ${out.window_dates.length} of ${MAX_COVERED_CYCLES} future billing dates${dates}`
            : `Incomplete: ${out.persisted} of ${out.window_dates.length} planned dates hold a Billing Event${dates}`;
      await report.add({
        ...base,
        process_status: status === 'incomplete' ? 'failed' : out.created > 0 ? 'processed' : 'skipped',
        amount: out.created > 0 ? out.created_amount : null,
        internal_message: message,
      });
    } catch (err) {
      tally.threw(row, outcomes);
      await report.add({ ...base, process_status: 'failed', amount: null,
        internal_message: `Error: ${(err as Error).message}` });
    }
  }
  return tally.finish();
}

/**
 * #4531 — what a run stores in its `job_run_log.details`, the same for the scheduled run, Debug and
 * Sandbox: every counter under its own name, the sets that did not reach the target (the full
 * per-set list is the response's; a large gym does not write one row per healthy set) and the
 * standard `metrics`.
 */
export function windowRunDetails(runDate: string, result: WindowMaintenanceResult): Record<string, unknown> {
  const { product_sets: sets, metrics, ...counters } = result;
  const belowTarget = sets.filter((s) => s.status !== 'at_target' && s.status !== 'replenished');
  return { run_date: runDate, ...counters, product_sets_below_target: belowTarget, metrics };
}
