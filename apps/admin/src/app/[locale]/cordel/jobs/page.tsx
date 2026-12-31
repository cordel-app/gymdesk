'use client';

import { useEffect, useRef, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { useApiClient } from '@/lib/apiClient';
import { useGym } from '@/context/GymContext';
import { useGymFormatSettings } from '@/lib/useGymFormatSettings';
import { formatGymDateTime } from '@/lib/gymFormat';
import { secondaryBtnSmall } from '@/components/formChrome';
import { FilterBar, FilterField, filterButtonStyle, filterControlStyle, filterPrimaryButtonStyle } from '@/components/FilterBar';
import { LIST_DIVIDER_COLOR } from '@/components/listChrome';
import {
  JOBS_ERROR_TEXT, JOBS_MUTED_TEXT, jobsCellStyle, jobsChevronCellStyle, jobsEmptyCellStyle, jobsExpandedBodyStyle,
  jobsExpandedCellStyle, jobsHeaderCellStyle, jobsHeaderRowStyle, jobsMutedCellStyle, jobsPageButtonStyle,
  jobsPaginationStyle, jobsRowStyle, jobsTableStyle, jobsTruncatedTextStyle, onRowKey,
} from '@/components/jobs/jobsTableChrome';
import { JOB_RUN_SUMMARY_COLUMN_COUNT, JobRunSummaryCells, JobRunSummaryHeaders, OverdueSummaryCells } from '@/components/jobs/JobRunCells';
import {
  JOB_RUN_JOBS, JOB_RUN_STATUSES, JOB_RUNS_PAGE_SIZE, type JobRun, type JobRunFilters, type JobRunsResponse, type OverdueJob,
  defaultJobRunFilters, filtersError, jobLabelKey,
  jobDescriptionKey, jobRunsQuery, pageCount, statusLabelKey,
  JOB_RUN_OPTIONAL_COLUMNS, JOB_RUN_COLUMNS_STORAGE_KEY, type JobRunOptionalColumn,
  fetchAllJobRuns, isNumericJobRunColumn, jobRunColumnLabelKey, jobRunExportRow, jobRunsExportFileName,
  jobRunsMinWidth, overdueExportRow, optionalColumnValue, parseStoredJobRunColumns, toggleJobRunColumn,
  visibleJobRunColumns, warningKeys,
} from '@/lib/jobRuns';
import { buildXlsx, XLSX_MIME } from '@/lib/xlsxWorkbook';
import { Tabs } from '@/components/Tabs';
import { JobRunLog } from '@/components/jobs/JobRunLog';
import { JobsOverview } from '@/components/jobs/JobsOverview';
import { DEFAULT_JOBS_PAGE_TAB, JOBS_PAGE_TABS, type JobsPageTab } from '@/lib/jobRuns';

/**
 * #1996 stage 3 — Cordel → Jobs: the execution history of the system jobs, newest first.
 *
 * Read-only: the runs are written by the jobs themselves (stage 1) and read through
 * `GET /platform/job-runs` (stage 2). The default range is the last 7 UTC days; the
 * dates filter on the UTC day a run started. What is worded and how lives in
 * `lib/jobRuns.ts`.
 */
export default function CordelJobsPage() {
  const t = useTranslations('job_runs');
  const locale = useLocale();
  const fmt = useGymFormatSettings();
  const router = useRouter();
  const { apiFetch } = useApiClient();
  const { isSuperadmin, loading: gymLoading } = useGym();

  const [tab, setTab] = useState<JobsPageTab>(DEFAULT_JOBS_PAGE_TAB);
  const [filters, setFilters] = useState<JobRunFilters>(() => defaultJobRunFilters());
  const [applied, setApplied] = useState<JobRunFilters>(filters);
  const [offset, setOffset] = useState(0);
  const [data, setData] = useState<JobRunsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [columns, setColumns] = useState<JobRunOptionalColumn[]>([]);
  const [exporting, setExporting] = useState(false);
  const [exportFailed, setExportFailed] = useState(false);

  // #3171: the optional columns this browser last chose (a per-viewer convenience).
  useEffect(() => {
    try { setColumns(parseStoredJobRunColumns(window.localStorage.getItem(JOB_RUN_COLUMNS_STORAGE_KEY))); } catch { /* no storage */ }
  }, []);

  function toggleColumn(column: JobRunOptionalColumn) {
    setColumns((prev) => {
      const next = toggleJobRunColumn(prev, column);
      try { window.localStorage.setItem(JOB_RUN_COLUMNS_STORAGE_KEY, JSON.stringify(next)); } catch { /* no storage */ }
      return next;
    });
  }

  /** When a run or an overdue job was due, as the table and the export show it. */
  const expected = (r: { expected_at?: string | null }) => (r.expected_at ? formatGymDateTime(r.expected_at, fmt) : '—');

  /** #3171: every run matching the applied filters, in exactly the visible columns. */
  async function exportToExcel() {
    setExporting(true);
    setExportFailed(false);
    try {
      const { runs, overdue } = await fetchAllJobRuns(applied, (q) => apiFetch(`/platform/job-runs?${q}`) as Promise<JobRunsResponse>);
      const visible = visibleJobRunColumns(columns);
      const ctx = { t: (k: string) => t(k), started: (r: JobRun) => formatGymDateTime(r.started_at, fmt), expected };
      const rows = [
        ...overdue.map((o) => overdueExportRow(o, visible, ctx)),
        ...runs.map((r) => jobRunExportRow(r, visible, ctx)),
      ];
      const bytes = buildXlsx(t('title'), visible.map((c) => t(jobRunColumnLabelKey(c))), rows);
      const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: XLSX_MIME }));
      const a = document.createElement('a');
      a.href = url;
      a.download = jobRunsExportFileName(applied);
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      setExportFailed(true);
    } finally {
      setExporting(false);
    }
  }

  useEffect(() => {
    if (!gymLoading && !isSuperadmin) router.replace(`/${locale}`);
  }, [gymLoading, isSuperadmin]);

  useEffect(() => {
    if (gymLoading || !isSuperadmin) return;
    let cancelled = false;
    setLoading(true);
    setFailed(false);
    (async () => {
      try {
        const res = (await apiFetch(`/platform/job-runs?${jobRunsQuery(applied, offset)}`)) as JobRunsResponse;
        if (!cancelled) setData(res);
      } catch {
        if (!cancelled) setFailed(true);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [gymLoading, isSuperadmin, applied, offset]);

  function apply() {
    if (filtersError(filters)) return;
    setOffset(0);
    setOpen(new Set());
    setApplied(filters);
  }

  function clear() {
    const defaults = defaultJobRunFilters();
    setFilters(defaults);
    setOffset(0);
    setOpen(new Set());
    setApplied(defaults);
  }

  function toggle(id: string) {
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }

  if (gymLoading || !isSuperadmin) return null;

  const items = data?.items ?? [];
  const overdue = data?.overdue ?? [];
  const total = data?.total ?? 0;
  const pages = pageCount(total);
  const page = Math.floor(offset / JOB_RUNS_PAGE_SIZE) + 1;
  const rangeError = filtersError(filters);

  return (
    <div>
      <h1 style={{ margin: '0 0 6px' }}>{t('title')}</h1>
      <p style={{ margin: '0 0 16px', color: JOBS_MUTED_TEXT, maxWidth: 720 }}>{t('intro')}</p>

      <Tabs tabs={JOBS_PAGE_TABS} active={tab} onChange={setTab} label={(k) => t(k)} ariaLabel={t('title')} />

      {tab === 'jobs' ? <JobsOverview t={t} /> : (<>
      <FilterBar>
        <FilterField label={t('filter_job')} htmlFor="jobs-job">
          <select
            id="jobs-job"
            style={filterControlStyle}
            value={filters.job}
            onChange={(e) => setFilters({ ...filters, job: e.target.value as JobRunFilters['job'] })}
          >
            <option value="">{t('all_jobs')}</option>
            {JOB_RUN_JOBS.map((j) => <option key={j} value={j}>{t(jobLabelKey(j))}</option>)}
          </select>
        </FilterField>
        <FilterField label={t('filter_status')} htmlFor="jobs-status">
          <select
            id="jobs-status"
            style={filterControlStyle}
            value={filters.status}
            onChange={(e) => setFilters({ ...filters, status: e.target.value as JobRunFilters['status'] })}
          >
            <option value="">{t('all_statuses')}</option>
            {JOB_RUN_STATUSES.map((s) => <option key={s} value={s}>{t(statusLabelKey(s))}</option>)}
          </select>
        </FilterField>
        <FilterField label={t('filter_from')} htmlFor="jobs-from">
          <input
            id="jobs-from" type="date" style={filterControlStyle} value={filters.from}
            onChange={(e) => setFilters({ ...filters, from: e.target.value })}
          />
        </FilterField>
        <FilterField label={t('filter_to')} htmlFor="jobs-to">
          <input
            id="jobs-to" type="date" style={filterControlStyle} value={filters.to}
            onChange={(e) => setFilters({ ...filters, to: e.target.value })}
          />
        </FilterField>
        <button
          type="button"
          style={rangeError ? { ...filterPrimaryButtonStyle, opacity: 0.5, cursor: 'not-allowed' } : filterPrimaryButtonStyle}
          disabled={!!rangeError}
          onClick={apply}
        >
          {t('apply')}
        </button>
        <button type="button" style={filterButtonStyle} onClick={clear}>{t('clear')}</button>
      </FilterBar>
      <p style={{ margin: '-8px 0 12px', color: JOBS_MUTED_TEXT, fontSize: 12.5 }}>{t('utc_hint')}</p>
      {rangeError && <p role="alert" style={{ color: JOBS_ERROR_TEXT, fontSize: 14 }}>{t('range_invalid')}</p>}

      {failed && <p role="alert" style={{ color: JOBS_ERROR_TEXT, fontSize: 14 }}>{t('load_failed')}</p>}
      {loading && !data && !failed && <p style={{ color: JOBS_MUTED_TEXT, fontSize: 14 }}>{t('loading')}</p>}

      <div style={{ display: 'flex', justifyContent: 'flex-end', alignItems: 'center', gap: 8, marginBottom: 8, flexWrap: 'wrap' }}>
        {exportFailed && <span role="alert" style={{ color: JOBS_ERROR_TEXT, fontSize: 13 }}>{t('export_failed')}</span>}
        <button
          type="button"
          style={{ ...secondaryBtnSmall, opacity: exporting || !data || total === 0 ? 0.5 : 1 }}
          disabled={exporting || !data || total === 0}
          onClick={exportToExcel}
        >
          {exporting ? t('exporting') : t('export_excel')}
        </button>
        <ColumnSettings selected={columns} onToggle={toggleColumn} t={t} />
      </div>

      {data && !failed && (
        // #4489: the Billing Events table — its surface, header, cells, dividers and expanded row.
        <div style={{ overflowX: 'auto', opacity: loading ? 0.6 : 1 }}>
          <table style={{ ...jobsTableStyle, minWidth: jobRunsMinWidth(columns) }}>
            <thead>
              <tr style={jobsHeaderRowStyle}>
                <th style={{ ...jobsHeaderCellStyle, width: 32 }} />
                <th style={{ ...jobsHeaderCellStyle, whiteSpace: 'nowrap' }}>{t('col_job')}</th>
                <th style={{ ...jobsHeaderCellStyle, whiteSpace: 'nowrap' }}>{t('col_description')}</th>
                <JobRunSummaryHeaders t={t} />
                {columns.map((c) => (
                  <th key={c} style={{ ...jobsHeaderCellStyle, whiteSpace: 'nowrap', ...(isNumericJobRunColumn(c) ? { textAlign: 'right' as const } : null) }}>
                    {t(jobRunColumnLabelKey(c))}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {overdue.map((o) => <OverdueRow key={o.job} overdue={o} expected={expected(o)} columns={columns} t={t} />)}
              {items.length === 0 && overdue.length === 0 && (
                <tr>
                  <td colSpan={LOG_FIXED_COLUMNS + columns.length} style={jobsEmptyCellStyle}>{t('empty')}</td>
                </tr>
              )}
              {items.map((run) => (
                <RunRow
                  key={run.id}
                  run={run}
                  expanded={open.has(run.id)}
                  onToggle={() => toggle(run.id)}
                  columns={columns}
                  t={t}
                  started={formatGymDateTime(run.started_at, fmt)}
                  expected={expected(run)}
                />
              ))}
            </tbody>
          </table>
        </div>
      )}

      {total > JOB_RUNS_PAGE_SIZE && (
        <div style={jobsPaginationStyle}>
          <button type="button" style={jobsPageButtonStyle(offset === 0 || loading)} disabled={offset === 0 || loading}
            onClick={() => setOffset(Math.max(0, offset - JOB_RUNS_PAGE_SIZE))}>← {t('previous')}</button>
          <span>{t('page_of', { page, pages, total })}</span>
          <button type="button" style={jobsPageButtonStyle(page >= pages || loading)} disabled={page >= pages || loading}
            onClick={() => setOffset(offset + JOB_RUNS_PAGE_SIZE)}>{t('next')} →</button>
        </div>
      )}
      </>)}
    </div>
  );
}

/** #3171: the compact column-settings control at the right of the table. */
function ColumnSettings({ selected, onToggle, t }: {
  selected: JobRunOptionalColumn[]; onToggle: (c: JobRunOptionalColumn) => void; t: (k: string, v?: any) => string;
}) {
  const [show, setShow] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!show) return;
    const onDown = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setShow(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setShow(false); };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey); };
  }, [show]);
  return (
    <div ref={ref} style={{ position: 'relative' }}>
      <button
        type="button"
        style={secondaryBtnSmall}
        aria-haspopup="true"
        aria-expanded={show}
        aria-label={t('columns_settings')}
        title={t('columns_settings')}
        onClick={() => setShow((v) => !v)}
      >
        <span aria-hidden="true">⚙</span> {t('columns')}{selected.length ? ` (${selected.length})` : ''}
      </button>
      {show && (
        <div role="group" aria-label={t('columns_optional')} style={{
          position: 'absolute', right: 0, top: 'calc(100% + 4px)', zIndex: 20, minWidth: 220,
          background: 'var(--gd-card-bg, #fff)', border: `1px solid ${LIST_DIVIDER_COLOR}`, borderRadius: 8,
          boxShadow: '0 4px 16px rgba(0,0,0,0.12)', padding: '10px 12px',
        }}>
          <div style={{ fontSize: 12, fontWeight: 600, color: JOBS_MUTED_TEXT, marginBottom: 6 }}>{t('columns_optional')}</div>
          {JOB_RUN_OPTIONAL_COLUMNS.map((c) => (
            <label key={c} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '3px 0', fontSize: 13.5, cursor: 'pointer' }}>
              <input type="checkbox" checked={selected.includes(c)} onChange={() => onToggle(c)} />
              {t(jobRunColumnLabelKey(c))}
            </label>
          ))}
        </div>
      )}
    </div>
  );
}

function optionalCell(run: JobRun, column: JobRunOptionalColumn, t: (k: string) => string): string {
  if (column === 'warnings') {
    const keys = warningKeys(run);
    return keys.length ? keys.map((k) => t(k)).join('; ') : '—';
  }
  const v = optionalColumnValue(run, column);
  return v === null ? '—' : String(v);
}

/** The chevron, Job, Description and the shared run columns of the Log history table (#4534). */
const LOG_FIXED_COLUMNS = 3 + JOB_RUN_SUMMARY_COLUMN_COUNT;

/** A job that should have started and has not: no run yet, so nothing to expand. */
function OverdueRow({ overdue, expected, columns, t }: {
  overdue: OverdueJob; expected: string; columns: JobRunOptionalColumn[]; t: (k: string, v?: any) => string;
}) {
  const descKey = jobDescriptionKey(overdue.job);
  const description = descKey ? t(descKey) : '';
  return (
    <tr style={{ ...jobsRowStyle, cursor: 'default' }}>
      <td style={jobsChevronCellStyle} />
      <td style={{ ...jobsCellStyle, fontWeight: 500, whiteSpace: 'nowrap' }}>{t(jobLabelKey(overdue.job))}</td>
      <td style={jobsMutedCellStyle} title={description}>
        <div style={jobsTruncatedTextStyle(240)}>{description}</div>
      </td>
      <OverdueSummaryCells overdue={overdue} expected={expected} t={t} />
      {columns.map((c) => (
        <td key={c} style={{ ...jobsCellStyle, ...(isNumericJobRunColumn(c) ? { textAlign: 'right' as const } : null) }}>—</td>
      ))}
    </tr>
  );
}

function RunRow({ run, expanded, onToggle, columns, t, started, expected }: {
  run: JobRun; expanded: boolean; onToggle: () => void; columns: JobRunOptionalColumn[];
  t: (k: string, v?: any) => string; started: string; expected: string;
}) {
  const descKey = jobDescriptionKey(run.job);
  const description = descKey ? t(descKey) : '';
  const td = jobsCellStyle;
  return (
    <>
      <tr
        style={jobsRowStyle}
        onClick={onToggle}
        onKeyDown={onRowKey(onToggle)}
        tabIndex={0}
        aria-expanded={expanded}
      >
        <td style={jobsChevronCellStyle} aria-hidden="true">{expanded ? '▾' : '▸'}</td>
        <td style={{ ...td, fontWeight: 500, whiteSpace: 'nowrap' }}>{t(jobLabelKey(run.job))}</td>
        <td style={jobsMutedCellStyle} title={description}>
          <div style={jobsTruncatedTextStyle(240)}>{description}</div>
        </td>
        <JobRunSummaryCells run={run} started={started} expected={expected} t={t} />
        {columns.map((c) => (
          <td key={c} style={{
            ...td, whiteSpace: 'nowrap',
            ...(isNumericJobRunColumn(c) ? { textAlign: 'right' as const, fontVariantNumeric: 'tabular-nums' } : null),
          }} title={optionalCell(run, c, t)}><div style={jobsTruncatedTextStyle(260)}>{optionalCell(run, c, t)}</div></td>
        ))}
      </tr>
      {expanded && (
        <tr>
          <td colSpan={LOG_FIXED_COLUMNS + columns.length} style={jobsExpandedCellStyle}>
            <div style={jobsExpandedBodyStyle}>
              <JobRunLog run={run} t={t} started={started} />
            </div>
          </td>
        </tr>
      )}
    </>
  );
}
