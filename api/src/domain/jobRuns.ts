import { billingRunLogMetrics } from './billingRunMetrics';

/**
 * #1996 stage 2: the normalized shape of one system-job execution, and the
 * judgement of the read API's filters.
 *
 * Three stores hold a job's history: `billing_run_log` (`/billing/run`),
 * `recurring_booking_run_log` (`/recurring-bookings/run`) and `job_run_log`
 * (the four jobs of stage 1). `GET /platform/job-runs` reads all three and
 * answers one shape, so this module is the one place that says which jobs
 * exist, which statuses a run can have and how a filter value is judged.
 *
 * `details` is each source's own counters, unchanged. `http_status` is the
 * status the endpoint answered with and is never an exit code; `job_run_log`
 * and, since #4521, `recurring_booking_run_log` store one; `billing_run_log`
 * reports `null`.
 */

export const JOB_RUN_JOBS = [
  'billing_run',
  'recurring_bookings',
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
export type JobRunJob = (typeof JOB_RUN_JOBS)[number];

export const JOB_RUN_STATUSES = ['in_progress', 'completed', 'failed', 'skipped'] as const;
export type JobRunStatusValue = (typeof JOB_RUN_STATUSES)[number];

/** Which table a job's history lives in. */
export const JOB_RUN_SOURCES = {
  billing_run: 'billing_run_log',
  recurring_bookings: 'recurring_booking_run_log',
  billing_cleanup: 'job_run_log',
  promotion_lifecycle: 'job_run_log',
  plan_allowance_renewals: 'job_run_log',
  booking_reminders: 'job_run_log',
  assignment_lifecycle: 'job_run_log',
  billing_window_maintenance: 'job_run_log',
  alerts_retention_cleanup: 'job_run_log',
  payment_transaction_reconcile: 'job_run_log',
  calendar_event_cleanup: 'job_run_log',
  verifactu_submission: 'job_run_log',
  service_reservation_conversion: 'job_run_log',
  personal_data_retention: 'job_run_log',
  recurring_expense_generation: 'job_run_log',
} as const satisfies Record<JobRunJob, string>;

export const JOB_RUN_RESULTS = ['success', 'warning', 'error'] as const;
export type JobRunResult = (typeof JOB_RUN_RESULTS)[number];

/** Why a run is a Warning; a locale key suffix in the Admin app. */
export type JobRunIssue = 'failed_records' | 'partial_failures' | 'capped';

export interface JobRun {
  /** Unique across sources: `<source table>:<row id>`. */
  id: string;
  job: JobRunJob;
  status: JobRunStatusValue;
  /** UTC, ISO 8601. */
  started_at: string;
  /** UTC, ISO 8601; `null` while the run is in progress. */
  finished_at: string | null;
  /** Derived from the two timestamps; `null` while in progress. */
  duration_seconds: number | null;
  /** The status the endpoint answered with. Not an exit code. */
  http_status: number | null;
  /** A short, safe message for a failed run. */
  error_summary: string | null;
  /** The source's own counters, as stored. */
  details: Record<string, unknown>;
  /**
   * The outcome, derived from `status` and the stored counters (never from log text).
   * `null` when it cannot be told: a run still in progress, one skipped, or a completed
   * run that stored no counters (history written before they were kept).
   */
  result: JobRunResult | null;
  /** What made a Warning one; empty for any other result. */
  issues: JobRunIssue[];
  /** The standard outcome counters (#3804); `null` when the run stored nothing to count from. */
  metrics: JobMetrics | null;
  /** #3808: `debug` | `sandbox` for a diagnostic run, `null` for an ordinary one. */
  mode: 'debug' | 'sandbox' | null;
  /**
   * #3808: the gym a diagnostic run was limited to (`null` = all gyms); the name is the one
   * the gym had when the run started. Always `null` for an ordinary run.
   */
  gym_scope: { id: string; name: string | null } | null;
  /** #3808: whether `GET …/runs/:id/report` answers for this run. */
  report_available: boolean;
  /**
   * When this run was due (UTC, ISO 8601) and how many minutes late it started
   * (`domain/jobDelay.ts`); both `null` when it cannot be told or for a diagnostic run.
   */
  expected_at: string | null;
  delay_minutes: number | null;
}

/** A job that should already have started and has not. Computed on reading, never stored. */
export interface OverdueJob {
  job: JobRunJob;
  expected_at: string;
  delay_minutes: number;
}

/**
 * #3009, #3804: the standard outcome counters every job reports, each counting the job's own
 * unit (a Billing Event, an Alert, …). A record is *considered* when it matches the job's own
 * selection and is counted once, in exactly one outcome, so
 * `processed = created + updated + skipped + failed + deleted` always holds; `skipped` is a
 * record considered and not changed, `failed` one whose change was attempted and failed.
 */
export interface JobMetrics {
  processed: number;
  created: number;
  updated: number;
  skipped: number;
  failed: number;
  deleted: number;
}

/** The five outcomes; `processed` is always their sum, never stored on its own. */
export const JOB_METRIC_OUTCOMES = ['created', 'updated', 'skipped', 'failed', 'deleted'] as const;
export type JobMetricOutcome = (typeof JOB_METRIC_OUTCOMES)[number];

function count(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : null;
}

/** Builds the metrics a job stores under `details.metrics` from its outcome counts; an omitted outcome is 0. */
export function buildOutcomeMetrics(outcomes: Partial<Record<JobMetricOutcome, number>>): JobMetrics {
  const m = { processed: 0, created: 0, updated: 0, skipped: 0, failed: 0, deleted: 0 };
  for (const k of JOB_METRIC_OUTCOMES) {
    m[k] = Math.max(0, Math.floor(outcomes[k] ?? 0));
    m.processed += m[k];
  }
  return m;
}

/** The metrics of a job whose outcomes are updated and skipped (#3009); `processed` is derived, never passed. */
export function buildJobMetrics(updated: number, skipped = 0): JobMetrics {
  return buildOutcomeMetrics({ updated, skipped });
}

/** Sums metrics of several categories of one job into its aggregate. */
export function sumJobMetrics(parts: JobMetrics[]): JobMetrics {
  const totals: Partial<Record<JobMetricOutcome, number>> = {};
  for (const k of JOB_METRIC_OUTCOMES) totals[k] = parts.reduce((a, m) => a + m[k], 0);
  return buildOutcomeMetrics(totals);
}

/**
 * The metrics of one run: the job's own stored `metrics`, or for the two nightly logs the
 * counters their tables keep (a record that failed is not updated, so it reads as skipped).
 * A stored outcome a run wrote before it was kept (`created`, `failed`, `deleted` before
 * #3804) reads as 0; the stored `processed` must still equal the sum of the outcomes.
 * `null` when the run stored nothing to count from — never an estimate.
 */
export function jobRunMetrics(
  job: string,
  details: Record<string, unknown>,
): JobMetrics | null {
  const stored = details.metrics as Record<string, unknown> | undefined;
  if (stored && typeof stored === 'object') {
    const processed = count(stored.processed);
    if (processed === null || count(stored.updated) === null || count(stored.skipped) === null) return null;
    const outcomes: Partial<Record<JobMetricOutcome, number>> = {};
    for (const k of JOB_METRIC_OUTCOMES) {
      if (stored[k] === undefined) continue;
      const n = count(stored[k]);
      if (n === null) return null;
      outcomes[k] = n;
    }
    const metrics = buildOutcomeMetrics(outcomes);
    return metrics.processed === processed ? metrics : null;
  }
  const processed = count(details.processed);
  if (processed === null) return null;
  // #4522: the billing run's standard outcomes, a failed Billing Event counted as `failed`.
  if (job === 'billing_run') return billingRunLogMetrics(details);
  let updated: number | null = null;
  if (job === 'recurring_bookings') {
    // #4521: a run since migration 575 stores `updated`, and every counter counts booking
    // occurrences, so they are the outcomes themselves and must add up to `processed`. An
    // older row counted Members in `processed` and occurrences in the rest: two units that
    // cannot be reconciled, so it reports no metrics rather than a derived estimate.
    if (count(details.updated) === null) return null;
    const outcomes = {
      created: count(details.created), updated: count(details.updated),
      skipped: count(details.skipped), failed: count(details.failed),
    };
    if (Object.values(outcomes).some((n) => n === null)) return null;
    const metrics = buildOutcomeMetrics(outcomes as Record<'created' | 'updated' | 'skipped' | 'failed', number>);
    return metrics.processed === processed ? metrics : null;
  }
  if (updated === null || updated > processed) return null;
  return buildJobMetrics(updated, processed - updated);
}

export const DEFAULT_JOB_RUN_LIMIT = 25;
export const MAX_JOB_RUN_LIMIT = 100;

export interface JobRunFilter {
  job: JobRunJob | null;
  status: JobRunStatusValue | null;
  /** `YYYY-MM-DD 00:00:00`, UTC, inclusive. */
  from: string | null;
  /** `YYYY-MM-DD 23:59:59`, UTC, inclusive. */
  to: string | null;
  limit: number;
  offset: number;
}

export type JobRunFilterResult =
  | { ok: true; filter: JobRunFilter }
  | { ok: false; error: string };

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

function isRealDate(value: string): boolean {
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

function one(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return null;
  return typeof value === 'string' ? value : String(value);
}

function intParam(value: unknown, name: string, min: number, max: number, fallback: number):
  { ok: true; value: number } | { ok: false; error: string } {
  const raw = one(value);
  if (raw === null) return { ok: true, value: fallback };
  if (!/^\d+$/.test(raw)) return { ok: false, error: `${name} must be an integer` };
  const n = Number(raw);
  if (n < min || n > max) return { ok: false, error: `${name} must be between ${min} and ${max}` };
  return { ok: true, value: n };
}

/** An unknown value is a 400, never ignored: a mistyped filter must not widen the list. */
export function parseJobRunFilter(query: Record<string, unknown>): JobRunFilterResult {
  const job = one(query.job);
  if (job !== null && !(JOB_RUN_JOBS as readonly string[]).includes(job)) {
    return { ok: false, error: `job must be one of: ${JOB_RUN_JOBS.join(', ')}` };
  }
  const status = one(query.status);
  if (status !== null && !(JOB_RUN_STATUSES as readonly string[]).includes(status)) {
    return { ok: false, error: `status must be one of: ${JOB_RUN_STATUSES.join(', ')}` };
  }
  const from = one(query.from);
  if (from !== null && !(DATE_ONLY.test(from) && isRealDate(from))) {
    return { ok: false, error: 'from must be a date (YYYY-MM-DD)' };
  }
  const to = one(query.to);
  if (to !== null && !(DATE_ONLY.test(to) && isRealDate(to))) {
    return { ok: false, error: 'to must be a date (YYYY-MM-DD)' };
  }
  if (from !== null && to !== null && from > to) {
    return { ok: false, error: 'from must not be after to' };
  }
  const limit = intParam(query.limit, 'limit', 1, MAX_JOB_RUN_LIMIT, DEFAULT_JOB_RUN_LIMIT);
  if (!limit.ok) return limit;
  const offset = intParam(query.offset, 'offset', 0, 1_000_000, 0);
  if (!offset.ok) return offset;
  return {
    ok: true,
    filter: {
      job: job as JobRunJob | null,
      status: status as JobRunStatusValue | null,
      from: from === null ? null : `${from} 00:00:00`,
      to: to === null ? null : `${to} 23:59:59`,
      limit: limit.value,
      offset: offset.value,
    },
  };
}

/** A DATETIME stored in UTC, as the driver returns it, to ISO 8601. */
export function utcIso(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
  const s = String(value);
  const d = new Date(/[zZ]|[+-]\d{2}:?\d{2}$/.test(s) ? s : `${s.replace(' ', 'T')}Z`);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function parseDetails(value: unknown): Record<string, unknown> {
  if (value === null || value === undefined) return {};
  try {
    const parsed = typeof value === 'string' ? JSON.parse(value) : value;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

export interface JobRunRow {
  source: string;
  source_id: number | string;
  job: string;
  status: string;
  started_at: unknown;
  finished_at: unknown;
  http_status: number | null;
  error_summary: string | null;
  details: unknown;
  run_mode?: string | null;
  gym_scope_id?: string | null;
  gym_scope_name?: string | null;
}

function positive(value: unknown): boolean {
  return typeof value === 'number' && value > 0;
}

/**
 * The result of a run. Success / Warning / Error are judged from the run's own
 * counters: a failed run is an Error; a completed one is a Warning when it reports
 * failed records (billing run, recurring bookings, or any job whose stored `metrics.failed` is
 * above 0, #3804), per-gym failures or a capped
 * batch (booking reminders), and a Success when it reports counters and none of
 * those. A completed run with no counters is not classified rather than invented.
 */
export function classifyJobRun(
  job: string,
  status: string,
  details: Record<string, unknown>,
): { result: JobRunResult | null; issues: JobRunIssue[] } {
  if (status === 'failed') return { result: 'error', issues: [] };
  if (status !== 'completed' || Object.keys(details).length === 0) return { result: null, issues: [] };
  const issues: JobRunIssue[] = [];
  const stored = details.metrics as Record<string, unknown> | undefined;
  if (((job === 'billing_run' || job === 'recurring_bookings') && positive(details.failed))
    || (stored && typeof stored === 'object' && positive(stored.failed))) {
    issues.push('failed_records');
  }
  if (job === 'booking_reminders') {
    if (Array.isArray(details.failures) && details.failures.length > 0) issues.push('partial_failures');
    if (details.capped === true) issues.push('capped');
  }
  // #4529: a pass that hit its per-run ceiling left reservations for the next one.
  if ((job === 'service_reservation_conversion' || job === 'personal_data_retention') && details.capped === true) issues.push('capped');
  return { result: issues.length > 0 ? 'warning' : 'success', issues };
}

/** One source row to the normalized run. Pure. */
export function normalizeJobRun(row: JobRunRow): JobRun {
  const started = utcIso(row.started_at) ?? '';
  const finished = utcIso(row.finished_at);
  const duration = started && finished
    ? Math.max(0, Math.round((Date.parse(finished) - Date.parse(started)) / 1000))
    : null;
  const details = parseDetails(row.details);
  const mode = row.run_mode === 'debug' || row.run_mode === 'sandbox' ? row.run_mode : null;
  return {
    id: `${row.source}:${row.source_id}`,
    job: row.job as JobRunJob,
    status: row.status as JobRunStatusValue,
    started_at: started,
    finished_at: finished,
    duration_seconds: duration,
    http_status: row.http_status === null || row.http_status === undefined ? null : Number(row.http_status),
    error_summary: row.error_summary ?? null,
    details,
    ...classifyJobRun(row.job, row.status, details),
    metrics: jobRunMetrics(row.job, details),
    mode,
    gym_scope: mode && row.gym_scope_id ? { id: String(row.gym_scope_id), name: row.gym_scope_name ?? null } : null,
    report_available: mode !== null,
    expected_at: null,
    delay_minutes: null,
  };
}
