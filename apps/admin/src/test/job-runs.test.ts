import { describe, it, expect } from 'vitest';
import en from '../../locales/base/en.json';
import es from '../../locales/base/es.json';
import ca from '../../locales/base/ca.json';
import {
  JOB_RUN_JOBS, JOB_RUN_STATUSES, defaultJobRunFilters, detailEntries, filtersError, formatDuration,
  formatHttpStatus, jobLabelKey, metricCellValue, metricsSummary, jobRunsQuery, pageCount, statusLabelKey, statusTone,
} from '../lib/jobRuns';

describe('Jobs page decisions (#1996 stage 3)', () => {
  it('defaults to the last 7 UTC days, today included', () => {
    const f = defaultJobRunFilters(new Date('2026-10-24T23:30:00Z'));
    expect(f).toEqual({ job: '', status: '', from: '2026-10-18', to: '2026-10-24' });
  });

  it('leaves empty filters out of the query and always pages', () => {
    const q = jobRunsQuery({ job: 'billing_run', status: '', from: '2026-10-18', to: '' }, 25);
    expect(q).toBe('job=billing_run&from=2026-10-18&limit=25&offset=25');
  });

  it('refuses an inverted range before sending it', () => {
    expect(filtersError({ job: '', status: '', from: '2026-10-24', to: '2026-10-18' })).toBe('range');
    expect(filtersError({ job: '', status: '', from: '2026-10-18', to: '2026-10-18' })).toBeNull();
  });

  it('shows durations, and an em dash where there is none', () => {
    expect(formatDuration(null)).toBe('—');
    expect(formatDuration(42)).toBe('42s');
    expect(formatDuration(65)).toBe('1m 05s');
    expect(formatDuration(3720)).toBe('1h 02m');
  });

  it('never invents an exit code: HTTP status or an em dash', () => {
    expect(formatHttpStatus(200)).toBe('200');
    expect(formatHttpStatus(null)).toBe('—');
  });

  it('tones statuses and lists details without blanks', () => {
    expect(statusTone('failed')).toBe('bad');
    expect(statusTone('completed')).toBe('ok');
    expect(statusTone('skipped')).toBe('neutral');
    expect(detailEntries({ processed: 3, note: null, x: { a: 1 } })).toEqual([
      { key: 'processed', value: '3' }, { key: 'x', value: '{"a":1}' },
    ]);
    expect(pageCount(0)).toBe(1);
    expect(pageCount(26)).toBe(2);
  });

  it('has a label in every language for every job, status and fixed key', () => {
    for (const dict of [en, es, ca] as any[]) {
      const ns = dict.job_runs;
      for (const j of JOB_RUN_JOBS) expect(ns[jobLabelKey(j)], j).toBeTruthy();
      for (const s of JOB_RUN_STATUSES) expect(ns[statusLabelKey(s)], s).toBeTruthy();
      expect(ns[jobLabelKey('nope')]).toBeTruthy();
      expect(ns[statusLabelKey('nope')]).toBeTruthy();
      expect(dict.nav.jobs).toBeTruthy();
    }
  });
});

import { jobDescriptionKey as _jd, resultLabelKey as _rl } from '@/lib/jobRuns';
describe('job descriptions and result chip (#2156)', () => {
  it('every job has a description key and unknown ones none', () => {
    expect(_jd('billing_run')).toBe('job_desc_billing_run');
    expect(_jd('nope')).toBeNull();
  });
  it('renders no chip for an undetermined result', () => {
    expect(_rl('warning')).toBe('result_warning');
    expect(_rl(null)).toBeNull();
    expect(_rl(undefined)).toBeNull();
  });
});

describe('Jobs table metrics (#3009)', () => {
  it('shows each metric count, 0 for a counter an older response omits, and nothing where no metrics were kept', () => {
    expect(metricCellValue({ metrics: { processed: 5, updated: 2, skipped: 3 } }, 'updated')).toBe(2);
    expect(metricCellValue({ metrics: { processed: 5, updated: 2, skipped: 3 } }, 'deleted')).toBe(0);
    expect(metricCellValue({ metrics: { processed: 9, created: 0, updated: 0, skipped: 0, failed: 0, deleted: 9 } }, 'deleted')).toBe(9);
    expect(metricCellValue({ metrics: null }, 'updated')).toBeNull();
    expect(metricCellValue({}, 'failed')).toBeNull();
    expect(metricCellValue(null, 'created')).toBeNull();
  });
  it('summarises processed, updated and skipped, and nothing without metrics', () => {
    expect(metricsSummary({ metrics: { processed: 5, updated: 2, skipped: 3 } })).toEqual([
      { key: 'processed', value: 5 }, { key: 'updated', value: 2 }, { key: 'skipped', value: 3 },
    ]);
    expect(metricsSummary({ metrics: null })).toBeNull();
  });
  it('adds Created, Failed and Deleted in the standard order only when the run counted any (#3804)', () => {
    expect(metricsSummary({ metrics: { processed: 9, created: 0, updated: 0, skipped: 0, failed: 0, deleted: 9 } })).toEqual([
      { key: 'processed', value: 9 }, { key: 'updated', value: 0 }, { key: 'skipped', value: 0 }, { key: 'deleted', value: 9 },
    ]);
    expect(metricsSummary({ metrics: { processed: 6, created: 1, updated: 1, skipped: 1, failed: 1, deleted: 2 } })!.map((e) => e.key))
      .toEqual(['processed', 'created', 'updated', 'skipped', 'failed', 'deleted']);
  });
  it('words the columns and the summary in every locale', () => {
    for (const l of [en, es, ca] as any[]) {
      for (const k of ['col_job', 'col_description', 'col_updated', 'col_date', 'col_duration', 'col_status', 'col_result',
        'col_created', 'col_skipped', 'col_failed', 'col_deleted',
        'summary_processed', 'summary_updated', 'summary_skipped',
        'summary_created', 'summary_failed', 'summary_deleted']) {
        expect(typeof l.job_runs[k]).toBe('string');
      }
    }
  });
});

describe('#3471 Jobs tab helpers', async () => {
  const lib = await import('@/lib/jobRuns');
  it('opens on Log history, with Jobs as the second tab', () => {
    expect(lib.DEFAULT_JOBS_PAGE_TAB).toBe('log_history');
    expect(lib.JOBS_PAGE_TABS.map((x) => x.id)).toEqual(['log_history', 'jobs']);
  });
  it('words every manual-start refusal, and anything else generically', () => {
    expect(lib.manualRunErrorKey('job_already_running')).toBe('run_error_already_running');
    expect(lib.manualRunErrorKey('manual_run_not_supported')).toBe('run_error_not_supported');
    expect(lib.manualRunErrorKey('not_configured')).toBe('run_error_not_configured');
    expect(lib.manualRunErrorKey('job_failed')).toBe('run_error_job_failed');
    expect(lib.manualRunErrorKey(undefined)).toBe('run_error_generic');
  });
});
