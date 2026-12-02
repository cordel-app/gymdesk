import { describe, it, expect } from 'vitest';
import { strFromU8, unzipSync } from 'fflate';
import en from '../../locales/base/en.json';
import es from '../../locales/base/es.json';
import ca from '../../locales/base/ca.json';
import type { JobRun } from '../lib/jobRuns';
import { manualRunErrorKey } from '../lib/jobRuns';
import {
  JOB_REPORT_COLUMNS, type JobReportResponse, type JobReportRow,
  gymScopeLabel, jobReportFileName, jobReportPath, jobReportRowCells, jobReportSheets, reportColumnLabelKey,
} from '../lib/jobReport';
import { buildXlsxWorkbook } from '../lib/xlsxWorkbook';

const t = (k: string) => (en.job_runs as Record<string, string>)[k] ?? `!${k}`;

function run(over: Partial<JobRun> = {}): JobRun {
  return {
    id: 'job_run_log:42', job: 'promotion_lifecycle', status: 'completed',
    started_at: '2026-12-02T06:00:00Z', finished_at: '2026-12-02T06:00:03Z', duration_seconds: 3,
    http_status: 200, error_summary: null, details: { expired: 1 },
    mode: 'sandbox', gym_scope: { id: 'g-1', name: 'Gym One' }, report_available: true,
    ...over,
  };
}

function row(over: Partial<JobReportRow> = {}): JobReportRow {
  return {
    gym_id: 'g-1', gym_name: 'Gym One', member_id: null, member_name: null,
    entity_name: 'Spring', entity_id: '7', related_entity_name: null, related_entity_id: null,
    process_status: 'processed', amount: null, provider_status: null, provider_message: null,
    internal_message: 'Would expire',
    ...over,
  };
}

describe('Job run report workbook (#3808)', () => {
  it('lays a row out in the issue’s column order, blank where a field does not apply', () => {
    expect(JOB_REPORT_COLUMNS).toEqual([
      'gym', 'member', 'entity_name', 'entity_id', 'related_entity_name', 'related_entity_id',
      'process_status', 'amount', 'provider_status', 'provider_message', 'internal_message',
    ]);
    expect(jobReportRowCells(row(), t)).toEqual([
      'Gym One', '', 'Spring', '7', '', '', 'Processed', '', '', '', 'Would expire',
    ]);
    expect(jobReportRowCells(row({ amount: 29.99, process_status: 'failed' }), t)[7]).toBe(29.99);
  });

  it('names the scope: the gym, or All gyms', () => {
    expect(gymScopeLabel(run(), t)).toBe('Gym One');
    expect(gymScopeLabel(run({ gym_scope: null }), t)).toBe('All gyms');
  });

  it('builds an Execution sheet with the run’s metadata and a Report sheet', () => {
    const report: JobReportResponse = { run: run(), amount: 'eur', rows: [row({ amount: 10 })] };
    const sheets = jobReportSheets(report, { t, started: '02/12/2026 07:00', finished: '02/12/2026 07:00' });
    expect(sheets.map((s) => s.name)).toEqual(['Execution', 'Report']);
    const meta = Object.fromEntries(sheets[0].rows.map((r) => [r[0], r[1]]));
    expect(meta).toMatchObject({
      Job: t('job_promotion_lifecycle'), 'Execution ID': 'job_run_log:42', 'Execution mode': 'Sandbox',
      'Gym scope': 'Gym One', Started: '02/12/2026 07:00', 'Entities evaluated': 1,
    });
    expect(meta.Note).toBe(t('report_sandbox_note'));
    expect(sheets[1].header).toEqual(JOB_REPORT_COLUMNS.map((c) => t(reportColumnLabelKey(c))));
    expect(sheets[1].formats![7]).toBe('eur');

    const bytes = buildXlsxWorkbook(sheets);
    const files = unzipSync(bytes);
    expect(strFromU8(files['xl/workbook.xml'])).toContain('<sheet name="Report" sheetId="2" r:id="rId2"/>');
    const report2 = strFromU8(files['xl/worksheets/sheet2.xml']);
    expect(report2).toContain('<c r="H2" s="2"><v>10</v></c>');
    expect(strFromU8(files['xl/styles.xml'])).toContain('numFmtId="164"');
    expect(strFromU8(files['[Content_Types].xml'])).toContain('/xl/worksheets/sheet2.xml');
  });

  it('an empty report is still a valid workbook that says so', () => {
    const sheets = jobReportSheets({ run: run({ mode: 'debug' }), amount: null, rows: [] }, { t, started: '', finished: '' });
    expect(sheets[1].rows).toEqual([[t('report_empty')]]);
    expect(sheets[0].rows.some((r) => r[0] === 'Note')).toBe(false);
    expect(Object.keys(unzipSync(buildXlsxWorkbook(sheets)))).toContain('xl/worksheets/sheet2.xml');
  });

  it('downloads that exact execution', () => {
    expect(jobReportPath('job_run_log:42')).toBe('/platform/job-runs/runs/job_run_log%3A42/report');
    expect(jobReportFileName(run())).toBe('promotion_lifecycle-job_run_log-42-sandbox.xlsx');
  });

  it('words the two new refusals', () => {
    expect(manualRunErrorKey('diagnostics_not_supported')).toBe('run_error_diagnostics_not_supported');
    expect(manualRunErrorKey('invalid_gym')).toBe('run_error_invalid_gym');
  });

  it('every key the report and the controls use exists in en, es and ca', () => {
    const keys = [
      ...JOB_REPORT_COLUMNS.map(reportColumnLabelKey),
      'report_status_processed', 'report_status_skipped', 'report_status_failed',
      'mode_debug', 'mode_sandbox', 'all_gyms', 'gym_scope', 'run_debug', 'run_sandbox',
      'report_download', 'field_mode', 'field_gym_scope', 'report_sandbox_note', 'report_empty',
      'run_error_diagnostics_not_supported', 'run_error_invalid_gym',
    ];
    for (const locale of [en, es, ca]) {
      const ns = locale.job_runs as Record<string, string>;
      for (const k of keys) expect(ns[k], k).toBeTruthy();
    }
  });
});
