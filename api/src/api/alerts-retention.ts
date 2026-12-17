import { Router, Request, Response } from 'express';
import { db } from '../infra/db';
import { JobReport, finishJobRun, startJobRun } from '../infra/job-run-log';
import { buildOutcomeMetrics } from '../domain/jobRuns';
import { jobRunOptionsFromHeaders, type JobRunOptions } from '../domain/jobDiagnostics';
import {
  ALERT_RETENTION_BATCH_SIZE,
  ALERT_RETENTION_CUTOFF_SQL,
  ALERT_RETENTION_DAYS,
  DELETE_EXPIRED_ALERTS_SQL,
  alertReportTitle,
} from '../domain/alertsRetention';

/**
 * #3804: the weekly (#4569) retention cleanup of members' alerts (`alerts_retention_cleanup`).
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

/**
 * #3804: the run's standard metrics, with the Alert as the unit. Every alert the run
 * selects is deleted, so `deleted` is the only outcome an alert can have here: a batch
 * statement that fails deletes none of its rows and cannot name them, so it is the run's
 * error (a `failed` run), never an alert counted as `failed`. Skip notices are not alerts
 * and are not counted.
 */
export function alertsRetentionMetrics(alertsDeleted: number) {
  return buildOutcomeMetrics({ deleted: alertsDeleted });
}

/** The alerts deleted so far by a run, readable after it throws. */
export interface AlertsRetentionProgress {
  alertsDeleted: number;
}

/** Deletes every expired alert in batches and the past skip-dedupe rows; answers the counts. */
export async function cleanupExpiredAlerts(
  progress: AlertsRetentionProgress = { alertsDeleted: 0 },
): Promise<AlertsRetentionResult> {
  // One cutoff for the whole run, from the database clock (UTC).
  const { rows } = await db.query<{ cutoff: Date }>(`SELECT ${ALERT_RETENTION_CUTOFF_SQL} AS cutoff`);
  const cutoff = rows[0].cutoff;

  let alertsDeleted = 0;
  let batches = 0;
  for (;;) {
    const { rowCount } = await db.query(DELETE_EXPIRED_ALERTS_SQL, [cutoff]);
    if (rowCount > 0) batches += 1;
    alertsDeleted += rowCount;
    progress.alertsDeleted = alertsDeleted;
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

  const options = jobRunOptionsFromHeaders(req.headers as Record<string, unknown>);
  if (options.mode) return diagnosticRun(req, res, options);

  const jobRunId = await startJobRun('alerts_retention_cleanup');
  const progress: AlertsRetentionProgress = { alertsDeleted: 0 };
  try {
    const result = await cleanupExpiredAlerts(progress);
    const metrics = alertsRetentionMetrics(result.alerts_deleted);
    req.log.info(result, 'alerts retention cleanup: expired alerts deleted');
    await finishJobRun(jobRunId, 'completed', { httpStatus: 200, details: { ...result, metrics } });
    res.json(result);
  } catch (err) {
    // The batches committed before the failure stay deleted: the failed run says how many.
    await finishJobRun(jobRunId, 'failed', {
      httpStatus: 500,
      error: err,
      details: { alerts_deleted: progress.alertsDeleted, metrics: alertsRetentionMetrics(progress.alertsDeleted) },
    });
    req.log.error({ err: (err as Error).message, alerts_deleted: progress.alertsDeleted }, 'alerts retention cleanup failed');
    res.status(500).json({ error: 'Internal server error' });
  }
});

interface AlertCandidate {
  id: number;
  gym_id: string;
  gym_name: string | null;
  member_id: number;
  member_name: string | null;
  type: string;
  payload: unknown;
  entity_type: string | null;
  entity_id: number | null;
  created_at: unknown;
}

interface SkipNoticeCandidate {
  id: number;
  gym_id: string;
  gym_name: string | null;
  member_id: number;
  member_name: string | null;
  slot_key: string;
  skip_date: unknown;
}

function isoDate(value: unknown): string {
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return String(value ?? '').slice(0, 10);
}

/**
 * #3808 stage 8: the Debug / Sandbox run of the Alerts Retention job. It selects exactly what
 * the ordinary run deletes — every alert created before the run's one cutoff, and every
 * recurring-booking skip notice whose date has passed — narrowed to the gym scope in the
 * query, and writes one report row per record: Processed, since every selected record is
 * (or would be) deleted.
 *
 * Debug deletes in the same batches as the ordinary run, each batch in one short transaction
 * that locks the rows it read and deletes exactly those (still past the cutoff), so the report
 * names what was deleted. Sandbox reads the same rows with the same predicates, a keyset page
 * at a time, and has no write path at all.
 */
async function diagnosticRun(req: Request, res: Response, options: JobRunOptions): Promise<void> {
  const sandbox = options.mode === 'sandbox';
  const jobRunId = await startJobRun('alerts_retention_cleanup', options);
  const report = new JobReport(jobRunId);
  let alertsDeleted = 0;
  try {
    const { rows: cutoffRows } = await db.query<{ cutoff: Date }>(`SELECT ${ALERT_RETENTION_CUTOFF_SQL} AS cutoff`);
    const cutoff = cutoffRows[0].cutoff;
    const scope = options.gymId ? 'AND mn.gym_id = ?' : '';
    const scopeParams = options.gymId ? [options.gymId] : [];

    let batches = 0;
    let lastId = 0;
    for (;;) {
      const select = `SELECT mn.id, mn.gym_id, g.name AS gym_name, mn.member_id, m.name AS member_name,
                             mn.type, mn.payload, mn.entity_type, mn.entity_id, mn.created_at
                        FROM member_notifications mn
                        JOIN gyms g ON g.id = mn.gym_id
                        LEFT JOIN members m ON m.id = mn.member_id
                       WHERE mn.created_at < ? AND mn.id > ? ${scope}
                       ORDER BY mn.id
                       LIMIT ${ALERT_RETENTION_BATCH_SIZE}`;
      const params = [cutoff, lastId, ...scopeParams];
      let batch: AlertCandidate[];
      if (sandbox) {
        batch = (await db.query<AlertCandidate>(select, params)).rows;
      } else {
        batch = await db.transaction(async (tx) => {
          const { rows } = await tx.query<AlertCandidate>(`${select} FOR UPDATE OF mn`, params);
          if (rows.length > 0) {
            await tx.query(
              `DELETE FROM member_notifications WHERE created_at < ? AND id IN (${rows.map(() => '?').join(', ')})`,
              [cutoff, ...rows.map((r) => r.id)],
            );
          }
          return rows;
        });
      }
      if (batch.length > 0) batches += 1;
      for (const a of batch) {
        alertsDeleted += 1;
        await report.add({
          gym_id: a.gym_id,
          gym_name: a.gym_name,
          member_id: a.member_id,
          member_name: a.member_name,
          entity_name: alertReportTitle(a.type, a.payload),
          entity_id: a.id,
          related_entity_name: a.entity_type,
          related_entity_id: a.entity_id,
          process_status: 'processed',
          amount: null,
          provider_status: null,
          provider_message: null,
          internal_message: `${sandbox ? 'Would delete' : 'Deleted'}: sent ${isoDate(a.created_at)}, `
            + `older than ${ALERT_RETENTION_DAYS} days (type ${a.type})`,
        });
      }
      if (batch.length < ALERT_RETENTION_BATCH_SIZE) break;
      lastId = Number(batch[batch.length - 1].id);
    }

    const noticeScope = options.gymId ? 'AND n.gym_id = ?' : '';
    const noticeSelect = `SELECT n.id, n.gym_id, g.name AS gym_name, n.member_id, m.name AS member_name,
                                 n.slot_key, n.skip_date
                            FROM recurring_booking_skip_notices n
                            JOIN gyms g ON g.id = n.gym_id
                            LEFT JOIN members m ON m.id = n.member_id
                           WHERE n.skip_date < UTC_DATE() ${noticeScope}
                           ORDER BY n.id`;
    let notices: SkipNoticeCandidate[];
    if (sandbox) {
      notices = (await db.query<SkipNoticeCandidate>(noticeSelect, scopeParams)).rows;
    } else {
      notices = await db.transaction(async (tx) => {
        const { rows } = await tx.query<SkipNoticeCandidate>(`${noticeSelect} FOR UPDATE OF n`, scopeParams);
        if (rows.length > 0) {
          await tx.query(
            `DELETE FROM recurring_booking_skip_notices
              WHERE skip_date < UTC_DATE() AND id IN (${rows.map(() => '?').join(', ')})`,
            rows.map((r) => r.id),
          );
        }
        return rows;
      });
    }
    for (const n of notices) {
      await report.add({
        gym_id: n.gym_id,
        gym_name: n.gym_name,
        member_id: n.member_id,
        member_name: n.member_name,
        entity_name: `Recurring booking skip notice ${isoDate(n.skip_date)}`,
        entity_id: n.id,
        related_entity_name: n.slot_key,
        related_entity_id: null,
        process_status: 'processed',
        amount: null,
        provider_status: null,
        provider_message: null,
        internal_message: `${sandbox ? 'Would delete' : 'Deleted'}: skipped date ${isoDate(n.skip_date)} has passed`,
      });
    }
    await report.flush();

    const result: AlertsRetentionResult = {
      cutoff: cutoff instanceof Date ? cutoff.toISOString() : String(cutoff),
      retention_days: ALERT_RETENTION_DAYS,
      alerts_deleted: alertsDeleted,
      batches,
      skip_notices_deleted: notices.length,
    };
    const metrics = alertsRetentionMetrics(alertsDeleted);
    await finishJobRun(jobRunId, 'completed', { httpStatus: 200, details: { ...result, metrics } });
    req.log.info({ ...result, mode: options.mode, gym: options.gymId }, 'alerts retention diagnostic run');
    res.json({ ...result, mode: options.mode });
  } catch (err) {
    await report.flush();
    await finishJobRun(jobRunId, 'failed', {
      httpStatus: 500,
      error: err,
      details: { alerts_deleted: alertsDeleted, metrics: alertsRetentionMetrics(alertsDeleted) },
    });
    req.log.error({ err: (err as Error).message }, 'alerts retention diagnostic run failed');
    res.status(500).json({ error: 'Internal server error' });
  }
}
