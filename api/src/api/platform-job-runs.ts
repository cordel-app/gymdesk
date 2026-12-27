/**
 * #1996 stage 2: the Cordel Jobs page's API — superadmin-only, read-only, mounted at
 * `/platform/job-runs`.
 *
 *   GET /   one page of system-job executions, newest first
 *           ?job= &status= &from=YYYY-MM-DD &to=YYYY-MM-DD &limit= &offset=
 *
 * Reads `billing_run_log`, `recurring_booking_run_log` and `job_run_log` as one
 * list (`domain/jobRuns.ts` decides the shape and judges the filters). Nothing is
 * written here and nothing is copied between tables: each invocation has exactly
 * one row, in the table its job already writes. These jobs are system-wide, so no
 * `gym_id` is involved. `billing_run_log` holds no HTTP status, which reads `null`
 * (`recurring_booking_run_log` does since #4521).
 *
 * Every run also answers when it was due and how late it started, and the first page answers
 * `overdue`: the jobs that should have started by now and have not (`domain/jobDelay.ts`).
 */
import { Router, Request, Response, NextFunction } from 'express';
import { requireSuperadmin } from '../infra/tenantContext';
import { db } from '../infra/db';
import {
  JobRun, JobRunFilter, JobRunJob, JobRunRow, OverdueJob, normalizeJobRun, parseJobRunFilter, utcIso,
} from '../domain/jobRuns';
import { SYSTEM_JOBS, manualRunRefusal, systemJobOf } from '../domain/systemJobs';
import {
  JobTiming, delayMinutes, expectedStarts, historyStart, jobTiming, overdueSince,
} from '../domain/jobDelay';
import { parseManualRunOptions } from '../domain/jobDiagnostics';
import { callJobRoute, isManualRunInFlight } from './system-job-trigger';

export const platformJobRunsRouter = Router();

/** One SELECT per source, all with the same columns. Literals only — no user input. */
const SOURCES_SQL = `
  SELECT 'billing_run_log' AS source, id AS source_id, 'billing_run' AS job, status,
         NULL AS run_mode, NULL AS gym_scope_id, NULL AS gym_scope_name,
         started_at, finished_at, NULL AS http_status, NULL AS error_summary,
         JSON_OBJECT('run_date', run_date, 'processed', processed, 'succeeded', succeeded,
                     'failed', failed, 'waived', waived, 'skipped', skipped,
                     'created', created, 'updated', updated, 'deleted', deleted) AS details
    FROM billing_run_log
  UNION ALL
  SELECT 'recurring_booking_run_log', id, 'recurring_bookings', status,
         NULL, NULL, NULL,
         started_at, finished_at, http_status, NULL,
         JSON_OBJECT('run_date', run_date, 'processed', processed, 'created', created,
                     'updated', updated, 'skipped', skipped, 'failed', failed,
                     'notified', notified, 'skipped_reason', skipped_reason)
    FROM recurring_booking_run_log
  UNION ALL
  SELECT 'job_run_log', id, job, status, run_mode, gym_scope_id, gym_scope_name,
         started_at, finished_at, http_status, error_summary, details
    FROM job_run_log
`;

function whereFor(filter: JobRunFilter): { sql: string; params: unknown[] } {
  const where: string[] = [];
  const params: unknown[] = [];
  if (filter.job) { where.push('r.job = ?'); params.push(filter.job); }
  if (filter.status) { where.push('r.status = ?'); params.push(filter.status); }
  if (filter.from) { where.push('r.started_at >= ?'); params.push(filter.from); }
  if (filter.to) { where.push('r.started_at <= ?'); params.push(filter.to); }
  return { sql: where.length ? `WHERE ${where.join(' AND ')}` : '', params };
}

const sqlUtc = (at: number) => new Date(at).toISOString().slice(0, 19).replace('T', ' ');

interface JobStart { id: string; at: number }

/** The ordinary (never Debug / Sandbox) starts of each job in its own window, oldest first. */
async function startsOf(windows: Array<{ job: string; from: number; to: number }>): Promise<Map<string, JobStart[]>> {
  const out = new Map<string, JobStart[]>();
  if (windows.length === 0) return out;
  const { rows } = await db.query<{ source: string; source_id: number; job: string; started_at: unknown }>(
    `SELECT r.source, r.source_id, r.job, r.started_at FROM (${SOURCES_SQL}) r
      WHERE r.run_mode IS NULL
        AND (${windows.map(() => '(r.job = ? AND r.started_at >= ? AND r.started_at <= ?)').join(' OR ')})
      ORDER BY r.started_at, r.source_id`,
    windows.flatMap((w) => [w.job, sqlUtc(w.from), sqlUtc(w.to)]),
  );
  for (const row of rows) {
    const list = out.get(row.job) ?? [];
    list.push({ id: `${row.source}:${row.source_id}`, at: Date.parse(utcIso(row.started_at) ?? '') });
    out.set(row.job, list);
  }
  return out;
}

const timingOf = (job: string): JobTiming | null => {
  const entry = systemJobOf(job);
  return entry ? jobTiming(entry) : null;
};

/** The same runs with the time each was due and its delay, read against the job's history. */
async function withDelays(runs: JobRun[]): Promise<JobRun[]> {
  const windows = new Map<string, { job: string; from: number; to: number }>();
  for (const run of runs) {
    const timing = run.mode === null ? timingOf(run.job) : null;
    if (!timing) continue;
    const at = Date.parse(run.started_at);
    const from = historyStart(timing, at);
    const w = windows.get(run.job);
    windows.set(run.job, { job: run.job, from: Math.min(from, w?.from ?? from), to: Math.max(at, w?.to ?? at) });
  }
  const expected = new Map<string, number>();
  for (const [job, starts] of await startsOf([...windows.values()])) {
    expectedStarts(timingOf(job)!, starts.map((s) => s.at)).forEach((due, i) => {
      if (due !== null) expected.set(starts[i].id, due);
    });
  }
  return runs.map((run) => {
    const due = expected.get(run.id);
    return due === undefined ? run : {
      ...run,
      expected_at: new Date(due).toISOString(),
      delay_minutes: delayMinutes(due, Date.parse(run.started_at)),
    };
  });
}

/** The jobs that should have started by now and have not, the most delayed first. */
async function overdueJobs(job: JobRunJob | null, now: number): Promise<OverdueJob[]> {
  const jobs = SYSTEM_JOBS.filter((j) => !j.paused && (!job || j.job === job) && jobTiming(j));
  if (jobs.length === 0) return [];
  // The last start decides the window, so a job silent for months is still known to have run.
  const { rows } = await db.query<{ job: string; last_start: unknown }>(
    `SELECT r.job, MAX(r.started_at) AS last_start FROM (${SOURCES_SQL}) r
      WHERE r.run_mode IS NULL AND r.started_at <= ? AND r.job IN (${jobs.map(() => '?').join(', ')})
      GROUP BY r.job`,
    [sqlUtc(now), ...jobs.map((j) => j.job)],
  );
  const starts = await startsOf(rows.map((r) => {
    const last = Date.parse(utcIso(r.last_start) ?? '');
    const timing = timingOf(r.job)!;
    return { job: r.job, from: timing.kind === 'interval' ? last : historyStart(timing, last), to: now };
  }));
  const overdue: OverdueJob[] = [];
  for (const j of jobs) {
    const due = overdueSince(jobTiming(j)!, (starts.get(j.job) ?? []).map((s) => s.at), now);
    if (due !== null) {
      overdue.push({ job: j.job, expected_at: new Date(due).toISOString(), delay_minutes: delayMinutes(due, now) });
    }
  }
  return overdue.sort((a, b) => b.delay_minutes - a.delay_minutes);
}

/** Overdue jobs belong to now: only the first page of a list that reaches today, of any status. */
function showsOverdue(filter: JobRunFilter, now: number): boolean {
  const at = sqlUtc(now);
  return filter.offset === 0 && !filter.status
    && (!filter.from || filter.from <= at) && (!filter.to || filter.to >= at);
}

platformJobRunsRouter.get(
  '/',
  requireSuperadmin,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const parsed = parseJobRunFilter(req.query as Record<string, unknown>);
      if (!parsed.ok) return res.status(400).json({ error: parsed.error });
      const { filter } = parsed;
      const { sql: whereSql, params } = whereFor(filter);

      const { rows: countRows } = await db.query(
        `SELECT COUNT(*) AS total FROM (${SOURCES_SQL}) r ${whereSql}`, params,
      );
      // limit/offset are validated integers (parseJobRunFilter), written into the
      // statement: a bound LIMIT is refused by a prepared statement.
      const { rows } = await db.query(
        `SELECT r.* FROM (${SOURCES_SQL}) r ${whereSql}
          ORDER BY r.started_at DESC, r.source, r.source_id DESC
          LIMIT ${filter.limit} OFFSET ${filter.offset}`,
        params,
      );
      const now = Date.now();
      res.json({
        items: await withDelays((rows as JobRunRow[]).map(normalizeJobRun)),
        overdue: showsOverdue(filter, now) ? await overdueJobs(filter.job, now) : [],
        total: Number(countRows[0].total),
        limit: filter.limit,
        offset: filter.offset,
      });
    } catch (err) { next(err); }
  },
);

/**
 * #3471: the latest run of each job, across all three stores, by start time — the
 * same rows the list above reads, so a scheduled run and a manual one are one history.
 */
async function latestRuns(job?: string): Promise<Map<string, JobRun>> {
  const { rows } = await db.query(
    `SELECT r.* FROM (
       SELECT s.*, ROW_NUMBER() OVER (
                PARTITION BY s.job ORDER BY s.started_at DESC, s.source, s.source_id DESC) AS rn
         FROM (${SOURCES_SQL}) s ${job ? 'WHERE s.job = ?' : ''}
     ) r WHERE r.rn = 1`,
    job ? [job] : [],
  );
  const out = new Map<string, JobRun>();
  for (const run of await withDelays((rows as JobRunRow[]).map(normalizeJobRun))) out.set(run.job, run);
  return out;
}

/**
 * GET /platform/job-runs/jobs — #3471: every registered job, never-run ones included,
 * with whether the application may start it and its latest run (`null` if none).
 */
platformJobRunsRouter.get(
  '/jobs',
  requireSuperadmin,
  async (_req: Request, res: Response, next: NextFunction) => {
    try {
      const latest = await latestRuns();
      // #3808: the gyms a diagnostic run may be scoped to (the selector's options after All gyms).
      const { rows: gyms } = await db.query<{ id: string; name: string }>(
        `SELECT id, name FROM gyms WHERE status = 'active' AND deleted_at IS NULL ORDER BY name, id`,
      );
      res.json({
        items: SYSTEM_JOBS.map((j) => ({
          job: j.job,
          manual: j.manual && !!process.env[j.secretEnv],
          diagnostics: j.manual && !!j.diagnostics && !!process.env[j.secretEnv],
          schedule: j.schedule,
          running: isManualRunInFlight(j.job),
          latest_run: latest.get(j.job) ?? null,
        })),
        gyms,
      });
    } catch (err) { next(err); }
  },
);

/**
 * POST /platform/job-runs/jobs/:job/run — #3471: starts one job now, through its own
 * internal route (`system-job-trigger.ts`), and answers with the job's latest run.
 *
 *   200 { job, http_status, latest_run }        the job's route answered 2xx
 *   409 { error: 'job_already_running' }        a manual start is still waiting, or the
 *                                               route answered 429 (a run in progress)
 *   409 { error: 'manual_run_not_supported' }   the job is the scheduler's alone
 *   503 { error: 'not_configured' }             the job's secret is not set here
 *   400 { error: 'invalid_mode' | 'invalid_gym' }  #3808: body `{ mode?, gym_id? }` refused
 *   409 { error: 'diagnostics_not_supported' }  #3808: the job has no Debug / Sandbox path yet
 *
 * #3808: `mode: 'debug' | 'sandbox'` starts a diagnostic run, limited to `gym_id` (an active
 * gym) or all gyms when it is absent; no mode is the plain run, which takes no scope.
 *   502 { error: 'job_failed', http_status, latest_run }  the route answered an error
 */
platformJobRunsRouter.post(
  '/jobs/:job/run',
  requireSuperadmin,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const jobName = String(req.params.job);
      const entry = systemJobOf(jobName);
      const secret = entry ? process.env[entry.secretEnv] : undefined;
      const parsed = parseManualRunOptions(req.body);
      const diagnostic = parsed.ok && parsed.options.mode !== null;
      const refusal = manualRunRefusal(jobName, !!secret, diagnostic);
      if (refusal === 'unknown_job') return res.status(404).json({ error: refusal });
      if (!parsed.ok) return res.status(400).json({ error: parsed.error });
      if (refusal === 'manual_run_not_supported' || refusal === 'diagnostics_not_supported') {
        return res.status(409).json({ error: refusal });
      }
      if (refusal === 'not_configured') return res.status(503).json({ error: refusal });
      if (parsed.options.gymId) {
        const { rows } = await db.query(
          `SELECT 1 FROM gyms WHERE id = ? AND status = 'active' AND deleted_at IS NULL`,
          [parsed.options.gymId],
        );
        if (rows.length === 0) return res.status(400).json({ error: 'invalid_gym' });
      }
      if (isManualRunInFlight(entry!.job)) return res.status(409).json({ error: 'job_already_running' });

      const answer = await callJobRoute(req.app, entry!, secret!, parsed.options);
      const latest = (await latestRuns(entry!.job)).get(entry!.job) ?? null;
      if (answer.status === 429) {
        return res.status(409).json({ error: 'job_already_running', http_status: 429, latest_run: latest });
      }
      if (answer.status < 200 || answer.status >= 300) {
        return res.status(502).json({ error: 'job_failed', http_status: answer.status, latest_run: latest });
      }
      res.json({ job: entry!.job, http_status: answer.status, latest_run: latest });
    } catch (err) { next(err); }
  },
);

/**
 * GET /platform/job-runs/runs/:id/report — #3808: one execution and its per-entity report,
 * for the workbook the Admin builds. `:id` is the run's id as the list reports it
 * (`job_run_log:<n>`); only a diagnostic run has a report, so any other id is a 404 —
 * including a run of the two nightly logs, which never takes a mode.
 *
 *   200 { run, amount, rows }   rows in the order the job evaluated them
 */
platformJobRunsRouter.get(
  '/runs/:id/report',
  requireSuperadmin,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const match = /^job_run_log:(\d+)$/.exec(String(req.params.id));
      if (!match) return res.status(404).json({ error: 'not_found' });
      const { rows: runRows } = await db.query(
        `SELECT r.* FROM (${SOURCES_SQL}) r
          WHERE r.source = 'job_run_log' AND r.source_id = ? AND r.run_mode IS NOT NULL`,
        [match[1]],
      );
      if (runRows.length === 0) return res.status(404).json({ error: 'not_found' });
      const run = normalizeJobRun(runRows[0] as JobRunRow);
      const { rows } = await db.query(
        `SELECT gym_id, gym_name, member_id, member_name, entity_name, entity_id,
                related_entity_name, related_entity_id, process_status, amount,
                provider_status, provider_message, internal_message
           FROM job_run_report_rows WHERE job_run_log_id = ? ORDER BY id`,
        [match[1]],
      );
      res.json({
        run,
        amount: systemJobOf(run.job)?.diagnostics?.amount ?? null,
        rows: (rows as Record<string, unknown>[]).map((r) => ({
          ...r,
          amount: r.amount === null || r.amount === undefined ? null : Number(r.amount),
        })),
      });
    } catch (err) { next(err); }
  },
);
