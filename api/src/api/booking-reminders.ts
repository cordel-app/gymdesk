import { Router, Request, Response } from 'express';
import { db } from '../infra/db';
import { recordNotifications } from '../infra/notifications';
import { JobReport, finishJobRun, startJobRun } from '../infra/job-run-log';
import { jobRunOptionsFromHeaders, type JobRunOptions } from '../domain/jobDiagnostics';
import { buildOutcomeMetrics, type JobMetrics } from '../domain/jobRuns';
import {
  BOOKING_REMINDER_LEAD_MINUTES,
  BOOKING_REMINDER_MAX_PER_RUN,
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
 * `tenantContext` (`app.ts`). The API's own clock starts it every 15 minutes
 * (`job-timer.ts`); `.github/workflows/booking-reminder-run.yml` is a second trigger.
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
 * passes that write never overlap (`db.withNamedLock()`): the second waits, so
 * it reads the reminders the first one wrote and no member is told twice.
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
 * #4527: the job's standard metrics, counted per reminder candidate — one booking owed its
 * 2-hour reminder — never per gym:
 *  - `created`: its reminder notification was written (Sandbox: would be written);
 *  - `failed`: its gym's insert failed, so its reminder was not written.
 * Nothing is updated, skipped or deleted, so `processed = created + failed`. A candidate whose
 * insert failed stays a candidate and the next pass retries it.
 */
export function reminderMetrics(created: number, failed: number): JobMetrics {
  return buildOutcomeMetrics({ created, failed });
}

/** When a candidate's occurrence starts, as the report states it (UTC). */
function startsAtText(value: string | Date): string {
  return value instanceof Date ? value.toISOString() : String(value);
}

/**
 * POST /booking-reminders/run
 * Raises one `booking_reminder_2h` alert per active booking whose occurrence
 * starts within the next two hours and that has none yet — and nothing else (#4527):
 * reservation conversion is its own job (#4529), VERI*FACTU submission is its own job (#4528)
 * and cart expiry is Billing Cleanup's (`POST /billing/cleanup`), besides the per-owner expiry
 * every cart read runs first.
 * Auth: X-Internal-Secret header (INTERNAL_JOBS_SECRET env var).
 *
 * Answers `{ processed, created, failed, lead_minutes, capped, max_per_run, metrics, failures?,
 * mode? }` — the counters the workflow reads (#778's rule: a run that could not do its job has
 * to be visible in the body, because `curl -sf` alone only sees the status). `processed: 0` is
 * the ordinary answer for most passes and is not a failure. `capped` says the pass hit
 * `BOOKING_REMINDER_MAX_PER_RUN` and the next one has work left, which is information rather
 * than an error. A gym whose insert failed is a `failures[]` entry and its candidates count as
 * failed; the run still completes, so one gym's failure costs only that gym's reminders.
 *
 * The scheduled pass, Debug and Sandbox (#3808 stage 6) are one code path with one definition
 * of the counters. Debug and Sandbox may be limited to one gym and write one report row per
 * candidate; Debug raises the reminders through `recordNotifications()`, the scheduled pass's
 * own writer, so the alert row and its push copy are the real ones; Sandbox has no write path —
 * no `member_notifications` row is inserted and therefore no push is sent.
 */
bookingRemindersRouter.post('/run', async (req: Request, res: Response) => {
  if (!checkInternalSecret(req, res)) return;
  const options = jobRunOptionsFromHeaders(req.headers as Record<string, unknown>);
  if (options.mode === 'sandbox') return runPass(req, res, options);
  try {
    const ran = await db.withNamedLock('booking-reminders', LOCK_WAIT_SECONDS, () => runPass(req, res, options));
    if (!ran) res.status(429).json({ error: 'run_in_progress' });
  } catch (err) {
    req.log.error({ err: (err as Error).message }, 'booking reminder run failed');
    if (!res.headersSent) res.status(500).json({ error: 'Internal server error' });
  }
});

/** How long a pass waits for another one to finish; a pass takes seconds. */
const LOCK_WAIT_SECONDS = 30;

async function runPass(req: Request, res: Response, options: JobRunOptions): Promise<void> {
  const sandbox = options.mode === 'sandbox';

  const jobRunId = await startJobRun('booking_reminders', options.mode ? options : undefined);
  const report = options.mode ? new JobReport(jobRunId) : null;
  try {
    const { rows } = await db.query(
      reminderCandidatesSql(BOOKING_REMINDER_MAX_PER_RUN, { gymScoped: options.gymId != null }),
      reminderCandidatesParams(BOOKING_REMINDER_LEAD_MINUTES, options.gymId),
    );
    const candidates = rows as ReminderCandidate[];

    // Grouping by gym is only how the rows are written (`recordNotifications()` takes one gym's
    // rows at a time); it is not a counter of this job.
    const byGym = new Map<string, ReminderCandidate[]>();
    for (const c of candidates) byGym.set(c.gym_id, [...(byGym.get(c.gym_id) ?? []), c]);

    let created = 0;
    let failed = 0;
    const failures: { gym_id: string; error: string }[] = [];
    for (const [gymId, gymCandidates] of byGym) {
      let error: string | null = null;
      if (sandbox) {
        created += gymCandidates.length;
      } else {
        // One gym's failure must not cost every other gym's reminders: the alert
        // is per member and there is nothing transactional about a log.
        try {
          const written = await recordNotifications(gymId, gymCandidates.map(reminderNotificationRow));
          created += written;
          // A multi-row INSERT writes all or nothing; should it ever answer fewer rows, the
          // missing candidates are failed rather than vanishing from the totals.
          failed += gymCandidates.length - written;
        } catch (err) {
          error = (err as Error).message;
          failed += gymCandidates.length;
          failures.push({ gym_id: gymId, error });
        }
      }
      if (report) {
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
    }
    if (report) await report.flush();

    const metrics = reminderMetrics(created, failed);
    const body = {
      processed: metrics.processed,
      created: metrics.created,
      failed: metrics.failed,
      lead_minutes: BOOKING_REMINDER_LEAD_MINUTES,
      capped: candidates.length >= BOOKING_REMINDER_MAX_PER_RUN,
      max_per_run: BOOKING_REMINDER_MAX_PER_RUN,
      metrics,
      ...(options.mode ? { mode: options.mode } : {}),
      ...(failures.length > 0 ? { failures } : {}),
    };
    req.log.info({ ...body, metrics: undefined, gym: options.gymId }, 'booking reminder run');
    await finishJobRun(jobRunId, 'completed', { httpStatus: 200, details: body });
    res.json(body);
  } catch (err) {
    if (report) await report.flush();
    await finishJobRun(jobRunId, 'failed', { httpStatus: 500, error: err });
    req.log.error({ err: (err as Error).message }, 'booking reminder run failed');
    res.status(500).json({ error: 'Internal server error' });
  }
}
