import { Router, Request, Response } from 'express';
import { JobReport, finishJobRun, startJobRun } from '../infra/job-run-log';
import { buildOutcomeMetrics, type JobMetrics } from '../domain/jobRuns';
import { jobRunOptionsFromHeaders, type JobReportProcessStatus } from '../domain/jobDiagnostics';
import {
  EVENT_START_CONVERSION_MAX_PER_RUN,
  conversionMetricOutcome,
  convertStartedReservations,
  type ReservationConversionOutcome,
  type ReservationConversionRow,
} from './service-reservation';

/**
 * #4529: the Professional Service reservation conversion job (`service_reservation_conversion`).
 *
 * The shape of every other system job: system-wide, mounted outside `tenantContext` behind
 * the internal-run limiter, authenticated by `INTERNAL_JOBS_SECRET`, fired every 15 minutes
 * by its own workflow (`.github/workflows/service-reservation-conversion.yml`) through the
 * admin relay, startable from Cordel → Jobs (`SYSTEM_JOBS`) with Debug and Sandbox, with its
 * history in `job_run_log`. Until #4529 the same pass ran inside the 15-minute Booking
 * Reminders run.
 *
 * One call is one pass of `convertStartedReservations()` (`service-reservation.ts`), the one
 * implementation of the event-start conversion. No run-log claim: each reservation is
 * re-read `FOR UPDATE` in its own transaction, so a repeated or overlapping pass converts
 * nothing twice.
 *
 * The unit counted is the Professional Service reservation (`conversionMetrics()`).
 */
export const serviceReservationConversionRouter = Router();

function checkInternalSecret(req: Request, res: Response): boolean {
  const secret = req.headers['x-internal-secret'];
  const expected = process.env.INTERNAL_JOBS_SECRET;
  if (!expected || secret !== expected) {
    res.status(401).json({ error: 'Unauthorized' });
    return false;
  }
  return true;
}

/**
 * #4529: the job's standard metrics, one per reservation evaluated:
 *  - `updated`: converted (`consumed`) or, when the occurrence no longer requires a service, `released`;
 *  - `skipped`: the member has no balance (left untouched), or another pass settled it first;
 *  - `failed`: its conversion threw and rolled back.
 * Nothing is created or deleted.
 */
export function conversionMetrics(rows: Pick<ReservationConversionRow, 'outcome'>[]): JobMetrics {
  const counts = { updated: 0, skipped: 0, failed: 0 };
  for (const r of rows) counts[conversionMetricOutcome(r.outcome)] += 1;
  return buildOutcomeMetrics(counts);
}

function countOf(rows: ReservationConversionRow[], o: ReservationConversionOutcome): number {
  return rows.filter((r) => r.outcome === o).length;
}

const MESSAGES: Record<ReservationConversionOutcome, [real: string, sandbox: string]> = {
  consumed: ['Converted: one unit of the member\'s balance was consumed', 'Would convert: one unit of the member\'s balance would be consumed (nothing written)'],
  released: ['Released: the session no longer requires a Professional Service', 'Would release: the session no longer requires a Professional Service (nothing written)'],
  no_balance: ['No balance to consume: the reservation was left as it is', 'No balance to consume: the reservation would be left as it is'],
  already_settled: ['Already settled by another pass or by the family\'s shared unit', 'Already settled by another pass or by the family\'s shared unit'],
  failed: ['Conversion failed', 'Conversion would fail'],
};

function processStatus(o: ReservationConversionOutcome): JobReportProcessStatus {
  const m = conversionMetricOutcome(o);
  return m === 'updated' ? 'processed' : m;
}

/**
 * POST /service-reservation-conversion/run
 * Auth: X-Internal-Secret header (INTERNAL_JOBS_SECRET env var).
 * Answers `{ processed, consumed, released, no_balance, already_settled, failed, capped, metrics,
 * failures? }`. A reservation whose conversion failed is a `failures[]` entry and counts as
 * failed; the run still completes. Debug converts within the gym scope and writes a report
 * row per reservation; Sandbox reports the same outcomes and writes nothing.
 */
serviceReservationConversionRouter.post('/run', async (req: Request, res: Response) => {
  if (!checkInternalSecret(req, res)) return;
  const options = jobRunOptionsFromHeaders(req.headers as Record<string, unknown>);
  const sandbox = options.mode === 'sandbox';

  const jobRunId = await startJobRun('service_reservation_conversion', options.mode ? options : undefined);
  const report = options.mode ? new JobReport(jobRunId) : null;
  try {
    const result = await convertStartedReservations({ gymId: options.gymId, dryRun: sandbox });
    const metrics = conversionMetrics(result.rows);
    const failures = result.rows
      .filter((r) => r.outcome === 'failed')
      .map((r) => ({ gym_id: r.gym_id, reservation_id: r.reservation_id, error: r.error }));
    const body = {
      processed: metrics.processed,
      consumed: countOf(result.rows, 'consumed'),
      released: countOf(result.rows, 'released'),
      no_balance: countOf(result.rows, 'no_balance'),
      already_settled: countOf(result.rows, 'already_settled'),
      failed: metrics.failed,
      capped: result.capped,
      max_per_run: EVENT_START_CONVERSION_MAX_PER_RUN,
      metrics,
      ...(options.mode ? { mode: options.mode } : {}),
      ...(failures.length > 0 ? { failures } : {}),
    };

    if (report) {
      for (const r of result.rows) {
        const [real, dry] = MESSAGES[r.outcome];
        await report.add({
          gym_id: r.gym_id,
          gym_name: r.gym_name,
          member_id: r.member_id,
          member_name: r.member_name,
          entity_name: r.event_title,
          entity_id: r.calendar_event_id,
          related_entity_name: r.professional_service_name,
          related_entity_id: r.professional_service_id,
          process_status: processStatus(r.outcome),
          amount: null,
          provider_status: null,
          provider_message: null,
          internal_message: `${sandbox ? dry : real} (reservation #${r.reservation_id}, session starting ${r.starts_at})${r.error ? `: ${r.error}` : ''}`,
        });
      }
      await report.flush();
    }

    req.log.info({ ...body, metrics: undefined, gym: options.gymId }, 'service reservation conversion run');
    await finishJobRun(jobRunId, 'completed', { httpStatus: 200, details: body });
    res.json(body);
  } catch (err) {
    if (report) await report.flush();
    await finishJobRun(jobRunId, 'failed', { httpStatus: 500, error: err });
    req.log.error({ err: (err as Error).message }, 'service reservation conversion run failed');
    res.status(500).json({ error: 'Internal server error' });
  }
});
