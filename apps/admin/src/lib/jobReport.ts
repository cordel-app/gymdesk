/**
 * #3808 — the per-entity report of one Debug / Sandbox job run, as an Excel workbook.
 *
 * The API decides what was evaluated and how (`GET /platform/job-runs/runs/:id/report`);
 * this module only lays it out: an *Execution* sheet with the run's metadata and a *Report*
 * sheet with one row per entity, in the order the issue lists the columns. It resolves no
 * locale key itself — the page hands in `t` — and computes nothing from the rows.
 */
import type { JobRun } from './jobRuns';
import { jobLabelKey, formatDuration, statusLabelKey } from './jobRuns';
import type { XlsxCell, XlsxColumnFormat, XlsxSheet } from './xlsxWorkbook';

export type JobRunMode = 'debug' | 'sandbox';
export type JobReportProcessStatus = 'processed' | 'skipped' | 'failed';
export type JobReportAmountKind = 'eur' | 'count' | null;

export interface JobReportRow {
  gym_id: string | null;
  gym_name: string | null;
  member_id: string | null;
  member_name: string | null;
  entity_name: string | null;
  entity_id: string | null;
  related_entity_name: string | null;
  related_entity_id: string | null;
  process_status: JobReportProcessStatus;
  amount: number | null;
  provider_status: string | null;
  provider_message: string | null;
  internal_message: string | null;
}

export interface JobReportResponse {
  run: JobRun;
  amount: JobReportAmountKind;
  rows: JobReportRow[];
}

/** The Report sheet's columns, in the issue's order; each is a `job_runs.report_col_*` key. */
export const JOB_REPORT_COLUMNS = [
  'gym', 'member', 'entity_name', 'entity_id', 'related_entity_name', 'related_entity_id',
  'process_status', 'amount', 'provider_status', 'provider_message', 'internal_message',
] as const;
export type JobReportColumn = (typeof JOB_REPORT_COLUMNS)[number];

export function reportColumnLabelKey(column: JobReportColumn): string {
  return `report_col_${column}`;
}

export function modeLabelKey(mode: JobRunMode): string {
  return mode === 'sandbox' ? 'mode_sandbox' : 'mode_debug';
}

export function processStatusLabelKey(status: JobReportProcessStatus): string {
  return `report_status_${status}`;
}

/** The scope of a diagnostic run as words: the gym's name, or All gyms. */
export function gymScopeLabel(run: Pick<JobRun, 'gym_scope'>, t: (k: string) => string): string {
  if (!run.gym_scope) return t('all_gyms');
  return run.gym_scope.name ?? run.gym_scope.id;
}

/** A gym or member cell: the name, else the id; blank when neither applies. */
function nameOrId(name: string | null, id: string | null): XlsxCell {
  return name ?? id ?? '';
}

/** An identifier stays text, so a long id is never shown in scientific notation. */
function idCell(id: string | null): XlsxCell {
  return id === null ? '' : String(id);
}

export function jobReportRowCells(row: JobReportRow, t: (k: string) => string): XlsxCell[] {
  return [
    nameOrId(row.gym_name, row.gym_id),
    nameOrId(row.member_name, row.member_id),
    row.entity_name ?? '',
    idCell(row.entity_id),
    row.related_entity_name ?? '',
    idCell(row.related_entity_id),
    t(processStatusLabelKey(row.process_status)),
    row.amount === null ? '' : row.amount,
    row.provider_status ?? '',
    row.provider_message ?? '',
    row.internal_message ?? '',
  ];
}

function amountFormat(kind: JobReportAmountKind): XlsxColumnFormat {
  return kind === 'eur' ? 'eur' : kind === 'count' ? 'int' : null;
}

/**
 * The two sheets of the workbook. `started` / `finished` are the page's own formatted
 * times (gym settings); an empty report is still a valid workbook, its Report sheet carrying
 * the header and one line saying there was nothing to evaluate.
 */
export function jobReportSheets(
  report: JobReportResponse,
  ctx: { t: (k: string) => string; started: string; finished: string },
): XlsxSheet[] {
  const { run } = report;
  const { t } = ctx;
  const mode = run.mode ?? 'debug';
  const execution: XlsxCell[][] = [
    [t('report_meta_job'), t(jobLabelKey(run.job))],
    [t('report_meta_execution_id'), run.id],
    [t('report_meta_mode'), t(modeLabelKey(mode))],
    [t('report_meta_gym_scope'), gymScopeLabel(run, t)],
    [t('report_meta_started'), ctx.started],
    [t('report_meta_finished'), ctx.finished],
    [t('report_meta_duration'), formatDuration(run.duration_seconds)],
    [t('report_meta_status'), t(statusLabelKey(run.status))],
    [t('report_meta_rows'), report.rows.length],
  ];
  if (run.error_summary) execution.push([t('report_meta_error'), run.error_summary]);
  if (mode === 'sandbox') execution.push([t('report_meta_note'), t('report_sandbox_note')]);

  const formats: XlsxColumnFormat[] = JOB_REPORT_COLUMNS.map((c) => (c === 'amount' ? amountFormat(report.amount) : null));
  const rows = report.rows.length
    ? report.rows.map((r) => jobReportRowCells(r, t))
    : [[t('report_empty')]];
  return [
    { name: t('report_sheet_execution'), header: [t('report_meta_field'), t('report_meta_value')], rows: execution },
    {
      name: t('report_sheet_report'),
      header: JOB_REPORT_COLUMNS.map((c) => t(reportColumnLabelKey(c))),
      rows,
      formats,
    },
  ];
}

/** `promotion_lifecycle-job_run_log-42-sandbox.xlsx`: the job, the exact execution, the mode. */
export function jobReportFileName(run: Pick<JobRun, 'job' | 'id' | 'mode'>): string {
  const id = run.id.replace(/[^A-Za-z0-9_-]+/g, '-');
  return `${run.job}-${id}-${run.mode ?? 'debug'}.xlsx`;
}

/** The report path of one execution; the id is the run's own, never a job's latest. */
export function jobReportPath(runId: string): string {
  return `/platform/job-runs/runs/${encodeURIComponent(runId)}/report`;
}
