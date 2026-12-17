import { Router, Request, Response } from 'express';
import { db, type Tx } from '../infra/db';
import { SYSTEM_ACTOR } from '../domain/auditActor';
import { CANCELS_AT_PERIOD_END_STATUS, cancelAtPeriodEndDueSql } from '../domain/assignmentStatus';
import { isCurrentAssignmentSnapshotSql } from '../domain/planAssignments';
import { JobReport, finishJobRun, startJobRun } from '../infra/job-run-log';
import { buildOutcomeMetrics, type JobMetrics } from '../domain/jobRuns';
import { jobRunOptionsFromHeaders, type JobRunOptions } from '../domain/jobDiagnostics';
import { recordStatusChange } from './billing-events';
import { writeAssignmentLifecycle } from './assignment-lifecycle-writer';
import { planNameSql } from '../domain/planDisplayName';

/**
 * #2659 stage 2: the scheduled sweep that ends a plan cancelled at its period
 * end. An assignment in `active_cancel_at_period_end` whose `ends_at` (the last
 * paid day, #1196) has passed becomes `cancelled`.
 *
 * The promotion-lifecycle sweep's shape (#900) and its reasons: system-wide,
 * mounted outside `tenantContext`, authenticated by `INTERNAL_JOBS_SECRET`
 * because it is a step of `.github/workflows/billing-run.yml`, no run-log claim
 * (a moved row no longer matches, so a second run is a no-op), history in
 * `job_run_log`. Unlike that sweep it writes one `status_change` audit row per
 * moved assignment, in the same transaction, because a membership status
 * transition is an audit row whichever path made it (#1325 PR 3, A4).
 *
 * **Its unit of work is one Membership Plan assignment (#4530)**, read as its current snapshot in
 * `plan_snapshots`: one in `active_cancel_at_period_end` whose `ends_at` is set and earlier than
 * `UTC_DATE()` (`cancelAtPeriodEndDueSql()`). Each such assignment is counted once, in exactly one
 * standard counter: `updated` when it moved to `cancelled`, `skipped` when another writer moved it
 * before the guarded write. `created`, `deleted` and `failed` are always 0 — the sweep is one
 * transaction, so a failure fails the run, not one assignment. A plan still entitled (End Date not
 * passed, or none), a Member, a Gym and a historical snapshot are never a processed unit; the
 * Debug / Sandbox report still lists a not-yet-due plan, as a row no counter includes.
 *
 * Nothing is billed or deleted: the plan's future obligations were removed by
 * the cancellation (`retireProjected()`), and access already ended on its own
 * at `ends_at` (`entitledAssignmentSql()` checks the date), so this sweep only
 * makes the stored status say so.
 */
export const assignmentLifecycleRouter = Router();

function checkInternalSecret(req: Request, res: Response): boolean {
  const secret = req.headers['x-internal-secret'];
  const expected = process.env.INTERNAL_JOBS_SECRET;
  if (!expected || secret !== expected) {
    res.status(401).json({ error: 'Unauthorized' });
    return false;
  }
  return true;
}

interface AssignmentCandidate {
  id: number;
  gym_id: string;
  gym_name: string | null;
  member_id: number;
  member_name: string | null;
  membership_plan_id: number | null;
  plan_name: string | null;
  status: string;
  ends_at: string | null;
  due: number;
}

/**
 * What the job did with one cancelling assignment (#4530). `cancelled` and `moved_elsewhere` are
 * the two outcomes of a due one (its unit of work); `not_due` is a plan still entitled, read only so
 * the diagnostic report can list it, and never counted.
 */
export type AssignmentLifecycleOutcome = 'cancelled' | 'moved_elsewhere' | 'not_due';

interface EvaluatedAssignment {
  row: AssignmentCandidate;
  outcome: AssignmentLifecycleOutcome;
}

/** Moves one due assignment to `cancelled` with its `status_change` audit row; answers whether it moved. */
async function cancelOne(tx: Tx, row: AssignmentCandidate): Promise<boolean> {
  const rowCount = await writeAssignmentLifecycle(tx, row.gym_id, Number(row.id), {
    status: 'cancelled', from: CANCELS_AT_PERIOD_END_STATUS, actor: SYSTEM_ACTOR,
  });
  if (rowCount === 0) return false;
  await recordStatusChange(tx, {
    gymId: row.gym_id, userMembershipId: Number(row.id), memberId: Number(row.member_id),
    previousStatus: row.status, newStatus: 'cancelled', source: 'system', actorUserId: null,
  });
  return true;
}

/**
 * #4530: the one evaluation the scheduled sweep and a Debug / Sandbox run all go through, so the
 * three count the same unit the same way. It reads every assignment whose current snapshot is
 * cancelling at its period end (one gym's when `gymId` is given) with its `due` flag, then — outside
 * Sandbox, in one transaction — moves each due one through `writeAssignmentLifecycle()`, guarded on
 * the status it moves away from (#2125 M6b-47), so an assignment another writer moved in between is
 * left alone and gets no second audit row; `recordStatusChange()` re-syncs the snapshot. Sandbox
 * runs the same SELECT and has no write path at all: each due assignment is what would be cancelled.
 */
async function evaluateAndApply(opts: { sandbox: boolean; gymId: string | null }): Promise<EvaluatedAssignment[]> {
  const scope = opts.gymId ? 'AND pa.gym_id = ?' : '';
  const scopeParams = opts.gymId ? [opts.gymId] : [];
  const select = `SELECT pa.anchor_plan_snapshot_id AS id, pa.gym_id, g.name AS gym_name,
                         pa.member_id, m.name AS member_name, pa.membership_plan_id, ${planNameSql('mp')} AS plan_name,
                         pa.status, DATE_FORMAT(pa.ends_at, '%Y-%m-%d') AS ends_at,
                         (${cancelAtPeriodEndDueSql('pa')}) AS due
                    FROM plan_snapshots pa
                    JOIN gyms g ON g.id = pa.gym_id
                    LEFT JOIN members m ON m.id = pa.member_id
                    LEFT JOIN membership_plans mp ON mp.id = pa.membership_plan_id
                   WHERE pa.status = '${CANCELS_AT_PERIOD_END_STATUS}' AND pa.anchor_plan_snapshot_id IS NOT NULL
                     AND ${isCurrentAssignmentSnapshotSql('pa')} ${scope}
                   ORDER BY g.name, pa.anchor_plan_snapshot_id`;

  if (opts.sandbox) {
    const { rows } = await db.query<AssignmentCandidate>(select, scopeParams);
    return rows.map((row) => ({ row, outcome: Number(row.due) === 1 ? 'cancelled' : 'not_due' }));
  }
  return db.transaction(async (tx) => {
    const { rows } = await tx.query<AssignmentCandidate>(select, scopeParams);
    const out: EvaluatedAssignment[] = [];
    for (const row of rows) {
      if (Number(row.due) !== 1) { out.push({ row, outcome: 'not_due' }); continue; }
      out.push({ row, outcome: (await cancelOne(tx, row)) ? 'cancelled' : 'moved_elsewhere' });
    }
    return out;
  });
}

/**
 * The standard counters of a run (#4530), counting only the due assignments: `updated` for each
 * cancelled, `skipped` for each another writer moved first; `processed` is their sum. `cancelled`
 * is kept beside them for the workflow and equals `updated` — it is not a sixth outcome.
 */
export function summariseAssignmentLifecycle(outcomes: readonly AssignmentLifecycleOutcome[]): {
  cancelled: number; moved_elsewhere: number; metrics: JobMetrics;
} {
  const cancelled = outcomes.filter((o) => o === 'cancelled').length;
  const movedElsewhere = outcomes.filter((o) => o === 'moved_elsewhere').length;
  return {
    cancelled,
    moved_elsewhere: movedElsewhere,
    metrics: buildOutcomeMetrics({ updated: cancelled, skipped: movedElsewhere }),
  };
}

/**
 * Moves every due `active_cancel_at_period_end` assignment to `cancelled`; answers how many moved.
 * The due assignments are picked from `plan_snapshots` (each assignment's current snapshot,
 * `isCurrentAssignmentSnapshotSql()`), never from `user_memberships` (#2125 M6b-47).
 */
export async function endCancelledAtPeriodEnd(): Promise<number> {
  return (await sweepCancelledAtPeriodEnd()).moved;
}

/** The sweep with its count of due assignments considered (#3009): `considered - moved` another writer moved first. */
export async function sweepCancelledAtPeriodEnd(): Promise<{ moved: number; considered: number }> {
  const outcomes = (await evaluateAndApply({ sandbox: false, gymId: null })).map((e) => e.outcome);
  const { cancelled, moved_elsewhere } = summariseAssignmentLifecycle(outcomes);
  return { moved: cancelled, considered: cancelled + moved_elsewhere };
}

/**
 * POST /assignment-lifecycle/run
 * Auth: X-Internal-Secret header (INTERNAL_JOBS_SECRET env var).
 * Answers `{ cancelled, metrics }`; `cancelled` is the counter the workflow reads.
 */
assignmentLifecycleRouter.post('/run', async (req: Request, res: Response) => {
  if (!checkInternalSecret(req, res)) return;

  const options = jobRunOptionsFromHeaders(req.headers as Record<string, unknown>);
  if (options.mode) return diagnosticRun(req, res, options);

  const jobRunId = await startJobRun('assignment_lifecycle');
  try {
    const evaluated = await evaluateAndApply({ sandbox: false, gymId: null });
    const details = summariseAssignmentLifecycle(evaluated.map((e) => e.outcome));
    req.log.info({ cancelled: details.cancelled, moved_elsewhere: details.moved_elsewhere },
      'assignment lifecycle sweep: plans past their cancellation end date');
    await finishJobRun(jobRunId, 'completed', { httpStatus: 200, details });
    res.json({ cancelled: details.cancelled, metrics: details.metrics });
  } catch (err) {
    await finishJobRun(jobRunId, 'failed', { httpStatus: 500, error: err });
    req.log.error({ err: (err as Error).message }, 'assignment lifecycle sweep failed');
    res.status(500).json({ error: 'Internal server error' });
  }
});

function reportMessage(e: EvaluatedAssignment, sandbox: boolean): string {
  if (e.outcome === 'cancelled') return `${sandbox ? 'Would cancel' : 'Cancelled'}: End Date ${e.row.ends_at} has passed`;
  if (e.outcome === 'moved_elsewhere') return 'Skipped: the assignment was moved by another writer in the meantime';
  return e.row.ends_at
    ? `Not due, not counted: End Date ${e.row.ends_at} has not passed`
    : 'Not due, not counted: no End Date';
}

/**
 * #3808 stage 2: the Debug / Sandbox run. It goes through the scheduled sweep's own evaluation
 * (`evaluateAndApply()`, limited to the gym scope when one is given) and writes one report row per
 * cancelling assignment: Processed for one cancelled (or that would be), Skipped for one another
 * writer moved first, and Skipped with a *Not due* message for one still entitled — listed for
 * diagnosis but in no counter (#4530), so the run's metrics are the scheduled run's.
 */
async function diagnosticRun(req: Request, res: Response, options: JobRunOptions): Promise<void> {
  const sandbox = options.mode === 'sandbox';
  const jobRunId = await startJobRun('assignment_lifecycle', options);
  const report = new JobReport(jobRunId);
  try {
    const evaluated = await evaluateAndApply({ sandbox, gymId: options.gymId ?? null });
    for (const e of evaluated) {
      await report.add({
        gym_id: e.row.gym_id,
        gym_name: e.row.gym_name,
        member_id: e.row.member_id,
        member_name: e.row.member_name,
        entity_name: e.row.plan_name,
        entity_id: e.row.id,
        related_entity_name: e.row.plan_name,
        related_entity_id: e.row.membership_plan_id,
        process_status: e.outcome === 'cancelled' ? 'processed' : 'skipped',
        amount: null,
        provider_status: null,
        provider_message: null,
        internal_message: reportMessage(e, sandbox),
      });
    }
    await report.flush();

    const details = summariseAssignmentLifecycle(evaluated.map((e) => e.outcome));
    await finishJobRun(jobRunId, 'completed', { httpStatus: 200, details });
    req.log.info({ cancelled: details.cancelled, mode: options.mode, gym: options.gymId }, 'assignment lifecycle diagnostic run');
    res.json({ cancelled: details.cancelled, metrics: details.metrics, mode: options.mode });
  } catch (err) {
    await report.flush();
    await finishJobRun(jobRunId, 'failed', { httpStatus: 500, error: err });
    req.log.error({ err: (err as Error).message }, 'assignment lifecycle diagnostic run failed');
    res.status(500).json({ error: 'Internal server error' });
  }
}
