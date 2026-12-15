import { RUNNING_ASSIGNMENT_STATUSES_SQL } from '../domain/assignmentStatus';
import { SYSTEM_ACTOR } from '../domain/auditActor';
import { isCurrentAssignmentSnapshotSql } from '../domain/planAssignments';
import { Router, Request, Response } from 'express';
import { db } from '../infra/db';
import { dueRenewals, type DueRenewal, type RenewalLine } from '../domain/planAllowanceRenewals';
import { toSessionBenefitFrequency } from '../domain/sessionBenefitFrequency';
import { JobReport, finishJobRun, startJobRun } from '../infra/job-run-log';
import { jobRunOptionsFromHeaders, type JobRunOptions } from '../domain/jobDiagnostics';
import { buildJobMetrics } from '../domain/jobRuns';
import { settlePrebookings } from './prebookings';
import { planNameSql } from '../domain/planDisplayName';

/**
 * #1227 stage 2: the nightly renewal of Membership Plan Session Benefit
 * allowances (`domain/planAllowanceRenewals.ts` decides what is owed; this is
 * the SQL half and the trigger).
 *
 * System-wide and authenticated by `X-Internal-Secret`, like
 * `promotion-lifecycle.ts`, and for the same reasons it shares
 * `INTERNAL_JOBS_SECRET` (called by `session-balance-renewals.yml`, its own
 * workflow since #3647, no longer a step of `billing-run.yml`) and claims **no
 * run-log slot**: every insert is `INSERT IGNORE` under
 * `UNIQUE (plan_session_snapshot_id, renewal_date)`, so a second run the same
 * day, the 10:00 UTC safety net or an overlapping pair writes nothing twice.
 * No audit rows (no tenant actor); the renewal rows are the record.
 */
export const planAllowanceRenewalsRouter = Router();

function checkInternalSecret(req: Request, res: Response): boolean {
  const secret = req.headers['x-internal-secret'];
  const expected = process.env.INTERNAL_JOBS_SECRET;
  if (!expected || secret !== expected) {
    res.status(401).json({ error: 'Unauthorized' });
    return false;
  }
  return true;
}

/** One renewing Session Benefit line the run evaluates, with what a diagnostic report names. */
interface RenewingLineRow {
  line_id: number;
  gym_id: string;
  gym_name: string | null;
  quantity: number;
  frequency: string | null;
  starts_at: string;
  ends_at: string | null;
  last_renewal_date: string | null;
  item_name: string | null;
  member_id: number | null;
  member_name: string | null;
  membership_plan_id: number | null;
  plan_name: string | null;
}

/**
 * The lines the run renews, as of `today`, optionally limited to one gym (#3808 stage 4: the
 * gym scope narrows the selection, never the report). Only a running assignment renews (the
 * plan_session grant itself needs it); a renewing frequency is the only line that can be owed one.
 * #2125 M6b-4: the assignment is its current plan snapshot, whose lines are the ones the wallet reads.
 */
async function selectRenewingLines(today: string, gymId: string | null): Promise<RenewingLineRow[]> {
  const scope = gymId ? 'AND pa.gym_id = ?' : '';
  const { rows } = await db.query<RenewingLineRow>(
    `SELECT umss.id AS line_id, umss.gym_id, g.name AS gym_name, umss.quantity, umss.frequency,
            DATE_FORMAT(pa.starts_at, '%Y-%m-%d') AS starts_at,
            DATE_FORMAT(pa.ends_at, '%Y-%m-%d')   AS ends_at,
            (SELECT DATE_FORMAT(MAX(par.renewal_date), '%Y-%m-%d')
               FROM plan_allowance_renewals par
              WHERE par.plan_session_snapshot_id = umss.id) AS last_renewal_date,
            umss.item_name,
            COALESCE(umss.assigned_member_id, pa.member_id) AS member_id, m.name AS member_name,
            pa.membership_plan_id, ${planNameSql('mp')} AS plan_name
       FROM plan_snapshots pa
       JOIN plan_session_snapshots umss
         ON umss.plan_snapshot_id = pa.id AND umss.gym_id = pa.gym_id
       JOIN gyms g ON g.id = pa.gym_id
       LEFT JOIN members m ON m.id = COALESCE(umss.assigned_member_id, pa.member_id)
       LEFT JOIN membership_plans mp ON mp.id = pa.membership_plan_id
      WHERE pa.status IN (${RUNNING_ASSIGNMENT_STATUSES_SQL}) AND ${isCurrentAssignmentSnapshotSql('pa')}
        AND umss.frequency IS NOT NULL AND umss.frequency <> 'once'
        AND umss.quantity > 0
        AND pa.starts_at <= ? ${scope}
      ORDER BY g.name, umss.id`,
    gymId ? [today, gymId] : [today],
  );
  return rows;
}

/** The renewals `dueRenewals()` says a selected line is owed as of `today`. */
function renewalsOwed(r: RenewingLineRow, today: string): DueRenewal[] {
  const line: RenewalLine = {
    line_id: Number(r.line_id),
    starts_at: r.starts_at,
    ends_at: r.ends_at ?? null,
    frequency: toSessionBenefitFrequency(r.frequency),
    quantity: Number(r.quantity),
    last_renewal_date: r.last_renewal_date ?? null,
  };
  return dueRenewals(line, today);
}

/** Writes one owed renewal (idempotent under the line+date UNIQUE); answers whether it was new. */
async function writeRenewal(gymId: string, due: DueRenewal): Promise<boolean> {
  const { rowCount } = await db.query(
    `INSERT IGNORE INTO plan_allowance_renewals
       (gym_id, plan_session_snapshot_id, renewal_date, quantity, created_by)
     VALUES (?, ?, ?, ?, ?)`,
    [gymId, due.line_id, due.renewal_date, due.quantity, SYSTEM_ACTOR],
  );
  return (rowCount ?? 0) > 0;
}

/** Writes every renewal owed as of `today`; returns the counters the workflow reads. */
export async function runPlanAllowanceRenewals(today: string): Promise<{ lines: number; renewed: number; lines_renewed: number }> {
  const rows = await selectRenewingLines(today, null);
  let renewed = 0;
  let linesRenewed = 0;
  for (const r of rows) {
    let lineRenewed = 0;
    for (const due of renewalsOwed(r, today)) {
      if (await writeRenewal(r.gym_id, due)) {
        renewed += 1;
        lineRenewed += 1;
      }
    }
    if (lineRenewed > 0) linesRenewed += 1;
  }
  return { lines: rows.length, renewed, lines_renewed: linesRenewed };
}

/**
 * POST /plan-allowance-renewals/run
 * Auth: X-Internal-Secret header (INTERNAL_JOBS_SECRET env var).
 */
planAllowanceRenewalsRouter.post('/run', async (req: Request, res: Response) => {
  if (!checkInternalSecret(req, res)) return;
  const options = jobRunOptionsFromHeaders(req.headers as Record<string, unknown>);
  if (options.mode) return diagnosticRun(req, res, options);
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

/**
 * #3808 stage 4: the Debug / Sandbox run. It evaluates every renewing Session Benefit line the
 * run selects — limited to the gym scope when one is given — and writes one report row per line:
 * Processed when it is owed renewals (written, or that would be), Skipped when it is owed none,
 * or (Debug) when another run wrote them first. Amount is the number of sessions added.
 *
 * Debug writes the renewals exactly as the scheduled run does (`writeRenewal()`, idempotent) and
 * then settles the scope's Pre-booked sessions (#3648), as the run does. Sandbox runs the same
 * selection and the same `dueRenewals()` decision and has no write path: no renewal row and no
 * pre-booking is touched.
 */
async function diagnosticRun(req: Request, res: Response, options: JobRunOptions): Promise<void> {
  const sandbox = options.mode === 'sandbox';
  const jobRunId = await startJobRun('plan_allowance_renewals', options);
  const report = new JobReport(jobRunId);
  try {
    const { rows: clock } = await db.query<{ today: string }>("SELECT DATE_FORMAT(UTC_DATE(), '%Y-%m-%d') AS today");
    const today = clock[0].today;
    const lines = await selectRenewingLines(today, options.gymId);

    let renewed = 0;
    let linesRenewed = 0;
    for (const r of lines) {
      const owed = renewalsOwed(r, today);
      const written: DueRenewal[] = [];
      if (sandbox) {
        written.push(...owed);
      } else {
        for (const due of owed) if (await writeRenewal(r.gym_id, due)) written.push(due);
      }
      const sessions = written.reduce((sum, d) => sum + d.quantity, 0);
      renewed += written.length;
      if (written.length > 0) linesRenewed += 1;

      let message: string;
      if (written.length > 0) {
        const dates = written.map((d) => d.renewal_date).join(', ');
        message = `${sandbox ? 'Would add' : 'Added'} ${sessions} session(s) (${r.frequency} renewal on ${dates})`;
      } else if (owed.length > 0) {
        message = 'Skipped: the renewals owed were already written by another run';
      } else {
        message = r.last_renewal_date
          ? `Nothing owed: last renewal ${r.last_renewal_date}`
          : 'Nothing owed: no renewal date has come since the plan started';
      }
      await report.add({
        gym_id: r.gym_id,
        gym_name: r.gym_name,
        member_id: r.member_id,
        member_name: r.member_name,
        entity_name: r.item_name,
        entity_id: r.line_id,
        related_entity_name: r.plan_name,
        related_entity_id: r.membership_plan_id,
        process_status: written.length > 0 ? 'processed' : 'skipped',
        amount: written.length > 0 ? sessions : null,
        provider_status: null,
        provider_message: null,
        internal_message: message,
      });
    }
    await report.flush();

    const prebookings = sandbox ? null : await settlePrebookings(options.gymId ? { gymId: options.gymId } : {});
    const result = { lines: lines.length, renewed, lines_renewed: linesRenewed, prebookings, mode: options.mode };
    const metrics = buildJobMetrics(linesRenewed, lines.length - linesRenewed);
    await finishJobRun(jobRunId, 'completed', { httpStatus: 200, details: { ...result, metrics } });
    req.log.info({ ...result, gym: options.gymId }, 'plan allowance renewals diagnostic run');
    res.json(result);
  } catch (err) {
    await report.flush();
    await finishJobRun(jobRunId, 'failed', { httpStatus: 500, error: err });
    req.log.error({ err: (err as Error).message }, 'plan allowance renewals diagnostic run failed');
    res.status(500).json({ error: 'Internal server error' });
  }
}
