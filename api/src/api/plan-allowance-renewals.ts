import { RUNNING_ASSIGNMENT_STATUSES_SQL } from '../domain/assignmentStatus';
import { SYSTEM_ACTOR } from '../domain/auditActor';
import { isCurrentAssignmentSnapshotSql } from '../domain/planAssignments';
import { Router, Request, Response } from 'express';
import { db } from '../infra/db';
import { dueRenewals, type RenewalLine } from '../domain/planAllowanceRenewals';
import { toSessionBenefitFrequency } from '../domain/sessionBenefitFrequency';
import { finishJobRun, startJobRun } from '../infra/job-run-log';
import { buildJobMetrics } from '../domain/jobRuns';
import { settlePrebookings } from './prebookings';

/**
 * #1227 stage 2: the nightly renewal of Membership Plan Session Benefit
 * allowances (`domain/planAllowanceRenewals.ts` decides what is owed; this is
 * the SQL half and the trigger).
 *
 * System-wide and authenticated by `X-Internal-Secret`, like
 * `promotion-lifecycle.ts`, and for the same reasons it shares
 * `BILLING_INTERNAL_SECRET` (called by `session-balance-renewals.yml`, its own
 * workflow since #3647, no longer a step of `billing-run.yml`) and claims **no
 * run-log slot**: every insert is `INSERT IGNORE` under
 * `UNIQUE (plan_session_snapshot_id, renewal_date)`, so a second run the same
 * day, the 10:00 UTC safety net or an overlapping pair writes nothing twice.
 * No audit rows (no tenant actor); the renewal rows are the record.
 */
export const planAllowanceRenewalsRouter = Router();

function checkInternalSecret(req: Request, res: Response): boolean {
  const secret = req.headers['x-internal-secret'];
  const expected = process.env.BILLING_INTERNAL_SECRET;
  if (!expected || secret !== expected) {
    res.status(401).json({ error: 'Unauthorized' });
    return false;
  }
  return true;
}

/** Writes every renewal owed as of `today`; returns the counters the workflow reads. */
export async function runPlanAllowanceRenewals(today: string): Promise<{ lines: number; renewed: number; lines_renewed: number }> {
  // Only an `active` assignment renews (the plan_session grant itself needs
  // `active`); a renewing frequency is the only line that can be owed one.
  // #2125 M6b-4: the assignment is its current plan snapshot, whose lines are the ones the wallet reads.
  const { rows } = await db.query(
    `SELECT umss.id AS line_id, umss.gym_id, umss.quantity, umss.frequency,
            DATE_FORMAT(pa.starts_at, '%Y-%m-%d') AS starts_at,
            DATE_FORMAT(pa.ends_at, '%Y-%m-%d')   AS ends_at,
            (SELECT DATE_FORMAT(MAX(par.renewal_date), '%Y-%m-%d')
               FROM plan_allowance_renewals par
              WHERE par.plan_session_snapshot_id = umss.id) AS last_renewal_date
       FROM plan_snapshots pa
       JOIN plan_session_snapshots umss
         ON umss.plan_snapshot_id = pa.id AND umss.gym_id = pa.gym_id
      WHERE pa.status IN (${RUNNING_ASSIGNMENT_STATUSES_SQL}) AND ${isCurrentAssignmentSnapshotSql('pa')}
        AND umss.frequency IS NOT NULL AND umss.frequency <> 'once'
        AND umss.quantity > 0
        AND pa.starts_at <= ?`,
    [today],
  );

  let renewed = 0;
  let linesRenewed = 0;
  for (const r of rows as Array<Record<string, any>>) {
    const line: RenewalLine = {
      line_id: Number(r.line_id),
      starts_at: r.starts_at,
      ends_at: r.ends_at ?? null,
      frequency: toSessionBenefitFrequency(r.frequency),
      quantity: Number(r.quantity),
      last_renewal_date: r.last_renewal_date ?? null,
    };
    let lineRenewed = 0;
    for (const due of dueRenewals(line, today)) {
      const { rowCount } = await db.query(
        `INSERT IGNORE INTO plan_allowance_renewals
           (gym_id, plan_session_snapshot_id, renewal_date, quantity, created_by)
         VALUES (?, ?, ?, ?, ?)`,
        [r.gym_id, due.line_id, due.renewal_date, due.quantity, SYSTEM_ACTOR],
      );
      renewed += rowCount ?? 0;
      lineRenewed += rowCount ?? 0;
    }
    if (lineRenewed > 0) linesRenewed += 1;
  }
  return { lines: rows.length, renewed, lines_renewed: linesRenewed };
}

/**
 * POST /plan-allowance-renewals/run
 * Auth: X-Internal-Secret header (BILLING_INTERNAL_SECRET env var).
 */
planAllowanceRenewalsRouter.post('/run', async (req: Request, res: Response) => {
  if (!checkInternalSecret(req, res)) return;
  const jobRunId = await startJobRun('plan_allowance_renewals');
  try {
    const { rows } = await db.query<{ today: string }>("SELECT DATE_FORMAT(UTC_DATE(), '%Y-%m-%d') AS today");
    const renewals = await runPlanAllowanceRenewals(rows[0].today);
    // #3648: a renewed unit confirms the Pre-booked sessions waiting for it; one whose
    // credit is no longer due is released (stage 2).
    const result = { ...renewals, prebookings: await settlePrebookings() };
    req.log.info(result, 'plan allowance renewals');
    // #3009: a line is a record; one renewed (at least one new renewal row) is updated, the rest skipped.
    const metrics = buildJobMetrics(result.lines_renewed, result.lines - result.lines_renewed);
    await finishJobRun(jobRunId, 'completed', { httpStatus: 200, details: { ...result, metrics } });
    res.json(result);
  } catch (err) {
    await finishJobRun(jobRunId, 'failed', { httpStatus: 500, error: err });
    req.log.error({ err: (err as Error).message }, 'plan allowance renewals failed');
    res.status(500).json({ error: 'Internal server error' });
  }
});
