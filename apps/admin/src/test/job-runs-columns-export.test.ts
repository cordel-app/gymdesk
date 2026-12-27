import { describe, it, expect } from 'vitest';
import { strFromU8, unzipSync } from 'fflate';
import en from '../../locales/base/en.json';
import es from '../../locales/base/es.json';
import ca from '../../locales/base/ca.json';
import {
  JOB_RUN_DEFAULT_COLUMNS, JOB_RUN_OPTIONAL_COLUMNS, type JobRun,
  fetchAllJobRuns, jobRunColumnLabelKey, jobRunExportRow, jobRunsExportFileName, overdueExportRow, type OverdueJob,
  optionalColumnValue, parseStoredJobRunColumns, toggleJobRunColumn, visibleJobRunColumns,
} from '../lib/jobRuns';
import { buildXlsx, columnLetter, xmlEscape } from '../lib/xlsxWorkbook';

function run(over: Partial<JobRun> = {}): JobRun {
  return {
    id: 'billing_run:1', job: 'billing_run', status: 'completed', started_at: '2026-11-20T02:00:00Z',
    finished_at: '2026-11-20T02:01:05Z', duration_seconds: 65, http_status: null, error_summary: null,
    details: { processed: 10, succeeded: 7, failed: 1, waived: 2, run_date: '2026-11-20' },
    result: 'warning', issues: ['failed_records'],
    metrics: { processed: 10, created: 0, updated: 8, skipped: 1, failed: 1, deleted: 0 },
    ...over,
  };
}

describe('Jobs optional columns (#3171)', () => {
  it('keeps the defaults and appends the selection in declaration order', () => {
    expect(visibleJobRunColumns([])).toEqual([...JOB_RUN_DEFAULT_COLUMNS]);
    expect(visibleJobRunColumns(['warnings', 'succeeded'])).toEqual([...JOB_RUN_DEFAULT_COLUMNS, 'succeeded', 'warnings']);
  });

  it('adds and hides a column without touching the others', () => {
    const one = toggleJobRunColumn([], 'waived');
    expect(one).toEqual(['waived']);
    expect(toggleJobRunColumn(toggleJobRunColumn(one, 'succeeded'), 'waived')).toEqual(['succeeded']);
  });

  it('reads back only known columns from storage', () => {
    expect(parseStoredJobRunColumns('["notified","bogus","succeeded"]')).toEqual(['succeeded', 'notified']);
    // #4534: a selection stored before Processed, Created, Skipped and Failed stopped being optional.
    expect(parseStoredJobRunColumns('["processed","created","skipped","failed","waived"]')).toEqual(['waived']);
    expect(parseStoredJobRunColumns('not json')).toEqual([]);
    expect(parseStoredJobRunColumns(null)).toEqual([]);
  });

  it('takes values from the run and answers null where none was recorded', () => {
    const r = run();
    expect(optionalColumnValue(r, 'succeeded')).toBe(7);
    expect(optionalColumnValue(r, 'waived')).toBe(2);
    expect(optionalColumnValue(r, 'run_date')).toBe('2026-11-20');
    expect(optionalColumnValue(r, 'notified')).toBeNull();
    expect(optionalColumnValue(r, 'http_status')).toBeNull();
    expect(optionalColumnValue(run({ http_status: 200 }), 'http_status')).toBe(200);
  });

  it('has a heading for every column in every language', () => {
    for (const msgs of [en, es, ca]) {
      for (const c of [...JOB_RUN_DEFAULT_COLUMNS, ...JOB_RUN_OPTIONAL_COLUMNS]) {
        expect((msgs as any).job_runs[jobRunColumnLabelKey(c)], c).toBeTruthy();
      }
      for (const k of ['columns', 'columns_settings', 'columns_optional', 'status_overdue', 'delay_hint', 'export_excel', 'exporting', 'export_failed']) {
        expect((msgs as any).job_runs[k], k).toBeTruthy();
      }
    }
  });
});

describe('Jobs and Log history columns (#4534)', () => {
  it('shows Expected, Started At, Delay, Duration, Status and RetCode apart, then one column per outcome metric', () => {
    expect([...JOB_RUN_DEFAULT_COLUMNS]).toEqual([
      'job', 'description', 'expected', 'date', 'delay', 'duration', 'status', 'result', 'created', 'updated', 'skipped', 'failed', 'deleted',
    ]);
  });

  it('never offers Processed', () => {
    expect([...JOB_RUN_DEFAULT_COLUMNS, ...JOB_RUN_OPTIONAL_COLUMNS]).not.toContain('processed');
  });

  it('labels the date column Started At and no metric heading says Items', () => {
    expect((en as any).job_runs.col_date).toBe('Started At');
    for (const msgs of [en, es, ca]) {
      for (const c of ['created', 'updated', 'skipped', 'failed', 'deleted'] as const) {
        expect((msgs as any).job_runs[jobRunColumnLabelKey(c)]).not.toMatch(/items|elementos|elements/i);
      }
    }
  });
});

describe('Jobs Excel export (#3171)', () => {
  const t = (k: string) => (en as any).job_runs[k] ?? k;

  it('writes exactly the visible columns, with an em dash where a value is missing', () => {
    const cols = visibleJobRunColumns(['notified', 'warnings']);
    const row = jobRunExportRow(run({ delay_minutes: 30 }), cols, { t, started: () => '20/11/2026 03:00', expected: () => '20/11/2026 02:30' });
    expect(row).toHaveLength(cols.length);
    expect(row[0]).toBe(t('job_billing_run'));
    expect(row.slice(2, 6)).toEqual(['20/11/2026 02:30', '20/11/2026 03:00', '30 min', '1m 05s']);
    expect(row[6]).toBe(t('status_completed'));
    expect(row[7]).toBe(t('result_warning'));
    expect(row.slice(8, 13)).toEqual([0, 8, 1, 1, 0]);
    expect(row[13]).toBe('—');
    expect(row[14]).toBe(t('issue_failed_records'));
    expect(jobRunExportRow(run({ metrics: null, result: null }), cols, { t, started: () => '', expected: () => '—' }).slice(7, 13))
      .toEqual(['—', '—', '—', '—', '—', '—']);
  });

  it('reads every page matching the filters, not only the current one', async () => {
    const queries: string[] = [];
    const runs = Array.from({ length: 230 }, (_, i) => run({ id: `r${i}` }));
    const late: OverdueJob = { job: 'billing_run', expected_at: '2026-11-22T06:00:00Z', delay_minutes: 135 };
    const all = await fetchAllJobRuns({ job: 'billing_run', status: 'failed', from: '2026-11-01', to: '2026-11-22' }, async (q) => {
      queries.push(q);
      const p = new URLSearchParams(q);
      const offset = Number(p.get('offset'));
      return { items: runs.slice(offset, offset + Number(p.get('limit'))), overdue: offset === 0 ? [late] : [], total: runs.length, limit: 100, offset };
    });
    expect(all.runs).toHaveLength(230);
    expect(all.overdue).toEqual([late]);
    expect(queries).toHaveLength(3);
    expect(queries[0]).toBe('job=billing_run&status=failed&from=2026-11-01&to=2026-11-22&limit=100&offset=0');
  });

  it('writes an overdue job as the table shows it: due time, delay and status, nothing run yet', () => {
    const late: OverdueJob = { job: 'billing_run', expected_at: '2026-11-22T06:00:00Z', delay_minutes: 135 };
    const row = overdueExportRow(late, visibleJobRunColumns(['http_status']), { t, started: () => '', expected: () => '22/11/2026 07:00' });
    expect(row[0]).toBe(t('job_billing_run'));
    expect(row.slice(2, 8)).toEqual(['22/11/2026 07:00', '—', '135 min', '—', t('status_overdue'), '—']);
    expect(row.slice(8)).toEqual(['—', '—', '—', '—', '—', '—']);
  });

  it('builds a workbook whose header row is the visible headings', () => {
    const bytes = buildXlsx('Jobs', ['Job', 'Failed'], [['Billing <run> & co', 3], ['x', null]]);
    const files = unzipSync(bytes);
    expect(Object.keys(files)).toEqual(expect.arrayContaining(['[Content_Types].xml', 'xl/workbook.xml', 'xl/worksheets/sheet1.xml', 'xl/styles.xml', '_rels/.rels']));
    const sheet = strFromU8(files['xl/worksheets/sheet1.xml']);
    expect(sheet).toContain('<c r="A1" s="1" t="inlineStr"><is><t xml:space="preserve">Job</t></is></c>');
    expect(sheet).toContain('<c r="B2"><v>3</v></c>');
    expect(sheet).toContain('Billing &lt;run&gt; &amp; co');
    expect(sheet).toContain('<c r="B3"/>');
  });

  it('names columns and escapes text like Excel expects', () => {
    expect(columnLetter(0)).toBe('A');
    expect(columnLetter(25)).toBe('Z');
    expect(columnLetter(26)).toBe('AA');
    expect(xmlEscape('a\u0001"b')).toBe('a&quot;b');
  });

  it('names the file after the applied range', () => {
    expect(jobRunsExportFileName({ job: '', status: '', from: '2026-11-15', to: '2026-11-22' })).toBe('jobs-2026-11-15_2026-11-22.xlsx');
    expect(jobRunsExportFileName({ job: '', status: '', from: '', to: '' })).toBe('jobs.xlsx');
  });
});
