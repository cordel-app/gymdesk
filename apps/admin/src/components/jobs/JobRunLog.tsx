'use client';

import React from 'react';
import {
  type JobRun, detailEntries, formatDuration, formatHttpStatus, issueLabelKey, jobDescriptionKey,
  metricsSummary, resultLabelKey,
} from '@/lib/jobRuns';
import { gymScopeLabel, modeLabelKey } from '@/lib/jobReport';
import { JobReportDownload } from './JobReportDownload';
import { JOBS_ERROR_TEXT, JOBS_WARNING_TEXT, jobsDetailLabelStyle, jobsDetailValueStyle } from './jobsTableChrome';

/**
 * The log of one job execution: its metrics, result, warnings, timing, HTTP status,
 * error and the source's own counters. #3471 promoted it out of the Log history row so
 * the Jobs tab's expanded latest run is the same view of the same record.
 */
export function JobRunLog({ run, t, started }: {
  run: JobRun; t: (k: string, v?: any) => string; started: string;
}) {
  const entries = detailEntries(run.details);
  const descKey = jobDescriptionKey(run.job);
  const resultKey = resultLabelKey(run.result);
  const summary = metricsSummary(run);
  return (
    <>
      {summary && (
        <div style={{ display: 'flex', gap: 24, margin: '4px 0 12px', flexWrap: 'wrap' }}>
          {summary.map((m) => (
            <span key={m.key}>
              <span style={jobsDetailLabelStyle}>{t(`summary_${m.key}`)}: </span>
              <strong>{m.value}</strong>
            </span>
          ))}
        </div>
      )}
      <dl style={{ display: 'grid', gridTemplateColumns: 'max-content 1fr', gap: '4px 14px', margin: 0, alignItems: 'baseline' }}>
        {descKey && (<><dt style={jobsDetailLabelStyle}>{t('field_purpose')}</dt><dd style={jobsDetailValueStyle}>{t(descKey)}</dd></>)}
        {run.mode && (<><dt style={jobsDetailLabelStyle}>{t('field_mode')}</dt><dd style={jobsDetailValueStyle}>{t(modeLabelKey(run.mode))}</dd></>)}
        {run.mode && (<><dt style={jobsDetailLabelStyle}>{t('field_gym_scope')}</dt><dd style={jobsDetailValueStyle}>{gymScopeLabel(run, t)}</dd></>)}
        {resultKey && (<><dt style={jobsDetailLabelStyle}>{t('field_result')}</dt><dd style={jobsDetailValueStyle}>{t(resultKey)}</dd></>)}
        {(run.issues ?? []).map((i) => (<React.Fragment key={`i-${i}`}><dt style={jobsDetailLabelStyle}>{t('field_warning')}</dt><dd style={{ ...jobsDetailValueStyle, color: JOBS_WARNING_TEXT }}>{t(issueLabelKey(i))}</dd></React.Fragment>))}
        <dt style={jobsDetailLabelStyle}>{t('field_started')}</dt><dd style={jobsDetailValueStyle}>{started}</dd>
        <dt style={jobsDetailLabelStyle}>{t('field_duration')}</dt><dd style={jobsDetailValueStyle}>{formatDuration(run.duration_seconds)}</dd>
        <dt style={jobsDetailLabelStyle}>{t('field_http_status')}</dt><dd style={jobsDetailValueStyle}>{formatHttpStatus(run.http_status)}</dd>
        {run.error_summary && (<><dt style={jobsDetailLabelStyle}>{t('field_error')}</dt><dd style={{ ...jobsDetailValueStyle, color: JOBS_ERROR_TEXT }}>{run.error_summary}</dd></>)}
        {entries.map((e, i) => (
          <React.Fragment key={`k-${e.key}`}>
            <dt style={jobsDetailLabelStyle}>{e.key}</dt>
            <dd style={jobsDetailValueStyle}>
              {e.value}
              {run.report_available && i === entries.length - 1 && (<> <JobReportDownload run={run} t={t} /></>)}
            </dd>
          </React.Fragment>
        ))}
        {run.report_available && entries.length === 0 && (
          <><dt style={jobsDetailLabelStyle}>{t('field_report')}</dt><dd style={jobsDetailValueStyle}><JobReportDownload run={run} t={t} /></dd></>
        )}
      </dl>
    </>
  );
}
