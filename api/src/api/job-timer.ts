/**
 * The API's own clock for the jobs that run every 15 minutes (`timedJobs()`): the 2-hour
 * reminders, the pending payments and the started sessions.
 *
 * GitHub's scheduler fires such a workflow a handful of times a day, hours apart, which is
 * enough for a daily job and not for these (`docs/decisions.md` #15). Their workflows stay as a
 * second trigger and as the alarm when the API does not answer.
 *
 * Every minute, each job whose last run started an interval ago is started through its own
 * internal route, as Cordel → Jobs does. "Last run" is read from `job_run_log`, whoever started
 * it, so an API that was down catches up on its first tick and nothing is kept in memory across
 * restarts. The check and the run share one database lock, so several API processes start a job
 * once between them.
 */
import type { Application } from 'express';
import { db } from '../infra/db';
import { logger } from '../lib/logger';
import { isJobDue, timedJobs, type SystemJob } from '../domain/systemJobs';
import { callJobRoute, isManualRunInFlight } from './system-job-trigger';

const TICK_MS = 60_000;

/** Seconds since the job's last ordinary run started; null when it never ran. */
async function secondsSinceLastRun(job: string): Promise<number | null> {
  const { rows } = await db.query<{ age: number | string | null }>(
    `SELECT TIMESTAMPDIFF(SECOND, MAX(started_at), UTC_TIMESTAMP()) AS age
       FROM job_run_log WHERE job = ? AND run_mode IS NULL`,
    [job],
  );
  return rows[0]?.age == null ? null : Number(rows[0].age);
}

/** Starts the job if it is due and nobody else is on it. */
async function runIfDue(app: Application, job: SystemJob, secret: string): Promise<void> {
  if (isManualRunInFlight(job.job)) return;
  await db.withNamedLock(`job-timer:${job.job}`, 0, async () => {
    if (!isJobDue(await secondsSinceLastRun(job.job))) return;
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
