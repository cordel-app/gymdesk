/**
 * #1996 stage 1: one history row per invocation of the system jobs that have no
 * run log of their own (`billing_run_log` / `recurring_booking_run_log` cover
 * the two nightly runs).
 *
 * `startJobRun()` writes the `in_progress` row before the work, `finishJobRun()`
 * closes it on every exit path. Neither ever throws: a failure to write the log
 * must not change what the job answers nor hide the job's own error.
 * `details` is the job's counters only — never a request body, header or secret.
 */

import { db } from './db';
import {
  boundReportRow, type JobReportRow, type JobRunOptions,
} from '../domain/jobDiagnostics';

export const JOB_NAMES = [
  // #3808 stage 5: only a Debug / Sandbox run is written here; the scheduled run keeps
  // `recurring_booking_run_log`.
  'recurring_bookings',
  // #3808 stage 9: only a Debug / Sandbox run is written here; the scheduled run keeps
  // `billing_run_log`.
  'billing_run',
  'billing_cleanup',
  'promotion_lifecycle',
  'plan_allowance_renewals',
  'booking_reminders',
  'assignment_lifecycle',
  'billing_window_maintenance',
  'alerts_retention_cleanup',
  'payment_transaction_reconcile',
  'calendar_event_cleanup',
  'verifactu_submission',
  'service_reservation_conversion',
  'personal_data_retention',
  'recurring_expense_generation',
] as const;
export type JobName = (typeof JOB_NAMES)[number];

export type JobRunStatus = 'in_progress' | 'completed' | 'failed' | 'skipped';

const ERROR_SUMMARY_MAX = 255;

/** A short message that is safe to store and show: single line, no stack, bounded. */
export function safeErrorSummary(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  return raw.replace(/\s+/g, ' ').trim().slice(0, ERROR_SUMMARY_MAX);
}

/**
 * Writes the `in_progress` row. #3808: a diagnostic run also records its mode and gym scope
 * (the gym's name as it is now, a snapshot); an ordinary run leaves all three NULL.
 */
export async function startJobRun(job: JobName, options?: JobRunOptions): Promise<number | null> {
  try {
    const mode = options?.mode ?? null;
    const gymId = mode ? options?.gymId ?? null : null;
    const { insertId } = await db.query(
      `INSERT INTO job_run_log (job, status, run_mode, gym_scope_id, gym_scope_name, started_at)
       VALUES (?, 'in_progress', ?, ?, (SELECT name FROM gyms WHERE id = ?), UTC_TIMESTAMP())`,
      [job, mode, gymId, gymId],
    );
    return insertId;
  } catch {
    return null;
  }
}

/** How many rows a report holds in memory before it writes them (#3808). */
export const REPORT_BATCH_SIZE = 200;

/**
 * #3808: the per-entity report of one diagnostic run. Rows are buffered and written in
 * batches of `REPORT_BATCH_SIZE` through the pool — never inside the job's own transaction,
 * so a Sandbox rollback keeps them and a run that fails part way keeps every batch already
 * written once `flush()` runs from its `catch`. Memory is bounded by one batch. Like the run
 * log, a failed write never changes what the job answers.
 */
export class JobReport {
  private buffer: JobReportRow[] = [];
  private written = 0;

  constructor(private readonly runId: number | null) {}

  /** Rows written so far. */
  get count(): number {
    return this.written;
  }

  async add(row: JobReportRow): Promise<void> {
    this.buffer.push(boundReportRow(row));
    if (this.buffer.length >= REPORT_BATCH_SIZE) await this.flush();
  }

  async flush(): Promise<void> {
    const rows = this.buffer;
    this.buffer = [];
    if (this.runId == null || rows.length === 0) return;
    const placeholders = rows.map(() => '(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').join(', ');
    const params = rows.flatMap((r) => [
      this.runId, r.gym_id, r.gym_name, r.member_id, r.member_name, r.entity_name, r.entity_id,
      r.related_entity_name, r.related_entity_id, r.process_status, r.amount,
      r.provider_status, r.provider_message, r.internal_message,
    ]);
    try {
      await db.query(
        `INSERT INTO job_run_report_rows
           (job_run_log_id, gym_id, gym_name, member_id, member_name, entity_name, entity_id,
            related_entity_name, related_entity_id, process_status, amount,
            provider_status, provider_message, internal_message)
         VALUES ${placeholders}`,
        params,
      );
      this.written += rows.length;
    } catch (err) {
      // The job's own outcome wins over a report write that failed; say so, never silently.
      console.error(`job run ${this.runId}: ${rows.length} report rows could not be written: ${safeErrorSummary(err)}`);
    }
  }
}

export async function finishJobRun(
  runId: number | null,
  status: Exclude<JobRunStatus, 'in_progress'>,
  opts: { httpStatus?: number; details?: Record<string, unknown> | null; error?: unknown } = {},
): Promise<void> {
  if (runId == null) return;
  try {
    await db.query(
      `UPDATE job_run_log
          SET status = ?, finished_at = UTC_TIMESTAMP(), http_status = ?, details = ?, error_summary = ?
        WHERE id = ?`,
      [
        status,
        opts.httpStatus ?? null,
        opts.details ? JSON.stringify(opts.details) : null,
        opts.error === undefined ? null : safeErrorSummary(opts.error),
        runId,
      ],
    );
  } catch {
    // The job's own outcome wins over a log write that failed.
  }
}
