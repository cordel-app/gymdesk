'use client';

import { StatusBadge } from '@/components/StatusBadge';
import { listNameBadgeStyle } from '@/components/listChrome';
import {
  type JobRun, JOB_RUN_METRIC_COLUMNS, formatDuration, jobRunColumnLabelKey, metricCellValue,
  resultChipColors, resultLabelKey, statusLabelKey,
} from '@/lib/jobRuns';
import { JOBS_MUTED_TEXT, jobsCellStyle, jobsHeaderCellStyle, jobsNumericCellStyle } from './jobsTableChrome';

/**
 * #4534 — the run columns Jobs and Log history share, in one order so the two tabs read alike:
 * Started At, Duration beside it, Status (the lifecycle), RetCode (the result), then Created,
 * Updated, Skipped, Failed and Deleted. Every cell stays on one line.
 */
export const JOB_RUN_SUMMARY_COLUMN_COUNT = 4 + JOB_RUN_METRIC_COLUMNS.length;

const nowrap = { ...jobsCellStyle, whiteSpace: 'nowrap' as const };

export function JobRunSummaryHeaders({ t }: { t: (k: string) => string }) {
  return (
    <>
      <th style={{ ...jobsHeaderCellStyle, whiteSpace: 'nowrap' }}>{t('col_date')}</th>
      <th style={{ ...jobsHeaderCellStyle, whiteSpace: 'nowrap' }}>{t('col_duration')}</th>
      <th style={{ ...jobsHeaderCellStyle, whiteSpace: 'nowrap' }}>{t('col_status')}</th>
      <th style={{ ...jobsHeaderCellStyle, whiteSpace: 'nowrap' }}>{t('col_result')}</th>
      {JOB_RUN_METRIC_COLUMNS.map((c) => (
        <th key={c} style={{ ...jobsHeaderCellStyle, textAlign: 'right', whiteSpace: 'nowrap' }}>{t(jobRunColumnLabelKey(c))}</th>
      ))}
    </>
  );
}

/** The run's cells; with no run (a job never run) Started At says so and the rest are em dashes. */
export function JobRunSummaryCells({ run, started, t, noRunLabel }: {
  run: JobRun | null; started: string; t: (k: string) => string; noRunLabel?: string;
}) {
  const resultKey = run ? resultLabelKey(run.result) : null;
  return (
    <>
      <td style={{ ...nowrap, fontVariantNumeric: 'tabular-nums' }}>
        {run ? started : <span style={{ color: JOBS_MUTED_TEXT }}>{noRunLabel ?? '—'}</span>}
      </td>
      <td style={{ ...nowrap, fontVariantNumeric: 'tabular-nums' }}>{run ? formatDuration(run.duration_seconds) : '—'}</td>
      <td style={nowrap}>{run ? <StatusBadge status={run.status} label={t(statusLabelKey(run.status))} /> : '—'}</td>
      <td style={nowrap}>
        {run && resultKey && run.result
          ? <span style={{ ...listNameBadgeStyle, marginLeft: 0, ...resultChipColors(run.result) }}>{t(resultKey)}</span>
          : '—'}
      </td>
      {JOB_RUN_METRIC_COLUMNS.map((c) => {
        const v = metricCellValue(run, c);
        return <td key={c} style={jobsNumericCellStyle}>{v === null ? '—' : v}</td>;
      })}
    </>
  );
}
