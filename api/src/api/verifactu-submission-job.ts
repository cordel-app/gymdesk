import { Router, Request, Response } from 'express';
import { JobReport, finishJobRun, startJobRun } from '../infra/job-run-log';
import { buildOutcomeMetrics, type JobMetrics } from '../domain/jobRuns';
import { jobRunOptionsFromHeaders, type JobReportProcessStatus, type JobRunOptions } from '../domain/jobDiagnostics';
import {
  countDueRecords, planPendingVerifactuSubmission, submitPendingVerifactuRecords,
  type DueRecord, type RecordRunOutcome, type RecordRunResult, type SubmissionSummary,
} from './verifactu-submission';

/**
 * #4528: the nightly VERI*FACTU submission job (`verifactu_submission`).
 *
 * The shape of every other system job: system-wide, mounted outside `tenantContext` behind
 * the internal-run limiter, authenticated by `INTERNAL_JOBS_SECRET`, fired by its own
 * workflow (`.github/workflows/verifactu-submission.yml`) through the admin relay, startable
 * from Cordel → Jobs (`SYSTEM_JOBS`), with its history in `job_run_log`. Until #4528 the
 * same pass ran inside the 15-minute booking reminder run.
 *
 * One call is one pass of `submitPendingVerifactuRecords()`: at most one batch per gym,
 * because AEAT's TiempoEsperaEnvio forbids a gym's next batch until it has elapsed. A backlog
 * larger than one batch is drained by the workflow, which calls again while the pass sent
 * something and `remaining` records are due, waiting `wait_seconds` between calls — so no
 * HTTP request holds a connection open across AEAT's wait. Every guard of the pass is kept:
 * chain order, the `FOR UPDATE` + `sending` claim (two overlapping calls cannot send one
 * record twice), the stale-`sending` resend and the retry back-off (a record whose
 * `next_attempt_at` has not come is not due and stays for a later night).
 *
 * The unit counted is the VERI*FACTU record (`verifactuSubmissionMetrics()`).
 */
export const verifactuSubmissionRouter = Router();

function checkInternalSecret(req: Request, res: Response): boolean {
  const secret = req.headers['x-internal-secret'];
  const expected = process.env.INTERNAL_JOBS_SECRET;
  if (!expected || secret !== expected) {
    res.status(401).json({ error: 'Unauthorized' });
    return false;
  }
  return true;
}

/** The standard outcome a record's run outcome counts as. */
export function metricOutcomeOf(outcome: RecordRunOutcome | null): 'updated' | 'failed' | 'skipped' {
  if (outcome === 'accepted' || outcome === 'accepted_with_errors') return 'updated';
  if (outcome === 'rejected' || outcome === 'rejected_locally' || outcome === 'retry_pending') return 'failed';
  return 'skipped';
}

/**
 * #4528: the job's standard metrics, with the VERI*FACTU record as the unit. A record is
 * processed when it was due as the pass started or the pass sent it (a not-yet-due record
 * travels in its gym's batch when an earlier one in the chain is due — `claimBatch()`), and
 * it is counted once:
 *  - `updated`: AEAT accepted it (`accepted`, `accepted_with_errors`);
 *  - `failed`: AEAT rejected it, local validation rejected it, or it could not be delivered
 *    and waits for its retry (`retry_pending`), or its gym's pass threw (`failedGyms`);
 *  - `skipped`: evaluated and not sent — its gym blocked, its chain held, past the batch.
 * Nothing is created or deleted. Gyms and batches are diagnostics, never the unit.
 */
export function verifactuSubmissionMetrics(
  due: Pick<DueRecord, 'id' | 'gym_id'>[],
  outcomes: Map<number, Pick<RecordRunResult, 'outcome'>>,
  failedGyms: ReadonlySet<string> = new Set(),
): JobMetrics {
  const counts = { updated: 0, failed: 0, skipped: 0 };
  const seen = new Set<number>();
  for (const r of due) {
    seen.add(r.id);
    const o = outcomes.get(r.id)?.outcome ?? null;
    counts[o === null && failedGyms.has(r.gym_id) ? 'failed' : metricOutcomeOf(o)] += 1;
  }
  for (const [id, o] of outcomes) {
    if (!seen.has(id)) counts[metricOutcomeOf(o.outcome)] += 1;
  }
  return buildOutcomeMetrics(counts);
}

/** The body a pass answers: the domain diagnostics, what is left and how long to wait. */
function passBody(s: SubmissionSummary, remaining: number, metrics: JobMetrics) {
  return {
    processed: metrics.processed,
    gyms: s.gyms,
    batches: s.batches,
    records_sent: s.records_sent,
    accepted: s.accepted,
    accepted_with_errors: s.accepted_with_errors,
    rejected: s.rejected,
    rejected_locally: s.rejected_locally,
    retry_pending: s.retry_pending,
    blocked: s.blocked,
    remaining,
    wait_seconds: s.wait_seconds,
    metrics,
    ...(s.failures.length > 0 ? { failures: s.failures } : {}),
  };
}

/**
 * POST /verifactu-submission/run
 * Auth: X-Internal-Secret header (INTERNAL_JOBS_SECRET env var).
 * Answers `{ processed, gyms, batches, records_sent, accepted, accepted_with_errors, rejected,
 * rejected_locally, retry_pending, blocked, remaining, wait_seconds, metrics, failures? }`.
 * `remaining` counts the records still due after the pass (the same predicate the pass
 * selects with), so the workflow knows whether another pass has work; `wait_seconds` is AEAT's
 * longest stated wait this pass (`null` when nothing was sent). A gym's failure is a
 * `failures[]` entry and its records count as failed; the run still completes.
 */
verifactuSubmissionRouter.post('/run', async (req: Request, res: Response) => {
  if (!checkInternalSecret(req, res)) return;
  const options = jobRunOptionsFromHeaders(req.headers as Record<string, unknown>);
  if (options.mode === 'sandbox') return sandboxRun(req, res, options);

  const debug = options.mode === 'debug';
  const jobRunId = await startJobRun('verifactu_submission', debug ? options : undefined);
  const report = debug ? new JobReport(jobRunId) : null;
  try {
    const summary = await submitPendingVerifactuRecords({ gymId: debug ? options.gymId : null });
    const failedGyms = new Set(summary.failures.map((f) => f.gym_id));
    const metrics = verifactuSubmissionMetrics(summary.due, summary.outcomes, failedGyms);
    const remaining = await countDueRecords(debug ? options.gymId : null);
    const body = { ...passBody(summary, remaining, metrics), ...(debug ? { mode: options.mode } : {}) };

    if (report) {
      const blocked = new Map(summary.blocked.map((b) => [b.gym_id, b.reason]));
      const gymErrors = new Map(summary.failures.map((f) => [f.gym_id, f.error]));
      const names = new Map(summary.due.map((r) => [r.gym_id, r.gym_name]));
      const dueIds = new Set(summary.due.map((r) => r.id));
      for (const r of summary.due) {
        await report.add(reportRow(r.gym_id, r.gym_name, r.id, r.invoice_number,
          summary.outcomes.get(r.id) ?? null, blocked.get(r.gym_id) ?? null, gymErrors.get(r.gym_id) ?? null));
      }
      for (const [id, o] of summary.outcomes) {
        if (!dueIds.has(id)) await report.add(reportRow(o.gym_id, names.get(o.gym_id) ?? null, id, o.invoice_number, o, null, null));
      }
      await report.flush();
    }

    req.log.info({ ...body, blocked: summary.blocked.length }, 'verifactu submission run');
    await finishJobRun(jobRunId, 'completed', { httpStatus: 200, details: body });
    res.json(body);
  } catch (err) {
    if (report) await report.flush();
    await finishJobRun(jobRunId, 'failed', { httpStatus: 500, error: err });
    req.log.error({ err: (err as Error).message }, 'verifactu submission run failed');
    res.status(500).json({ error: 'Internal server error' });
  }
});

const OUTCOME_TEXT: Record<RecordRunOutcome, string> = {
  accepted: 'Accepted by the AEAT',
  accepted_with_errors: 'Accepted by the AEAT with errors',
  rejected: 'Rejected by the AEAT',
  rejected_locally: 'Rejected by local validation; not sent',
  retry_pending: 'Not delivered to the AEAT; retried after its back-off',
};

function processStatus(o: 'updated' | 'failed' | 'skipped'): JobReportProcessStatus {
  return o === 'updated' ? 'processed' : o;
}

/** One Debug report row: a record the pass evaluated and what became of it. */
function reportRow(
  gymId: string, gymName: string | null, recordId: number, invoiceNumber: string,
  result: RecordRunResult | null, block: string | null, gymError: string | null,
) {
  const outcome = result?.outcome ?? null;
  const status = outcome === null && gymError ? 'failed' : metricOutcomeOf(outcome);
  const internal = outcome
    ? OUTCOME_TEXT[outcome]
    : gymError ? `Gym pass failed: ${gymError}`
      : block ? `Not sent: the gym is blocked (${block})`
        : 'Not sent this pass: held behind an earlier record of the chain or past the batch';
  return {
    gym_id: gymId,
    gym_name: gymName,
    member_id: null,
    member_name: null,
    entity_name: invoiceNumber,
    entity_id: recordId,
    related_entity_name: null,
    related_entity_id: null,
    process_status: processStatus(status),
    amount: null,
    provider_status: outcome,
    provider_message: result && (result.code || result.description)
      ? [result.code, result.description].filter(Boolean).join(': ')
      : null,
    internal_message: internal,
  };
}

/**
 * #4528: the Sandbox run. It evaluates the same due records with the same gym checks and
 * batch selection (`planPendingVerifactuSubmission()`) and writes one report row per record,
 * but sends nothing to the AEAT and writes no VERI*FACTU row. Metrics use the same
 * definitions as a real pass, as a prediction: a record that would be sent is `updated`,
 * one local validation would reject is `failed`, the rest `skipped`.
 */
async function sandboxRun(req: Request, res: Response, options: JobRunOptions): Promise<void> {
  const jobRunId = await startJobRun('verifactu_submission', options);
  const report = new JobReport(jobRunId);
  try {
    const planned = await planPendingVerifactuSubmission({ gymId: options.gymId });
    const counts = { updated: 0, failed: 0, skipped: 0 };
    for (const p of planned) {
      const status = p.plan === 'send' ? 'updated' : p.plan === 'reject_locally' ? 'failed' : 'skipped';
      counts[status] += 1;
      await report.add({
        gym_id: p.record.gym_id,
        gym_name: p.record.gym_name,
        member_id: null,
        member_name: null,
        entity_name: p.record.invoice_number,
        entity_id: p.record.id,
        related_entity_name: null,
        related_entity_id: null,
        process_status: processStatus(status),
        amount: null,
        provider_status: null,
        provider_message: null,
        internal_message: p.plan === 'send'
          ? 'Would be sent to the AEAT in the gym\'s next batch (nothing sent)'
          : p.plan === 'reject_locally' ? `Would be rejected by local validation: ${p.reason}`
            : p.plan === 'blocked' ? `Would not be sent: the gym is blocked (${p.reason})`
              : 'Would not be sent this pass: held behind an earlier record of the chain or past the batch',
      });
    }
    await report.flush();
    const metrics = buildOutcomeMetrics(counts);
    const gyms = new Set(planned.map((p) => p.record.gym_id));
    const blocked = [...new Map(planned.filter((p) => p.plan === 'blocked')
      .map((p) => [p.record.gym_id, { gym_id: p.record.gym_id, reason: p.reason }])).values()];
    const body = {
      processed: metrics.processed,
      gyms: gyms.size,
      would_send: counts.updated,
      would_reject_locally: counts.failed,
      blocked,
      metrics,
      mode: options.mode,
    };
    await finishJobRun(jobRunId, 'completed', { httpStatus: 200, details: body });
    req.log.info({ ...body, gym: options.gymId }, 'verifactu submission sandbox run');
    res.json(body);
  } catch (err) {
    await report.flush();
    await finishJobRun(jobRunId, 'failed', { httpStatus: 500, error: err });
    req.log.error({ err: (err as Error).message }, 'verifactu submission sandbox run failed');
    res.status(500).json({ error: 'Internal server error' });
  }
}
