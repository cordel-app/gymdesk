import { Router, Request, Response } from 'express';
import { db } from '../infra/db';
import { recordNotifications } from '../infra/notifications';
import { convertStartedReservations } from './service-reservation';
import { expireCarts } from './cart-expiry';
import { submitPendingVerifactuRecords } from './verifactu-submission';
import { JobReport, finishJobRun, startJobRun } from '../infra/job-run-log';
import { jobRunOptionsFromHeaders, type JobRunOptions } from '../domain/jobDiagnostics';
import { buildJobMetrics, sumJobMetrics } from '../domain/jobRuns';
import {
  BOOKING_REMINDER_LEAD_MINUTES,
  BOOKING_REMINDER_MAX_PER_RUN,
  groupRemindersByGym,
  reminderCandidatesParams,
  reminderNotificationRow,
  reminderCandidatesSql,
  type ReminderCandidate,
} from '../domain/bookingReminders';

/**
 * #1113 §2: the scheduled runner that raises the 2-hour training reminder.
 *
 * System-wide, like the other scheduled jobs: it walks every gym's upcoming
 * bookings in one statement and is authenticated by the `X-Internal-Secret`
 * header rather than a Clerk session, which is why it is mounted outside
 * `tenantContext` (`app.ts`). A timer inside the API process would run once per
 * replica; "no new infrastructure" is this codebase's standing answer to that
 * (see `recurring-bookings.ts`), so the trigger is a GitHub Actions workflow —
 * `.github/workflows/booking-reminder-run.yml`.
 *
 * **It shares `INTERNAL_JOBS_SECRET`** with every other internal job route (one
 * secret for the whole scheduler, they are all the same API). Unset, the route
 * answers `401` and no reminder is ever raised, which is why it is a
 * `docs/go-to-production.md` item rather than an optional extra.
 *
 * **Execution history (#1996)** is `job_run_log`, one row per invocation, written
 * by `startJobRun()`/`finishJobRun()`; it guards nothing.
 *
 * **No run log.** `claimRun()`/`finishRun()` (#780) enforce *one completed run
 * per UTC date* for the two runs that move money and book slots; this one is
 * the opposite shape — it must run many times a day, and running it again five
 * minutes later is a no-op by construction, because a reminder already written
 * is what takes a booking out of the candidate set (§5). A date-keyed guard
 * would therefore silence every reminder but the first pass of the day. Two
 * overlapping passes are serialised by nothing and need to be: the worst case
 * is a duplicate row for a booking whose reminder landed between the two
 * `SELECT`s, which is why the cadence is minutes apart rather than seconds and
 * why the insert is awaited (`recordNotifications`) instead of fire-and-forget.
 *
 * **No audit rows.** `recordAudit()` needs `req.tenantCtx` and returns early
 * without it, and there is no actor to attribute this to — the same reason the
 * nightly billing run records its work as `billing_events` rather than audit
 * entries. The alert row itself is the record that the member was told.
 *
 * **No feature-flag check.** A reminder is not a capability a gym opts into: it
 * is about a booking that already exists, made through a calendar the gym had
 * switched on at the time. A gym with no bookings in the window simply has no
 * candidates, which is the same answer a flag would give and one fewer thing
 * that can silently stop a member being told about a training they are
 * expected at.
 */
export const bookingRemindersRouter = Router();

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
 * POST /booking-reminders/run
 * Raises one `booking_reminder_2h` alert per active booking whose occurrence
 * starts within the next two hours and that has none yet.
 * Auth: X-Internal-Secret header (INTERNAL_JOBS_SECRET env var).
 *
 * Answers `{ candidates, created, gyms, lead_minutes, capped }` — the counters
 * the workflow reads (#778's rule: a run that could not do its job has to be
 * visible in the body, because `curl -sf` alone only sees the status).
 * `candidates: 0` is the ordinary answer for most passes and is not a failure.
 * `capped` says the pass hit `BOOKING_REMINDER_MAX_PER_RUN` and the next one has
 * work left, which is information rather than an error.
 */
bookingRemindersRouter.post('/run', async (req: Request, res: Response) => {
  if (!checkInternalSecret(req, res)) return;
  const options = jobRunOptionsFromHeaders(req.headers as Record<string, unknown>);
  if (options.mode) return diagnosticRun(req, res, options);

  const jobRunId = await startJobRun('booking_reminders');
  try {
    const { rows } = await db.query(
      reminderCandidatesSql(),
      reminderCandidatesParams(),
    );
    const candidates = rows as ReminderCandidate[];
    const byGym = groupRemindersByGym(candidates);

    let created = 0;
    const failures: { gym_id: string; error: string }[] = [];
    for (const [gymId, notifications] of byGym) {
      // One gym's failure must not cost every other gym's reminders: the alert
      // is per member and there is nothing transactional about a log.
      try {
        created += await recordNotifications(gymId, notifications);
      } catch (err) {
        failures.push({ gym_id: gymId, error: (err as Error).message });
      }
    }

    // #2604: the same pass turns the reservations of events that have started
    // into consumptions. Idempotent per booking, so it needs no run-log slot
    // for the reason the reminders do not; a failure here must not cost reminders.
    let conversion: Awaited<ReturnType<typeof convertStartedReservations>> | null = null;
    try {
      conversion = await convertStartedReservations();
    } catch (err) {
      failures.push({ gym_id: '*', error: `event-start conversion: ${(err as Error).message}` });
    }

    // #2477 stage 2 / #3274: a cart past its two hours is expired by this pass
    // too, so an abandoned cart is gone within a quarter of an hour rather than
    // at the next twice-daily billing cleanup (which keeps its own call).
    // `expireCarts()` is the one Purchase-level sweep (each cart in its own
    // transaction, re-checked under its locks), so a repeated or overlapping
    // pass expires nothing twice; a failure here must not cost reminders.
    // `drafts_expired` keeps counting the Product Set Drafts it discarded.
    let draftsExpired: number | null = null;
    try {
      draftsExpired = (await expireCarts()).productSets;
    } catch (err) {
      failures.push({ gym_id: '*', error: `draft expiry: ${(err as Error).message}` });
    }

    // #2648 stage 4: the same pass submits pending VERI*FACTU records to the
    // AEAT. Invoicing never waits for it; a record AEAT could not take is
    // retried with back-off on a later pass, so a temporary AEAT outage is not a
    // failure of this run. Only an unexpected error (a gym's pass throwing) is.
    let verifactu: Awaited<ReturnType<typeof submitPendingVerifactuRecords>> | null = null;
    try {
      verifactu = await submitPendingVerifactuRecords();
      for (const f of verifactu.failures) failures.push({ gym_id: f.gym_id, error: `verifactu: ${f.error}` });
    } catch (err) {
      failures.push({ gym_id: '*', error: `verifactu: ${(err as Error).message}` });
    }

    const body = {
      ...(verifactu ? {
        verifactu: {
          gyms: verifactu.gyms, batches: verifactu.batches, records_sent: verifactu.records_sent,
          accepted: verifactu.accepted, accepted_with_errors: verifactu.accepted_with_errors,
          rejected: verifactu.rejected, rejected_locally: verifactu.rejected_locally,
          retry_pending: verifactu.retry_pending, blocked: verifactu.blocked,
        },
      } : {}),
      ...(draftsExpired != null ? { drafts_expired: draftsExpired } : {}),
      ...(conversion ? { reservations_consumed: conversion.consumed, reservations_released: conversion.released } : {}),
      candidates: candidates.length,
      created,
      gyms: byGym.size,
      lead_minutes: BOOKING_REMINDER_LEAD_MINUTES,
      capped: candidates.length >= BOOKING_REMINDER_MAX_PER_RUN,
      ...(failures.length > 0 ? { failures } : {}),
    };
    // #3009: each category is counted by what it considered. Reminders: candidates, of which
    // `created` were written. The other categories' selections are their own filters, so what
    // they report changing is what they considered.
    const metrics = sumJobMetrics([
      buildJobMetrics(created, candidates.length - created),
      buildJobMetrics((conversion?.consumed ?? 0) + (conversion?.released ?? 0)),
      buildJobMetrics(draftsExpired ?? 0),
      buildJobMetrics(verifactu?.records_sent ?? 0),
    ]);
    req.log.info(body, 'booking reminder run');
    await finishJobRun(jobRunId, 'completed', { httpStatus: 200, details: { ...body, metrics } });
    res.json(body);
  } catch (err) {
    await finishJobRun(jobRunId, 'failed', { httpStatus: 500, error: err });
    req.log.error({ err: (err as Error).message }, 'booking reminder run failed');
    res.status(500).json({ error: 'Internal server error' });
  }
});

/** When a candidate's occurrence starts, as the report states it (UTC). */
function startsAtText(value: string | Date): string {
  return value instanceof Date ? value.toISOString() : String(value);
}

/**
 * #3808 stage 6: the Debug / Sandbox run. It selects the bookings owed a 2-hour reminder
 * exactly as the scheduled pass does (`reminderCandidatesSql()`), limited to the gym scope
 * when one is given, and writes one report row per booking: Processed when the reminder was
 * raised (Debug) or would be (Sandbox), Failed when the gym's insert failed (Debug).
 *
 * Debug raises the reminders through `recordNotifications()`, the scheduled pass's own writer,
 * so the alert row and its push copy are the real ones. Sandbox has no write path: no
 * `member_notifications` row is inserted and therefore no push is sent.
 *
 * Neither mode runs the scheduled pass's other sweeps (reservation conversion, cart expiry,
 * VERI*FACTU submission): they are not booking reminders, they take no gym scope, and the next
 * scheduled pass (every 15 minutes) runs them as before.
 */
async function diagnosticRun(req: Request, res: Response, options: JobRunOptions): Promise<void> {
  const sandbox = options.mode === 'sandbox';
  const jobRunId = await startJobRun('booking_reminders', options);
  const report = new JobReport(jobRunId);
  try {
    const { rows } = await db.query(
      reminderCandidatesSql(BOOKING_REMINDER_MAX_PER_RUN, { gymScoped: options.gymId != null }),
      reminderCandidatesParams(BOOKING_REMINDER_LEAD_MINUTES, options.gymId),
    );
    const candidates = rows as ReminderCandidate[];

    const byGym = new Map<string, ReminderCandidate[]>();
    for (const c of candidates) byGym.set(c.gym_id, [...(byGym.get(c.gym_id) ?? []), c]);

    let created = 0;
    let failed = 0;
    for (const [gymId, gymCandidates] of byGym) {
      let error: string | null = null;
      if (!sandbox) {
        try {
          created += await recordNotifications(gymId, gymCandidates.map(reminderNotificationRow));
        } catch (err) {
          error = (err as Error).message;
          failed += gymCandidates.length;
        }
      }
      for (const c of gymCandidates) {
        const when = startsAtText(c.starts_at);
        await report.add({
          gym_id: c.gym_id,
          gym_name: c.gym_name ?? null,
          member_id: c.member_id,
          member_name: c.member_name ?? null,
          entity_name: c.title,
          entity_id: c.calendar_event_id,
          related_entity_name: null,
          related_entity_id: null,
          process_status: error ? 'failed' : 'processed',
          amount: null,
          provider_status: null,
          provider_message: null,
          internal_message: error
            ? `Reminder not raised: ${error}`
            : `${sandbox ? 'Would raise' : 'Raised'} the 2-hour reminder for the session starting ${when}${sandbox ? ' (no alert written, no push sent)' : ''}`,
        });
      }
    }
    await report.flush();

    const raised = sandbox ? candidates.length : created;
    const result = {
      candidates: candidates.length,
      created: sandbox ? 0 : created,
      gyms: byGym.size,
      lead_minutes: BOOKING_REMINDER_LEAD_MINUTES,
      capped: candidates.length >= BOOKING_REMINDER_MAX_PER_RUN,
      mode: options.mode,
    };
    // A gym whose insert failed costs that gym's reminders only, as on the scheduled pass,
    // which still completes (#1113): its rows say Failed and the counter says how many.
    const body = { ...result, ...(failed > 0 ? { failed } : {}) };
    const metrics = buildJobMetrics(raised, candidates.length - raised);
    await finishJobRun(jobRunId, 'completed', { httpStatus: 200, details: { ...body, metrics } });
    req.log.info({ ...body, gym: options.gymId }, 'booking reminder diagnostic run');
    res.json(body);
  } catch (err) {
    await report.flush();
    await finishJobRun(jobRunId, 'failed', { httpStatus: 500, error: err });
    req.log.error({ err: (err as Error).message }, 'booking reminder diagnostic run failed');
    res.status(500).json({ error: 'Internal server error' });
  }
}
