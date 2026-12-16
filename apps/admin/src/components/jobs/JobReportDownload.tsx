'use client';

import React, { useState } from 'react';
import { useApiClient } from '@/lib/apiClient';
import { useGymFormatSettings } from '@/lib/useGymFormatSettings';
import { formatGymDateTime } from '@/lib/gymFormat';
import { secondaryBtnSmall } from '@/components/formChrome';
import { buildXlsxWorkbook, XLSX_MIME } from '@/lib/xlsxWorkbook';
import {
  type JobReportResponse, jobReportFileName, jobReportPath, jobReportSheets,
} from '@/lib/jobReport';
import type { JobRun } from '@/lib/jobRuns';
import { JOBS_ERROR_TEXT } from './jobsTableChrome';

/**
 * #3808 — Download on an expanded Debug / Sandbox run: reads that execution's report (never
 * a later run's) and hands the browser an .xlsx built from it.
 */
export function JobReportDownload({ run, t }: { run: JobRun; t: (k: string, v?: any) => string }) {
  const { apiFetch } = useApiClient();
  const fmt = useGymFormatSettings();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  async function download() {
    setBusy(true);
    setFailed(false);
    try {
      const report = (await apiFetch(jobReportPath(run.id))) as JobReportResponse;
      const sheets = jobReportSheets(report, {
        t: (k) => t(k),
        started: formatGymDateTime(report.run.started_at, fmt),
        finished: report.run.finished_at ? formatGymDateTime(report.run.finished_at, fmt) : '—',
      });
      const bytes = buildXlsxWorkbook(sheets);
      const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: XLSX_MIME }));
      const a = document.createElement('a');
      a.href = url;
      a.download = jobReportFileName(report.run);
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
      <button
        type="button"
        style={{ ...secondaryBtnSmall, opacity: busy ? 0.5 : 1 }}
        disabled={busy}
        onClick={download}
      >
        {busy ? t('report_downloading') : t('report_download')}
      </button>
      {failed && <span role="alert" style={{ color: JOBS_ERROR_TEXT, fontSize: 13 }}>{t('report_download_failed')}</span>}
    </span>
  );
}
