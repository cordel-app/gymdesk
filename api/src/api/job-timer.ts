/**
 * The API's own clock for every system job except the ones that charge (`timedJobs()`).
 *
 * GitHub's scheduler fires a 15-minute workflow a handful of times a day and a daily one hours
 * late (`docs/decisions.md` #15). The workflows stay as a second trigger and as the alarm when
 * the API does not answer; every timed job may run twice.
 *
 * Every minute, each job whose time has come (`domain/jobDelay.ts`) is started through its own
 * internal route, as Cordel → Jobs does. What already ran is read from the job's history,
 * whoever started it, so an API that was down catches up on its first tick and nothing is kept
 * in memory across restarts. The check and the run share one database lock, so several API
 * processes start a job once between them.
 */
import type { Application } from 'express';
import { db } from '../infra/db';
import { logger } from '../lib/logger';
import { dueWindowStart, isDue, jobTiming } from '../domain/jobDelay';
import { JOB_RUN_SOURCES, utcIso } from '../domain/jobRuns';
import { timedJobs, type SystemJob } from '../domain/systemJobs';
import { callJobRoute, isManualRunInFlight } from './system-job-trigger';

const TICK_MS = 60_000;

const sqlUtc = (at: number) => new Date(at).toISOString().slice(0, 19).replace('T', ' ');

/** Whether the job's time has come and no ordinary run has taken it, on the database's clock. */
async function isJobDue(job: SystemJob): Promise<boolean> {
  const timing = jobTiming(job);
  if (!timing) return false;
  const { rows: [clock] } = await db.query<{ now: unknown }>('SELECT UTC_TIMESTAMP() AS now');
  const now = Date.parse(utcIso(clock.now)!);
  const table = JOB_RUN_SOURCES[job.job];
  // Only `job_run_log` holds several jobs, and Debug / Sandbox runs.
  const own = table === 'job_run_log' ? 'job = ? AND run_mode IS NULL AND ' : '';
  const { rows } = await db.query<{ started_at: unknown }>(
    `SELECT started_at FROM ${table} WHERE ${own}started_at >= ? AND started_at <= ? ORDER BY started_at`,
    [...(own ? [job.job] : []), sqlUtc(dueWindowStart(timing, now)), sqlUtc(now)],
  );
  return isDue(timing, rows.map((r) => Date.parse(utcIso(r.started_at)!)), now);
}

/** Starts the job if it is due and nobody else is on it. */
async function runIfDue(app: Application, job: SystemJob, secret: string): Promise<void> {
  if (isManualRunInFlight(job.job)) return;
  await db.withNamedLock(`job-timer:${job.job}`, 0, async () => {
    if (!(await isJobDue(job))) return;
    const { status } = await callJobRoute(app, job, secret, { trigger: 'timer' });
    if (status !== 200) logger.error({ job: job.job, status }, 'job timer: the run failed');
  });
}

/** One pass over the timed jobs, one after another so they never crowd the connection pool. */
export async function jobTimerTick(app: Application): Promise<void> {
  for (const job of timedJobs()) {
    const secret = process.env[job.secretEnv];
    if (!secret) continue;
    try {
      await runIfDue(app, job, secret);
    } catch (err) {
      logger.error({ job: job.job, err: (err as Error).message }, 'job timer: could not run the job');
    }
  }
}

/** Starts the clock. A tick that is still working when the next one comes is left to finish. */
export function startJobTimer(app: Application): NodeJS.Timeout {
  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try { await jobTimerTick(app); } finally { busy = false; }
  };
  void tick();
  return setInterval(() => void tick(), TICK_MS);
}
