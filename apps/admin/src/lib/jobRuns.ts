/**
 * #1996 stage 3 — the Cordel → Jobs page's decisions, kept out of the JSX so they are
 * assertable without a browser (`src/test/job-runs.test.ts`).
 *
 * What a run *is* — the jobs, the statuses, the filters — is the API's
 * (`api/src/domain/jobRuns.ts`, served by `GET /platform/job-runs`); this mirrors only
 * the shape the page reads and decides how it is *worded*. Every label is a locale key
 * the page resolves, and the dates a run is filtered by are UTC days like the API's.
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
export type JobRunStatus = (typeof JOB_RUN_STATUSES)[number];
/** The status shown for a job that has not started yet: not a run's, so not a filter either. */
export const OVERDUE_STATUS = 'overdue';

export const JOB_RUN_RESULTS = ['success', 'warning', 'error'] as const;
export type JobRunResult = (typeof JOB_RUN_RESULTS)[number];
export type JobRunIssue = 'failed_records' | 'partial_failures' | 'capped';

export interface JobRun {
  id: string;
  job: JobRunJob;
  status: JobRunStatus;
  started_at: string;
  finished_at: string | null;
  duration_seconds: number | null;
  http_status: number | null;
  error_summary: string | null;
  details: Record<string, unknown>;
  /** The API's derived outcome; `null` when it cannot be told (never invented here). */
  result?: JobRunResult | null;
  issues?: JobRunIssue[];
  /** #3009, #3804: `processed = created + updated + skipped + failed + deleted`; `null` when the run stored nothing to count from. */
  metrics?: JobMetrics | null;
  /** #3808: `debug` | `sandbox` for a diagnostic run; `null` / absent for an ordinary one. */
  mode?: 'debug' | 'sandbox' | null;
  /** #3808: the gym a diagnostic run was limited to; `null` = all gyms. */
  gym_scope?: { id: string; name: string | null } | null;
  /** #3808: whether this execution has a downloadable per-entity report. */
  report_available?: boolean;
  /** When the run was due, and how late it started; `null` when the API cannot tell. */
  expected_at?: string | null;
  delay_minutes?: number | null;
}

/** A job the API says should already have started and has not. */
export interface OverdueJob {
  job: JobRunJob;
  expected_at: string;
  delay_minutes: number;
}

export interface JobMetrics {
  processed: number;
  updated: number;
  skipped: number;
  /** #3804: the API always sends these three; optional only for a response from before them. */
  created?: number;
  failed?: number;
  deleted?: number;
}

export type JobMetricKey = 'processed' | 'created' | 'updated' | 'skipped' | 'failed' | 'deleted';

/**
 * #4534: the five standard outcome metrics, each its own column of Jobs and Log history, in
 * the standard order. Processed is their sum and is not a column (the expanded summary keeps it).
 */
export const JOB_RUN_METRIC_COLUMNS = ['created', 'updated', 'skipped', 'failed', 'deleted'] as const;
export type JobRunMetricColumn = (typeof JOB_RUN_METRIC_COLUMNS)[number];

/**
 * A metric cell: the run's count, `0` for a counter a response from before #3804 did not send,
 * and `null` (an em dash) where the run kept no metrics at all.
 */
export function metricCellValue(run: Pick<JobRun, 'metrics'> | null | undefined, key: JobRunMetricColumn): number | null {
  const m = run?.metrics;
  return m ? (m[key] ?? 0) : null;
}

/**
 * The summary shown at the top of an expanded run, in the standard order; `null` when there is
 * nothing to show. Processed, Updated and Skipped always show; Created, Failed and Deleted
 * (#3804) only when the run counted any, so a job whose unit never has that outcome is not
 * shown a 0 that reads like a claim about its own counters.
 */
export function metricsSummary(run: Pick<JobRun, 'metrics'>): Array<{ key: JobMetricKey; value: number }> | null {
  const m = run.metrics;
  if (!m) return null;
  const always: JobMetricKey[] = ['processed', 'updated', 'skipped'];
  const order: JobMetricKey[] = ['processed', 'created', 'updated', 'skipped', 'failed', 'deleted'];
  return order
    .map((key) => ({ key, value: m[key] ?? 0 }))
    .filter((e) => always.includes(e.key) || e.value > 0);
}

export interface JobRunsResponse {
  items: JobRun[];
  /** On the first page of a list that reaches today. */
  overdue?: OverdueJob[];
  total: number;
  limit: number;
  offset: number;
}

export interface JobRunFilters {
  job: JobRunJob | '';
  status: JobRunStatus | '';
  from: string;
  to: string;
}

export const JOB_RUNS_PAGE_SIZE = 25;
/** The default range is the last 7 UTC days, today included. */
export const DEFAULT_RANGE_DAYS = 7;

function utcDay(d: Date): string {
  return d.toISOString().slice(0, 10);
}

export function defaultJobRunFilters(now: Date = new Date()): JobRunFilters {
  const from = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - (DEFAULT_RANGE_DAYS - 1)));
  return { job: '', status: '', from: utcDay(from), to: utcDay(now) };
}

/** The query string for one page; an empty filter is left out, never sent blank. */
export function jobRunsQuery(filters: JobRunFilters, offset: number, limit = JOB_RUNS_PAGE_SIZE): string {
  const params = new URLSearchParams();
  if (filters.job) params.set('job', filters.job);
  if (filters.status) params.set('status', filters.status);
  if (filters.from) params.set('from', filters.from);
  if (filters.to) params.set('to', filters.to);
  params.set('limit', String(limit));
  params.set('offset', String(offset));
  return params.toString();
}

/** A range the API would refuse (`from` after `to`); the page says so instead of sending it. */
export function filtersError(filters: JobRunFilters): 'range' | null {
  return filters.from && filters.to && filters.from > filters.to ? 'range' : null;
}

export function jobLabelKey(job: string): string {
  return (JOB_RUN_JOBS as readonly string[]).includes(job) ? `job_${job}` : 'job_unknown';
}

export function statusLabelKey(status: string): string {
  if (status === OVERDUE_STATUS) return 'status_overdue';
  return (JOB_RUN_STATUSES as readonly string[]).includes(status) ? `status_${status}` : 'status_unknown';
}

export type StatusTone = 'ok' | 'bad' | 'neutral' | 'progress';

export function statusTone(status: string): StatusTone {
  if (status === 'completed') return 'ok';
  if (status === 'failed') return 'bad';
  if (status === 'in_progress') return 'progress';
  return 'neutral';
}

/** Locale key of a job's one-line purpose; an unknown job has none. */
export function jobDescriptionKey(job: string): string | null {
  return (JOB_RUN_JOBS as readonly string[]).includes(job) ? `job_desc_${job}` : null;
}

/** Locale key of the result chip; `null` renders no chip. */
export function resultLabelKey(result: string | null | undefined): string | null {
  return (JOB_RUN_RESULTS as readonly string[]).includes(result ?? '') ? `result_${result}` : null;
}

export function issueLabelKey(issue: string): string {
  return `issue_${issue}`;
}

/** Chip colours: the app's status greens, ambers and reds. */
export function resultChipColors(result: JobRunResult): { color: string; background: string } {
  if (result === 'success') return { color: '#067647', background: '#ecfdf3' };
  if (result === 'warning') return { color: '#93370d', background: '#fffaeb' };
  return { color: '#b42318', background: '#fef3f2' };
}

/** `1m 05s`; `null` (still running, or no finish time) reads as an em dash. */
export function formatDuration(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds) || seconds < 0) return '—';
  const s = Math.round(seconds);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const rest = s % 60;
  if (m < 60) return `${m}m ${String(rest).padStart(2, '0')}s`;
  const h = Math.floor(m / 60);
  return `${h}h ${String(m % 60).padStart(2, '0')}m`;
}

/** `408 min`; `null` (a run with no known due time) reads as an em dash. */
export function formatDelay(minutes: number | null | undefined): string {
  return typeof minutes === 'number' ? `${minutes} min` : '—';
}

/** Late enough to stand out: past the margin the API itself allows before calling a job overdue. */
export function isLate(minutes: number | null | undefined): boolean {
  return typeof minutes === 'number' && minutes > 5;
}

/**
 * The HTTP status the endpoint answered with. It is never an exit code, so it is only
 * ever shown under that name; the two nightly logs store none and read as an em dash.
 */
export function formatHttpStatus(status: number | null | undefined): string {
  return typeof status === 'number' ? String(status) : '—';
}

/** The source's own counters, in the order the source stored them. */
export function detailEntries(details: Record<string, unknown> | null | undefined): Array<{ key: string; value: string }> {
  if (!details || typeof details !== 'object') return [];
  return Object.entries(details)
    .filter(([k]) => k !== 'metrics')
    .filter(([, v]) => v !== null && v !== undefined && v !== '')
    .map(([key, v]) => ({ key, value: typeof v === 'object' ? JSON.stringify(v) : String(v) }));
}

export function pageCount(total: number, limit = JOB_RUNS_PAGE_SIZE): number {
  return Math.max(1, Math.ceil(total / limit));
}

// ─── #3171: optional detail columns and the Excel export ─────────────────────

/**
 * The default columns: always shown, in this order, never hidden by the selector (#4534):
 * when the run was due, Started At, how late that was and Duration, the lifecycle Status and the RetCode (the run's result)
 * as two columns, then one column per standard outcome metric.
 */
export const JOB_RUN_DEFAULT_COLUMNS = [
  'job', 'description', 'expected', 'date', 'delay', 'duration', 'status', 'result', ...JOB_RUN_METRIC_COLUMNS,
] as const;
export type JobRunDefaultColumn = (typeof JOB_RUN_DEFAULT_COLUMNS)[number];

/**
 * The optional detail columns, in the order they are offered and shown (after the
 * defaults). Each is a field the expanded run already shows: its source counters, the
 * HTTP status, the error summary and the warnings. Processed is never a column (#4534),
 * and Created, Skipped and Failed are default metric columns now.
 */
export const JOB_RUN_OPTIONAL_COLUMNS = [
  'succeeded', 'waived', 'notified', 'run_date', 'http_status', 'error_summary', 'warnings',
] as const;
export type JobRunOptionalColumn = (typeof JOB_RUN_OPTIONAL_COLUMNS)[number];
export type JobRunColumn = JobRunDefaultColumn | JobRunOptionalColumn;

/** Locale key of a column heading (`job_runs.col_<column>`), shared by the table and the export. */
export function jobRunColumnLabelKey(column: JobRunColumn): string {
  return `col_${column}`;
}

/** Where the page remembers the selection, per browser (a convenience, never shared state). */
export const JOB_RUN_COLUMNS_STORAGE_KEY = 'gd-job-runs-columns';

/** The stored selection read back: known columns only, in declaration order; garbage is none. */
export function parseStoredJobRunColumns(raw: string | null | undefined): JobRunOptionalColumn[] {
  if (!raw) return [];
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { return []; }
  if (!Array.isArray(parsed)) return [];
  return JOB_RUN_OPTIONAL_COLUMNS.filter((c) => parsed.includes(c));
}

/** Adds or hides one optional column, keeping the declaration order. */
export function toggleJobRunColumn(selected: readonly JobRunOptionalColumn[], column: JobRunOptionalColumn): JobRunOptionalColumn[] {
  const has = selected.includes(column);
  return JOB_RUN_OPTIONAL_COLUMNS.filter((c) => (c === column ? !has : selected.includes(c)));
}

/** Every visible column: the defaults, then the selected optional ones. */
export function visibleJobRunColumns(selected: readonly JobRunOptionalColumn[]): JobRunColumn[] {
  return [...JOB_RUN_DEFAULT_COLUMNS, ...JOB_RUN_OPTIONAL_COLUMNS.filter((c) => selected.includes(c))];
}

/** The minimum width the table scrolls at, so added columns never squeeze the defaults onto a second line. */
export function jobRunsMinWidth(selected: readonly JobRunOptionalColumn[]): number {
  return 1400 + selected.length * 110;
}

/** Numeric columns are right-aligned and compact. */
export function isNumericJobRunColumn(column: JobRunColumn): boolean {
  return (JOB_RUN_METRIC_COLUMNS as readonly string[]).includes(column)
    || ['succeeded', 'waived', 'notified', 'http_status'].includes(column);
}

function detailValue(value: unknown): string | number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') return value;
  return null;
}

/**
 * The value of an optional column for one run, or `null` (an em dash) when the run did
 * not record it: the source's own counters, the HTTP status and the error summary.
 * Warnings are locale keys the caller resolves.
 */
export function optionalColumnValue(
  run: Pick<JobRun, 'metrics' | 'details' | 'http_status' | 'error_summary' | 'issues'>,
  column: Exclude<JobRunOptionalColumn, 'warnings'>,
): string | number | null {
  const details = run.details ?? {};
  switch (column) {
    case 'http_status': return typeof run.http_status === 'number' ? run.http_status : null;
    case 'error_summary': return run.error_summary && run.error_summary.trim() !== '' ? run.error_summary : null;
    default: return detailValue(details[column]);
  }
}

/** The warnings of a run as locale keys; empty reads as an em dash. */
export function warningKeys(run: Pick<JobRun, 'issues'>): string[] {
  return (run.issues ?? []).map(issueLabelKey);
}

/** The page size the export reads with: the API's own maximum. */
export const JOB_RUNS_EXPORT_PAGE_SIZE = 100;

/**
 * Reads every run matching the applied filters, page by page, through the same route
 * and query the table uses. Stops at the reported total or at an empty page.
 */
export async function fetchAllJobRuns(
  filters: JobRunFilters,
  fetchPage: (query: string) => Promise<JobRunsResponse>,
): Promise<{ runs: JobRun[]; overdue: OverdueJob[] }> {
  const all: JobRun[] = [];
  let overdue: OverdueJob[] = [];
  let offset = 0;
  for (;;) {
    const res = await fetchPage(jobRunsQuery(filters, offset, JOB_RUNS_EXPORT_PAGE_SIZE));
    if (offset === 0) overdue = res.overdue ?? [];
    all.push(...res.items);
    offset += res.items.length;
    if (res.items.length === 0 || offset >= res.total) break;
  }
  return { runs: all, overdue };
}

export interface JobRunExportContext {
  t: (key: string) => string;
  /** The Started At cell, formatted as the table formats it. */
  started: (run: JobRun) => string;
  /** The Expected cell, formatted the same way; an em dash when unknown. */
  expected: (run: Pick<JobRun, 'expected_at'>) => string;
}

/** An overdue job as the cells of the visible columns: only what is known before it runs. */
export function overdueExportRow(o: OverdueJob, columns: readonly JobRunColumn[], ctx: JobRunExportContext): Array<string | number> {
  return columns.map((column) => {
    switch (column) {
      case 'job': return ctx.t(jobLabelKey(o.job));
      case 'description': {
        const key = jobDescriptionKey(o.job);
        return key ? ctx.t(key) : '';
      }
      case 'expected': return ctx.expected(o);
      case 'delay': return formatDelay(o.delay_minutes);
      case 'status': return ctx.t(statusLabelKey(OVERDUE_STATUS));
      default: return '—';
    }
  });
}

/** One run as the cells of the visible columns, worded exactly as the table words them. */
export function jobRunExportRow(run: JobRun, columns: readonly JobRunColumn[], ctx: JobRunExportContext): Array<string | number> {
  const dash = (v: string | number | null): string | number => (v === null ? '—' : v);
  return columns.map((column) => {
    switch (column) {
      case 'job': return ctx.t(jobLabelKey(run.job));
      case 'description': {
        const key = jobDescriptionKey(run.job);
        return key ? ctx.t(key) : '';
      }
      case 'expected': return ctx.expected(run);
      case 'date': return ctx.started(run);
      case 'delay': return formatDelay(run.delay_minutes);
      case 'duration': return formatDuration(run.duration_seconds);
      case 'status': return ctx.t(statusLabelKey(run.status));
      case 'result': {
        const resultKey = resultLabelKey(run.result);
        return resultKey ? ctx.t(resultKey) : '—';
      }
      case 'created': case 'updated': case 'skipped': case 'failed': case 'deleted':
        return dash(metricCellValue(run, column));
      case 'warnings': {
        const keys = warningKeys(run);
        return keys.length ? keys.map(ctx.t).join('; ') : '—';
      }
      default: return dash(optionalColumnValue(run, column));
    }
  });
}

/** `jobs-2026-11-15_2026-11-22.xlsx`, from the applied range. */
export function jobRunsExportFileName(filters: JobRunFilters): string {
  const range = [filters.from, filters.to].filter(Boolean).join('_');
  return `jobs${range ? `-${range}` : ''}.xlsx`;
}

/* ---------- #3471: the Jobs tab ---------- */

/** The two tabs of Cordel → Jobs; Log history is the default. */
export const JOBS_PAGE_TABS = [
  { id: 'log_history', labelKey: 'tab_log_history' },
  { id: 'jobs', labelKey: 'tab_jobs' },
] as const;
export type JobsPageTab = (typeof JOBS_PAGE_TABS)[number]['id'];
export const DEFAULT_JOBS_PAGE_TAB: JobsPageTab = 'log_history';

/** One row of `GET /platform/job-runs/jobs`. */
export interface SystemJobOverview {
  job: JobRunJob;
  /** Whether the application may start it (the API's answer, never decided here). */
  manual: boolean;
  /** #3808: whether the job offers Play with Debug / Play Sandbox (the API's answer). */
  diagnostics?: boolean;
  /** #3652: the UTC cron expressions the scheduler fires it on (empty = manual only). */
  schedule?: readonly string[];
  running: boolean;
  latest_run: JobRun | null;
}

/**
 * #3652: one phrase of a job's Schedule cell — a locale key and its values. Read from
 * the API's cron expressions (UTC), never from a run's time:
 *   - no cron                 → `schedule_manual_only`
 *   - every `M H * * *`       → one `schedule_daily_at` with all its times, sorted
 *   - `*\/N * * * *`           → `schedule_every_minutes`
 *   - `M H * * D`, one day    → `schedule_weekly_at` (#4569), one phrase per day of the week,
 *                               with all its times; `D` is 0–7 (0 and 7 are Sunday)
 *   - anything else           → `schedule_cron` with the expression itself
 */
export type SchedulePhrase =
  | { key: 'schedule_manual_only' }
  | { key: 'schedule_daily_at'; times: string[] }
  | { key: 'schedule_every_minutes'; minutes: number }
  | { key: 'schedule_weekly_at'; day: number; times: string[] }
  | { key: 'schedule_cron'; expression: string };

const pad2 = (n: number) => String(n).padStart(2, '0');
/** Distinct `HH:MM` times in the order of the day. */
const sortedTimes = (list: { at: number; time: string }[]) =>
  [...new Map([...list].sort((a, b) => a.at - b.at).map((d) => [d.time, d.time])).values()];

export function schedulePhrases(crons: readonly string[] | undefined): SchedulePhrase[] {
  const list = (crons ?? []).map((c) => c.trim()).filter(Boolean);
  if (list.length === 0) return [{ key: 'schedule_manual_only' }];
  const daily: { at: number; time: string }[] = [];
  // #4569: weekly crons, by day of the week (0 = Sunday … 6 = Saturday).
  const weekly = new Map<number, { at: number; time: string }[]>();
  const rest: SchedulePhrase[] = [];
  for (const cron of list) {
    const f = cron.split(/\s+/);
    if (f.length === 5 && f[2] === '*' && f[3] === '*' && /^[0-7]$/.test(f[4])) {
      const [m, h] = f;
      if (/^\d+$/.test(m) && /^\d+$/.test(h) && +m < 60 && +h < 24) {
        const day = +f[4] % 7;
        weekly.set(day, [...(weekly.get(day) ?? []), { at: +h * 60 + +m, time: `${pad2(+h)}:${pad2(+m)}` }]);
        continue;
      }
    }
    if (f.length === 5 && f.slice(2).every((x) => x === '*')) {
      const [m, h] = f;
      if (/^\d+$/.test(m) && /^\d+$/.test(h) && +m < 60 && +h < 24) {
        daily.push({ at: +h * 60 + +m, time: `${pad2(+h)}:${pad2(+m)}` });
        continue;
      }
      const every = /^\*\/(\d+)$/.exec(m);
      if (every && h === '*' && +every[1] > 0) {
        rest.push({ key: 'schedule_every_minutes', minutes: +every[1] });
        continue;
      }
    }
    rest.push({ key: 'schedule_cron', expression: cron });
  }
  const phrases: SchedulePhrase[] = [];
  if (daily.length) {
    const times = sortedTimes(daily);
    phrases.push({ key: 'schedule_daily_at', times });
  }
  for (const day of [...weekly.keys()].sort((a, b) => a - b)) {
    phrases.push({ key: 'schedule_weekly_at', day, times: sortedTimes(weekly.get(day)!) });
  }
  return [...phrases, ...rest];
}

/** `06:00`, `06:00 and 10:00`, `03:00, 06:00 and 10:00` — `and` is the locale's word. */
export function joinScheduleTimes(times: readonly string[], and: string): string {
  if (times.length <= 1) return times.join('');
  return `${times.slice(0, -1).join(', ')} ${and} ${times[times.length - 1]}`;
}

/** The whole Schedule cell, resolved through the page's `t`. */
export function scheduleLabel(crons: readonly string[] | undefined, t: (k: string, v?: any) => string): string {
  return schedulePhrases(crons).map((p) => {
    switch (p.key) {
      case 'schedule_manual_only': return t(p.key);
      case 'schedule_daily_at': return t(p.key, { times: joinScheduleTimes(p.times, t('schedule_and')) });
      case 'schedule_every_minutes': return t(p.key, { minutes: p.minutes });
      // #4569: the day is always one of the seven `schedule_day_<0-6>` keys, so `t()` has its label.
      case 'schedule_weekly_at': return t(p.key, { day: t(`schedule_day_${p.day}`), times: joinScheduleTimes(p.times, t('schedule_and')) });
      case 'schedule_cron': return t(p.key, { expression: p.expression });
    }
  }).join('; ');
}

/** The locale key of a failed manual start, from the API's error code. */
export function manualRunErrorKey(code: unknown): string {
  if (code === 'job_already_running') return 'run_error_already_running';
  if (code === 'manual_run_not_supported') return 'run_error_not_supported';
  if (code === 'not_configured') return 'run_error_not_configured';
  if (code === 'job_failed') return 'run_error_job_failed';
  if (code === 'diagnostics_not_supported') return 'run_error_diagnostics_not_supported';
  if (code === 'invalid_gym') return 'run_error_invalid_gym';
  return 'run_error_generic';
}
