import { Router, Request, Response } from 'express';
import { db } from '../infra/db';
import { SYSTEM_ACTOR } from '../domain/auditActor';
import { CANCELS_AT_PERIOD_END_STATUS, cancelAtPeriodEndDueSql } from '../domain/assignmentStatus';
import { isCurrentAssignmentSnapshotSql } from '../domain/planAssignments';
import { JobReport, finishJobRun, startJobRun } from '../infra/job-run-log';
import { buildJobMetrics } from '../domain/jobRuns';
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

/**
 * Moves every due `active_cancel_at_period_end` assignment to `cancelled`; answers how many moved.
 *
 * #2125 M6b-47: the due assignments are picked from `plan_snapshots` (each assignment's current
 * snapshot, `isCurrentAssignmentSnapshotSql()`), never from `user_memberships`. The move is written
 * on the anchor by `writeAssignmentLifecycle()`, guarded on the status it is moving away from, so an
 * assignment another writer moved in between is left alone and gets no second audit row; `recordStatusChange()`
 * re-syncs the snapshot.
 */
export async function endCancelledAtPeriodEnd(): Promise<number> {
  return (await sweepCancelledAtPeriodEnd()).moved;
}

/** The sweep with its count of assignments considered (#3009): `considered - moved` were left as they were. */
export async function sweepCancelledAtPeriodEnd(): Promise<{ moved: number; considered: number }> {
  return db.transaction(async (tx) => {
    const { rows } = await tx.query<{ id: number; gym_id: string; member_id: number; status: string }>(
      `SELECT pa.anchor_plan_snapshot_id AS id, pa.gym_id, pa.member_id, pa.status FROM plan_snapshots pa
        WHERE ${cancelAtPeriodEndDueSql('pa')} AND pa.anchor_plan_snapshot_id IS NOT NULL
          AND ${isCurrentAssignmentSnapshotSql('pa')}
        ORDER BY pa.anchor_plan_snapshot_id`);
    let moved = 0;
    for (const row of rows) {
      const rowCount = await writeAssignmentLifecycle(tx, row.gym_id, Number(row.id), {
        status: 'cancelled', from: CANCELS_AT_PERIOD_END_STATUS, actor: SYSTEM_ACTOR,
      });
      if (rowCount === 0) continue;
      await recordStatusChange(tx, {
        gymId: row.gym_id, userMembershipId: Number(row.id), memberId: Number(row.member_id),
        previousStatus: row.status, newStatus: 'cancelled', source: 'system', actorUserId: null,
      });
      moved += 1;
    }
    return { moved, considered: rows.length };
  });
}

/**
 * POST /assignment-lifecycle/run
 * Auth: X-Internal-Secret header (INTERNAL_JOBS_SECRET env var).
 * Answers `{ cancelled }`, the counter the workflow reads.
 */
assignmentLifecycleRouter.post('/run', async (req: Request, res: Response) => {
  if (!checkInternalSecret(req, res)) return;

  const options = jobRunOptionsFromHeaders(req.headers as Record<string, unknown>);
  if (options.mode) return diagnosticRun(req, res, options);

  const jobRunId = await startJobRun('assignment_lifecycle');
  try {
    const { moved: cancelled, considered } = await sweepCancelledAtPeriodEnd();
    const metrics = buildJobMetrics(cancelled, considered - cancelled);
    req.log.info({ cancelled }, 'assignment lifecycle sweep: plans past their cancellation end date');
    await finishJobRun(jobRunId, 'completed', { httpStatus: 200, details: { cancelled, metrics } });
    res.json({ cancelled });
  } catch (err) {
    await finishJobRun(jobRunId, 'failed', { httpStatus: 500, error: err });
    req.log.error({ err: (err as Error).message }, 'assignment lifecycle sweep failed');
    res.status(500).json({ error: 'Internal server error' });
  }
});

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
 * #3808 stage 2: the Debug / Sandbox run. It evaluates every assignment the sweep watches — each
 * one whose current snapshot is cancelling at its period end, limited to the gym scope when one
 * is given — and writes one report row each: Processed for one past its End Date (moved to
 * `cancelled`, or that would be), Skipped for one still entitled until its End Date, or one
 * another writer moved in between.
 *
 * Debug moves the due ones exactly as the sweep does — `writeAssignmentLifecycle()` guarded on
 * the status it moves away from, plus the `status_change` audit row — in one transaction.
 * Sandbox runs the same SELECT and has no write path at all.
 */
async function diagnosticRun(req: Request, res: Response, options: JobRunOptions): Promise<void> {
  const sandbox = options.mode === 'sandbox';
  const jobRunId = await startJobRun('assignment_lifecycle', options);
  const report = new JobReport(jobRunId);
  try {
    const scope = options.gymId ? 'AND pa.gym_id = ?' : '';
    const scopeParams = options.gymId ? [options.gymId] : [];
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

    type Outcome = { row: AssignmentCandidate; moved: boolean };
    let outcomes: Outcome[];
    if (sandbox) {
      const { rows } = await db.query<AssignmentCandidate>(select, scopeParams);
      outcomes = rows.map((row) => ({ row, moved: Number(row.due) === 1 }));
    } else {
      outcomes = await db.transaction(async (tx) => {
        const { rows } = await tx.query<AssignmentCandidate>(select, scopeParams);
        const out: Outcome[] = [];
        for (const row of rows) {
          if (Number(row.due) !== 1) { out.push({ row, moved: false }); continue; }
          const rowCount = await writeAssignmentLifecycle(tx, row.gym_id, Number(row.id), {
            status: 'cancelled', from: CANCELS_AT_PERIOD_END_STATUS, actor: SYSTEM_ACTOR,
          });
          if (rowCount > 0) {
            await recordStatusChange(tx, {
              gymId: row.gym_id, userMembershipId: Number(row.id), memberId: Number(row.member_id),
              previousStatus: row.status, newStatus: 'cancelled', source: 'system', actorUserId: null,
            });
          }
          out.push({ row, moved: rowCount > 0 });
        }
        return out;
      });
    }

    let cancelled = 0;
    for (const { row, moved } of outcomes) {
      const due = Number(row.due) === 1;
      if (moved) cancelled += 1;
      let message: string;
      if (moved) {
        message = `${sandbox ? 'Would cancel' : 'Cancelled'}: End Date ${row.ends_at} has passed`;
      } else if (due) {
        message = 'Skipped: the assignment was moved by another writer in the meantime';
      } else {
        message = row.ends_at
          ? `Still entitled: End Date ${row.ends_at} has not passed`
          : 'Still entitled: no End Date';
      }
      await report.add({
        gym_id: row.gym_id,
        gym_name: row.gym_name,
        member_id: row.member_id,
        member_name: row.member_name,
        entity_name: row.plan_name,
        entity_id: row.id,
        related_entity_name: row.plan_name,
        related_entity_id: row.membership_plan_id,
        process_status: moved ? 'processed' : 'skipped',
        amount: null,
        provider_status: null,
        provider_message: null,
        internal_message: message,
      });
    }
    await report.flush();

    const metrics = buildJobMetrics(cancelled, outcomes.length - cancelled);
    await finishJobRun(jobRunId, 'completed', { httpStatus: 200, details: { cancelled, metrics } });
    req.log.info({ cancelled, mode: options.mode, gym: options.gymId }, 'assignment lifecycle diagnostic run');
    res.json({ cancelled, mode: options.mode });
  } catch (err) {
    await report.flush();
    await finishJobRun(jobRunId, 'failed', { httpStatus: 500, error: err });
    req.log.error({ err: (err as Error).message }, 'assignment lifecycle diagnostic run failed');
    res.status(500).json({ error: 'Internal server error' });
  }
}
