import { Router, Request, Response } from 'express';
import { db } from '../infra/db';
import { finishJobRun, startJobRun } from '../infra/job-run-log';
import { buildJobMetrics } from '../domain/jobRuns';
import {
  ALERT_RETENTION_BATCH_SIZE,
  ALERT_RETENTION_CUTOFF_SQL,
  ALERT_RETENTION_DAYS,
  DELETE_EXPIRED_ALERTS_SQL,
} from '../domain/alertsRetention';

/**
 * #3804: the daily retention cleanup of members' alerts (`alerts_retention_cleanup`).
 *
 * The shape of every other system job: system-wide, mounted outside
 * `tenantContext` behind the internal-run limiter, authenticated by
 * `INTERNAL_JOBS_SECRET`, fired by its own workflow
 * (`.github/workflows/alerts-retention-cleanup.yml`) through the admin relay,
 * startable from Cordel → Jobs (`SYSTEM_JOBS`), with its history in `job_run_log`.
 *
 * It permanently deletes every `member_notifications` row older than
 * `ALERT_RETENTION_DAYS` (read or not, any type), in batches, and prunes the
 * recurring-booking skip dedupe rows whose date has passed. Nothing references an
 * alert row, so nothing else moves. No run-log claim: each statement deletes only
 * rows still matching, so a retry or an overlapping run deletes nothing twice, and
 * the workflow's concurrency group keeps scheduled runs from overlapping anyway.
 */
export const alertsRetentionRouter = Router();

function checkInternalSecret(req: Request, res: Response): boolean {
  const secret = req.headers['x-internal-secret'];
  const expected = process.env.INTERNAL_JOBS_SECRET;
  if (!expected || secret !== expected) {
    res.status(401).json({ error: 'Unauthorized' });
    return false;
  }
  return true;
}

export interface AlertsRetentionResult {
  /** The UTC instant alerts created before were deleted (ISO 8601). */
  cutoff: string;
  retention_days: number;
  alerts_deleted: number;
  batches: number;
  skip_notices_deleted: number;
}

/** Deletes every expired alert in batches and the past skip-dedupe rows; answers the counts. */
export async function cleanupExpiredAlerts(): Promise<AlertsRetentionResult> {
  // One cutoff for the whole run, from the database clock (UTC).
  const { rows } = await db.query<{ cutoff: Date }>(`SELECT ${ALERT_RETENTION_CUTOFF_SQL} AS cutoff`);
  const cutoff = rows[0].cutoff;

  let alertsDeleted = 0;
  let batches = 0;
  for (;;) {
    const { rowCount } = await db.query(DELETE_EXPIRED_ALERTS_SQL, [cutoff]);
    if (rowCount > 0) batches += 1;
    alertsDeleted += rowCount;
    if (rowCount < ALERT_RETENTION_BATCH_SIZE) break;
  }

  // A skipped date no run re-examines any more needs no dedupe (#3804, migration 525).
  const { rowCount: skipNoticesDeleted } = await db.query(
    'DELETE FROM recurring_booking_skip_notices WHERE skip_date < UTC_DATE()',
  );

  return {
    cutoff: cutoff instanceof Date ? cutoff.toISOString() : String(cutoff),
    retention_days: ALERT_RETENTION_DAYS,
    alerts_deleted: alertsDeleted,
    batches,
    skip_notices_deleted: skipNoticesDeleted,
  };
}

/**
 * POST /alerts-retention/run
 * Auth: X-Internal-Secret header (INTERNAL_JOBS_SECRET env var).
 * Answers `{ cutoff, retention_days, alerts_deleted, batches, skip_notices_deleted }`;
 * a failure is a 500 and a `failed` row in `job_run_log`.
 */
alertsRetentionRouter.post('/run', async (req: Request, res: Response) => {
  if (!checkInternalSecret(req, res)) return;

  const jobRunId = await startJobRun('alerts_retention_cleanup');
  try {
    const result = await cleanupExpiredAlerts();
    const metrics = buildJobMetrics(result.alerts_deleted);
    req.log.info(result, 'alerts retention cleanup: expired alerts deleted');
    await finishJobRun(jobRunId, 'completed', { httpStatus: 200, details: { ...result, metrics } });
    res.json(result);
  } catch (err) {
    await finishJobRun(jobRunId, 'failed', { httpStatus: 500, error: err });
    req.log.error({ err: (err as Error).message }, 'alerts retention cleanup failed');
    res.status(500).json({ error: 'Internal server error' });
  }
});
