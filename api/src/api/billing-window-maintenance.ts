/**
 * #3445 — keeps the rolling window of future Billing Events of every Active Product Set full.
 *
 * Each Active set holds its next `MAX_COVERED_CYCLES` distinct positive billing dates, across all
 * its schedules, as Billing Events whose status is **`scheduled`** (#4920), the obligations of
 * several schedules on one date consolidated into one. An event in any other status (paid, waived,
 * failed, overdue, pending, cancelled) is left as it is, is never written again and holds no slot:
 * the window goes on to the next date. Activation (`activateWithEvents()`) fills the window on
 * payment confirmation; this pass replenishes it. It is the same writer
 * (`materialiseScheduledEvents()`), so nothing here prices, charges or creates a payment attempt.
 *
 * #3444: each set's outcome is reported (`product_sets`): at target, replenished, a legitimate
 * shortfall (the contract owes fewer future obligations) or incomplete (fewer `scheduled` events
 * than the window planned, which fails the run like an error does) — `windowTargetStatus()` decides it.
 *
 * Each set is handled in its own transaction, under its row lock, so a concurrent activation or a
 * second pass serialises on the set; `UNIQUE (schedule_id, period_start)` is the backstop. A set
 * that fails does not stop the others, and one that failed for a recoverable reason (a lock, a lost
 * connection, a concurrent writer) or was left incomplete is tried again once the rest are done (#4920).
 */

import { db, type Tx } from '../infra/db';
import {
  MAX_COVERED_CYCLES, emptyWindowEventOutcomes, materialiseScheduledEvents,
  type MaterialiseResult, type WindowEventOutcomes,
} from './product-set-configuration';
import { scheduleOwnerOfSetSql } from '../domain/scheduleOwner';
import { isRecoverableWindowError, windowTargetStatus, type WindowTargetStatus } from '../domain/billingWindowStatus';
import type { JobRunOptions } from '../domain/jobDiagnostics';
import { buildOutcomeMetrics, type JobMetrics } from '../domain/jobRuns';
import type { JobReport } from '../infra/job-run-log';

/** #3444 — one Product Set's outcome, so the run is auditable per set. */
export interface ProductSetWindowReport {
  product_set_id: number;
  gym_id: string;
  status: WindowTargetStatus | 'failed';
  /** Planned window dates that hold a `scheduled` Billing Event after the pass. */
  future_events: number;
  /** Distinct future dates the window planned to hold a `scheduled` event (the contract's own obligations). */
  planned_events: number;
  /**
   * #4920 — the set's `scheduled` Billing Events dated today or later, read back from the ledger (in a
   * Sandbox, with the ones it would create); `null` when a failed set could not be read.
   */
  scheduled_events: number | null;
  /** #4920 — planned obligations held by an event in another status, which hold no slot, by status. */
  held_by_status: Record<string, number>;
  events_created: number;
  /** #4920 — passes the set took: more than one when it was reconciled. */
  attempts: number;
  /** Why the set holds fewer than the target, when it does. `recoverable_error` outlived its retries. */
  reason?: 'fewer_future_obligations' | 'window_not_persisted' | 'recoverable_error' | 'error';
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
  /** Obligations an event already holds, whatever its status. */
  already_covered: number;
  /** Product Sets whose last pass threw (a Product Set count, not a Billing Event one). */
  failures: number;
  /** #3444 — the target each set is held to: distinct future positive dates. */
  target_events: number;
  /** Sets that already held the target before the pass. */
  product_sets_at_target: number;
  /** Sets that hold fewer because their contract owes fewer future obligations (legitimate). */
  product_sets_shortfall: number;
  /** Sets that hold fewer than the window planned: the run is operationally incomplete. */
  product_sets_incomplete: number;
  /** #4920 — sets tried again after a recoverable error or an incomplete window. */
  product_sets_retried: number;
  /** #4920 — of those, the ones a later pass completed. */
  product_sets_recovered: number;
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

const OF_SET_SQL = `(be.product_set_id = ?
             OR be.schedule_id IN (SELECT id FROM product_set_schedules WHERE ${scheduleOwnerOfSetSql()}))`;

/**
 * The set's `scheduled` Billing Events from `today` on, read back from the ledger independently of
 * what the pass reports having written (#4920): how many there are, and how many of the window's
 * planned `dates` hold one. Only the persisted status counts, never a date some event merely sits on.
 */
async function scheduledInLedger(
  exec: Tx, gymId: string, productSetId: number, today: string, dates: string[],
): Promise<{ events: number; windowDates: number }> {
  const { rows } = await exec.query<{ d: string; n: number }>(
    `SELECT DATE_FORMAT(be.billing_date, '%Y-%m-%d') AS d, COUNT(*) AS n FROM billing_events be
      WHERE be.gym_id = ? AND be.status = 'scheduled' AND be.billing_date >= ? AND ${OF_SET_SQL}
      GROUP BY be.billing_date`,
    [gymId, today, productSetId, productSetId]);
  const planned = new Set(dates);
  return {
    events: rows.reduce((n, r) => n + Number(r.n), 0),
    windowDates: rows.filter((r) => planned.has(String(r.d))).length,
  };
}

/** #4920 — a pass left its window below what it planned; rolled back, to be tried again. */
class IncompleteWindowError extends Error {
  constructor() { super('The window was left below its planned scheduled Billing Events'); }
}

type SetPass = MaterialiseResult & { persisted: number; scheduled: number; status: WindowTargetStatus };

/**
 * One Active Product Set's pass, the same for the scheduled run, Debug and Sandbox.
 *
 * - The ordinary pass (and Debug): the row lock, `materialiseScheduledEvents()` and the read-back of
 *   the `scheduled` events, in the set's own transaction. `null` when the set is no longer active.
 * - Sandbox: the same writer's `simulate` path over the pool — the same planning and decisions, no
 *   lock and no write. A Sandbox cannot see a write fail, so every planned date counts as held.
 */
async function passProductSet(
  row: { id: number; gym_id: string }, today: string, sandbox: boolean, eventOutcomes: WindowEventOutcomes,
  /** #4920 — another pass will follow: an incomplete one rolls back and throws, so that pass starts clean. */
  mayRetry: boolean,
): Promise<SetPass | null> {
  const gymId = String(row.gym_id);
  const productSetId = Number(row.id);
  const withStatus = (m: MaterialiseResult, persisted: number, scheduled: number): SetPass => ({
    ...m, persisted, scheduled,
    status: windowTargetStatus({
      target: MAX_COVERED_CYCLES, persistedDates: persisted, plannedDates: m.window_dates.length, created: m.created,
    }),
  });
  if (sandbox) {
    const m = await materialiseScheduledEvents(db, { gymId, productSetId, today, simulate: true, eventOutcomes });
    const ledger = await scheduledInLedger(db, gymId, productSetId, today, m.window_dates);
    return withStatus(m, m.window_dates.length, ledger.events + m.created);
  }
  return db.transaction(async (tx) => {
    const { rows: locked } = await tx.query<{ status: string }>(
      'SELECT status FROM product_sets WHERE id = ? AND gym_id = ? FOR UPDATE', [productSetId, gymId]);
    // Superseded or cancelled since the list was read: its successor holds the window.
    if (locked[0]?.status !== 'active') return null;
    const m = await materialiseScheduledEvents(tx, { gymId, productSetId, today, eventOutcomes });
    const ledger = await scheduledInLedger(tx, gymId, productSetId, today, m.window_dates);
    const out = withStatus(m, ledger.windowDates, ledger.events);
    if (out.status === 'incomplete' && mayRetry) throw new IncompleteWindowError();
    return out;
  });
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
    product_sets_incomplete: 0, product_sets_retried: 0, product_sets_recovered: 0, product_sets: [], metrics: buildOutcomeMetrics({}),
  };
  private created = 0;
  private failed = 0;
  private readonly createdIds = new Set<number>();
  private readonly coveredIds = new Set<number>();

  /** A set whose pass finished: its events count, its target status is reported. */
  passed(row: { id: number; gym_id: string }, out: SetPass, outcomes: WindowEventOutcomes, attempts: number): void {
    const r = this.result;
    r.events_created += out.created;
    r.obligations_examined += out.obligations_examined;
    r.lines_consolidated += out.lines_consolidated;
    r.zero_value_skipped += out.zero_value_skipped;
    r.already_covered += out.already_covered;
    if (out.created > 0) r.product_sets_updated += 1;
    if (attempts > 1 && out.status !== 'incomplete') r.product_sets_recovered += 1;
    if (out.status === 'at_target') r.product_sets_at_target += 1;
    if (out.status === 'shortfall') r.product_sets_shortfall += 1;
    if (out.status === 'incomplete') r.product_sets_incomplete += 1;
    r.product_sets.push({
      product_set_id: Number(row.id), gym_id: String(row.gym_id), status: out.status,
      future_events: out.persisted, planned_events: out.window_dates.length, events_created: out.created,
      scheduled_events: out.scheduled, held_by_status: out.held_by_status, attempts,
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
  threw(
    row: { id: number; gym_id: string }, outcomes: WindowEventOutcomes,
    failure: { attempts: number; recoverable: boolean; scheduled: number | null },
  ): void {
    this.result.failures += 1;
    this.result.product_sets.push({
      product_set_id: Number(row.id), gym_id: String(row.gym_id), status: 'failed',
      future_events: 0, planned_events: 0, events_created: 0,
      scheduled_events: failure.scheduled, held_by_status: {}, attempts: failure.attempts,
      reason: failure.recoverable ? 'recoverable_error' : 'error',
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

/** #4920 — passes one set gets in a run, the first included. */
export const MAX_WINDOW_PASSES = 3;
/**
 * #4920 — no reconciliation pass starts once the run has lasted this long: a lock wait can take
 * most of a minute, and the workflow that fires the run gives it five.
 */
const RECONCILE_UNTIL_MS = 150_000;
/** Pause before each reconciliation pass, for whatever held the lock to finish. */
const RECONCILE_PAUSE_MS = 250;

/** How one set ended, after every pass it took. `out: null` is a set that is no longer active. */
type SetOutcome = { ok: true; out: SetPass | null } | { ok: false; err: unknown };

/**
 * #4920 — the run over a list of sets, shared by the scheduled run, Debug and Sandbox. Every set gets
 * one pass; then those a recoverable error stopped, or whose window was left incomplete, get up to
 * `MAX_WINDOW_PASSES - 1` more. Each pass is a transaction of its own and the writer is idempotent, so
 * a retry never writes an obligation twice. Only a set's last pass is tallied and handed to `settled`.
 */
async function runWindowPasses<R extends { id: number; gym_id: string }>(
  rows: readonly R[], today: string, sandbox: boolean, settled: (row: R, outcome: SetOutcome) => Promise<void> | void,
): Promise<WindowMaintenanceResult> {
  const tally = new WindowTally();
  const startedAt = Date.now();
  let pending = [...rows];
  for (let attempt = 1; pending.length > 0; attempt += 1) {
    const again: R[] = [];
    for (const row of pending) {
      const mayRetry = attempt < MAX_WINDOW_PASSES && Date.now() - startedAt < RECONCILE_UNTIL_MS;
      if (attempt === 1) tally.result.product_sets_examined += 1;
      const outcomes = emptyWindowEventOutcomes();
      let outcome: SetOutcome;
      try {
        outcome = { ok: true, out: await passProductSet(row, today, sandbox, outcomes, mayRetry) };
      } catch (err) {
        outcome = { ok: false, err };
      }
      const recoverable = !outcome.ok
        && (outcome.err instanceof IncompleteWindowError || isRecoverableWindowError(outcome.err));
      if (recoverable && mayRetry) {
        if (attempt === 1) tally.result.product_sets_retried += 1;
        again.push(row);
        continue;
      }
      if (!outcome.ok) {
        const scheduled = await scheduledInLedger(db, String(row.gym_id), Number(row.id), today, [])
          .then((l) => l.events, () => null);
        tally.threw(row, outcomes, { attempts: attempt, recoverable, scheduled });
      } else if (outcome.out) {
        tally.passed(row, outcome.out, outcomes, attempt);
      }
      await settled(row, outcome);
    }
    pending = again;
    if (pending.length > 0) await new Promise((resolve) => { setTimeout(resolve, RECONCILE_PAUSE_MS * attempt); });
  }
  return tally.finish();
}

export async function maintainBillingWindow(
  today: string,
  log?: { error: (obj: object, msg: string) => void },
): Promise<WindowMaintenanceResult> {
  const { rows } = await db.query<{ id: number; gym_id: string }>(
    `SELECT id, gym_id FROM product_sets WHERE status = 'active' ORDER BY id`,
  );
  return runWindowPasses(rows, today, false, (row, outcome) => {
    if (!outcome.ok) {
      log?.error({ err: (outcome.err as Error).message, productSetId: row.id }, 'billing window maintenance: set failed');
    } else if (outcome.out?.status === 'incomplete') {
      log?.error({ productSetId: row.id, persisted: outcome.out.persisted, planned: outcome.out.window_dates.length },
        'billing window maintenance: set left below its planned window');
    }
  });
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
  return runWindowPasses(rows, today, sandbox, async (row, outcome) => {
    const base = {
      gym_id: row.gym_id, gym_name: row.gym_name, member_id: row.member_id, member_name: row.member_name,
      entity_name: `Product Set #${row.id}`, entity_id: row.id,
      related_entity_name: null, related_entity_id: null, provider_status: null, provider_message: null,
    };
    if (!outcome.ok) {
      await report.add({ ...base, process_status: 'failed', amount: null,
        internal_message: `Error: ${(outcome.err as Error).message}` });
      return;
    }
    const { out } = outcome;
    if (!out) {
      await report.add({ ...base, process_status: 'skipped', amount: null,
        internal_message: 'Skipped: the Product Set is no longer active' });
      return;
    }
    const { status } = out;
    const dates = out.window_dates.length > 0 ? ` (window: ${out.window_dates.join(', ')})` : '';
    const held = Object.entries(out.held_by_status).map(([s, n]) => `${n} ${s}`).join(', ');
    const events = `${out.created} Billing Event${out.created === 1 ? '' : 's'}`;
    const message = status === 'replenished'
      ? `${sandbox ? 'Would create' : 'Created'} ${events}${dates}`
      : status === 'at_target'
        ? `At target: ${MAX_COVERED_CYCLES} future billing dates already scheduled${dates}`
        : status === 'shortfall'
          ? `${out.created > 0 ? `${sandbox ? 'Would create' : 'Created'} ${events}; ` : ''}`
            + `the contract owes ${out.window_dates.length} of ${MAX_COVERED_CYCLES} future billing dates${dates}`
          : `Incomplete: ${out.persisted} of ${out.window_dates.length} planned dates hold a scheduled Billing Event${dates}`;
    await report.add({
      ...base,
      process_status: status === 'incomplete' ? 'failed' : out.created > 0 ? 'processed' : 'skipped',
      amount: out.created > 0 ? out.created_amount : null,
      internal_message: `${message}. Scheduled events: ${out.scheduled}${held ? `; not counted: ${held}` : ''}`,
    });
  });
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
