'use client';

import React, { useEffect, useState } from 'react';
import { useApiClient } from '@/lib/apiClient';
import { useGymFormatSettings } from '@/lib/useGymFormatSettings';
import { formatGymDateTime } from '@/lib/gymFormat';
import { primaryBtnSmall } from '@/components/ui';
import { secondaryBtnSmall } from '@/components/formChrome';
import { FilterField, filterControlStyle } from '@/components/FilterBar';
import {
  JOBS_ERROR_TEXT, JOBS_MUTED_TEXT, JOBS_SUCCESS_TEXT, jobsCellStyle, jobsChevronCellStyle,
  jobsExpandedBodyStyle, jobsExpandedCellStyle, jobsHeaderCellStyle, jobsHeaderRowStyle, jobsMutedCellStyle,
  jobsRowStyle, jobsTableStyle, jobsTruncatedTextStyle, onRowKey,
} from './jobsTableChrome';
import { JOB_RUN_SUMMARY_COLUMN_COUNT, JobRunSummaryCells, JobRunSummaryHeaders } from './JobRunCells';
import type { JobRunMode } from '@/lib/jobReport';
import {
  type JobRun, type SystemJobOverview, jobDescriptionKey, jobLabelKey, manualRunErrorKey, scheduleLabel,
} from '@/lib/jobRuns';
import { JobRunLog } from './JobRunLog';

/**
 * #3471 — Cordel → Jobs → Jobs: every registered system job, its latest execution (manual
 * or scheduled — one history, `GET /platform/job-runs/jobs`) and a Play action that starts
 * it through the API (`POST …/jobs/:job/run`). Whether a job may be started is the API's
 * answer; the client holds no secret and decides nothing.
 */
/** The chevron, Name, Description, Schedule, the shared run columns of the latest run (#4534) and Play. */
const COLUMNS = 5 + JOB_RUN_SUMMARY_COLUMN_COUNT;

/** #3808: the selector's value for every gym; any other value is a gym id. */
const ALL_GYMS = '';

type Feedback = { tone: 'ok' | 'bad'; key: string };

export function JobsOverview({ t }: { t: (k: string, v?: any) => string }) {
  const { apiFetch } = useApiClient();
  const fmt = useGymFormatSettings();
  const [items, setItems] = useState<SystemJobOverview[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [running, setRunning] = useState<Set<string>>(new Set());
  const [feedback, setFeedback] = useState<Record<string, Feedback>>({});
  const [gyms, setGyms] = useState<Array<{ id: string; name: string }>>([]);
  const [gymScope, setGymScope] = useState<string>(ALL_GYMS);

  async function load() {
    try {
      const res = (await apiFetch('/platform/job-runs/jobs')) as {
        items: SystemJobOverview[]; gyms?: Array<{ id: string; name: string }>;
      };
      setItems(res.items);
      setGyms(res.gyms ?? []);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }

  useEffect(() => { load(); }, []);

  function setLatest(job: string, run: JobRun | null | undefined) {
    if (run === undefined) return;
    setItems((prev) => prev?.map((i) => (i.job === job ? { ...i, latest_run: run } : i)) ?? prev);
  }

  /** No mode is the plain run (#3471); a mode is a #3808 Debug / Sandbox run in the selected scope. */
  async function runNow(job: string, mode?: JobRunMode) {
    if (running.has(job)) return;
    setRunning((prev) => new Set(prev).add(job));
    setFeedback((prev) => { const next = { ...prev }; delete next[job]; return next; });
    try {
      const body = mode ? { mode, ...(gymScope !== ALL_GYMS ? { gym_id: gymScope } : {}) } : undefined;
      const res = (await apiFetch(`/platform/job-runs/jobs/${job}/run`, {
        method: 'POST',
        ...(body ? { body: JSON.stringify(body) } : {}),
      })) as { latest_run: JobRun | null };
      setLatest(job, res.latest_run);
      setFeedback((prev) => ({
        ...prev,
        [job]: { tone: 'ok', key: mode === 'sandbox' ? 'run_success_sandbox' : mode === 'debug' ? 'run_success_debug' : 'run_success' },
      }));
    } catch (err: any) {
      setLatest(job, err?.body?.latest_run);
      setFeedback((prev) => ({ ...prev, [job]: { tone: 'bad', key: manualRunErrorKey(err?.body?.error) } }));
    } finally {
      setRunning((prev) => { const next = new Set(prev); next.delete(job); return next; });
    }
  }

  function toggle(job: string) {
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(job)) next.delete(job); else next.add(job);
      return next;
    });
  }

  if (failed) return <p role="alert" style={{ color: JOBS_ERROR_TEXT, fontSize: 14 }}>{t('load_failed')}</p>;
  if (!items) return <p style={{ color: JOBS_MUTED_TEXT, fontSize: 14 }}>{t('loading')}</p>;

  return (
    <div style={{ overflowX: 'auto' }}>
      <div style={{ display: 'flex', justifyContent: 'flex-end', alignItems: 'flex-end', gap: 8, margin: '0 0 8px', flexWrap: 'wrap' }}>
        <FilterField label={t('gym_scope')} htmlFor="jobs-gym-scope">
          <select
            id="jobs-gym-scope"
            style={filterControlStyle}
            value={gymScope}
            onChange={(e) => setGymScope(e.target.value)}
          >
            <option value={ALL_GYMS}>{t('all_gyms')}</option>
            {gyms.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
          </select>
        </FilterField>
        <span style={{ color: JOBS_MUTED_TEXT, fontSize: 12.5, maxWidth: 320 }}>{t('gym_scope_hint')}</span>
      </div>
      {/* #4489: the Billing Events table — its surface, header, cells, dividers and expanded row. */}
      <table style={{ ...jobsTableStyle, minWidth: 1720 }}>
        <thead>
          <tr style={jobsHeaderRowStyle}>
            <th style={{ ...jobsHeaderCellStyle, width: 32 }} />
            <th style={{ ...jobsHeaderCellStyle, whiteSpace: 'nowrap' }}>{t('col_name')}</th>
            <th style={{ ...jobsHeaderCellStyle, whiteSpace: 'nowrap' }}>{t('col_description')}</th>
            <th style={{ ...jobsHeaderCellStyle, whiteSpace: 'nowrap' }}>{t('col_schedule')}</th>
            <JobRunSummaryHeaders t={t} />
            <th style={{ ...jobsHeaderCellStyle, textAlign: 'right', whiteSpace: 'nowrap' }}>{t('col_play')}</th>
          </tr>
        </thead>
        <tbody>
          {items.map((item) => {
            const expanded = open.has(item.job);
            const descKey = jobDescriptionKey(item.job);
            const description = descKey ? t(descKey) : '';
            const schedule = scheduleLabel(item.schedule, t);
            const busy = running.has(item.job) || item.running;
            const run = item.latest_run;
            const started = run ? formatGymDateTime(run.started_at, fmt) : '';
            const expected = run?.expected_at ? formatGymDateTime(run.expected_at, fmt) : '—';
            const fb = feedback[item.job];
            const label = t(jobLabelKey(item.job));
            const onToggle = () => toggle(item.job);
            return (
              <React.Fragment key={item.job}>
                <tr
                  style={jobsRowStyle}
                  onClick={onToggle}
                  onKeyDown={onRowKey(onToggle)}
                  tabIndex={0}
                  aria-expanded={expanded}
                >
                  <td style={jobsChevronCellStyle} aria-hidden="true">{expanded ? '▾' : '▸'}</td>
                  <td style={{ ...jobsCellStyle, fontWeight: 500, whiteSpace: 'nowrap' }}>{label}</td>
                  <td style={jobsMutedCellStyle} title={description}>
                    <div style={jobsTruncatedTextStyle(220)}>{description}</div>
                  </td>
                  <td style={jobsCellStyle} title={schedule}>
                    <div style={jobsTruncatedTextStyle(180)}>{schedule}</div>
                  </td>
                  <JobRunSummaryCells run={run} started={started} expected={expected} t={t} noRunLabel={t('never_run')} />
                  <td style={jobsCellStyle} onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
                    <span style={{ display: 'flex', gap: 6, justifyContent: 'flex-end', flexWrap: 'nowrap', whiteSpace: 'nowrap' }}>
                      {/* #3808: every job shows [Sandbox ▶] [Debug ▶] ▶. Sandbox and Debug are offered
                          only by a job whose diagnostic path exists; ▶ is the plain run of all gyms. */}
                      {(['sandbox', 'debug'] as const).map((mode) => {
                        const offered = item.manual && item.diagnostics;
                        const off = !offered || busy;
                        const title = !item.manual ? t('run_not_manual')
                          : !item.diagnostics ? t('run_error_diagnostics_not_supported')
                          : busy ? t('running') : t(`run_${mode}_title`);
                        return (
                          <button
                            key={mode}
                            type="button"
                            style={{ ...secondaryBtnSmall, opacity: off ? 0.5 : 1, cursor: off ? 'not-allowed' : 'pointer' }}
                            disabled={off}
                            aria-label={t(`run_${mode}_aria`, { job: label })}
                            title={title}
                            onClick={() => runNow(item.job, mode)}
                          >
                            {t(`run_${mode}`)} <span aria-hidden="true">▶</span>
                          </button>
                        );
                      })}
                      <button
                        type="button"
                        style={{ ...primaryBtnSmall(), opacity: !item.manual || busy ? 0.5 : 1, cursor: !item.manual || busy ? 'not-allowed' : 'pointer' }}
                        disabled={!item.manual || busy}
                        aria-label={t('run_now_aria', { job: label })}
                        title={item.manual ? (busy ? t('running') : t('run_now_title')) : t('run_not_manual')}
                        onClick={() => runNow(item.job)}
                      >
                        {busy ? '…' : <span aria-hidden="true">▶</span>}
                      </button>
                    </span>
                  </td>
                </tr>
                {fb && (
                  <tr>
                    <td colSpan={COLUMNS} style={{ padding: '0 16px 10px 48px' }}>
                      <p role={fb.tone === 'bad' ? 'alert' : 'status'} style={{
                        margin: 0, fontSize: 13, color: fb.tone === 'bad' ? JOBS_ERROR_TEXT : JOBS_SUCCESS_TEXT,
                      }}>{t(fb.key)}</p>
                    </td>
                  </tr>
                )}
                {expanded && (
                  <tr>
                    <td colSpan={COLUMNS} style={jobsExpandedCellStyle}>
                      <div style={jobsExpandedBodyStyle}>
                        {run
                          ? <JobRunLog run={run} t={t} started={started} />
                          : <p style={{ margin: 0, color: JOBS_MUTED_TEXT }}>{t('never_run_log')}</p>}
                      </div>
                    </td>
                  </tr>
                )}
              </React.Fragment>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
