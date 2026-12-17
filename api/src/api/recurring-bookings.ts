import { SYSTEM_ACTOR } from '../domain/auditActor';
import { Router, Request, Response } from 'express';
import { db } from '../infra/db';
import { RunLogTable, claimRun, finishRun, recordSkippedRun } from '../infra/run-log';
import { isFeatureEnabled } from '../infra/featureFlags';
import { recordNotifications } from '../infra/notifications';
import {
  SkipNotification,
  SlotRunReport,
  planSkipNotifications,
  skipNotificationKey,
} from '../domain/personalTrainingSlots';
import {
  bookSelectedSlots,
  describeSlotRun,
  loadProjection,
  loadSelections,
} from './member-personal-training-slots';
import { settlePrebookings } from './prebookings';
import { bookingHorizonEndDate } from '../domain/prebooking';
import { JobReport, finishJobRun, startJobRun } from '../infra/job-run-log';
import { jobRunOptionsFromHeaders, type JobRunOptions } from '../domain/jobDiagnostics';
import { buildOutcomeMetrics } from '../domain/jobRuns';
import { bookingOccurrenceKey, countPassOutcomes, settledForMember } from '../domain/recurringBookingMetrics';
import { plannedSlotRun, recurringBookingReportRows } from '../domain/recurringBookingReport';
import { MANUAL_RUN_HEADER, MANUAL_RUN_HEADER_VALUE } from '../domain/systemJobs';

/**
 * #647 stage 4: the rolling 2-month Personal Training booking window.
 *
 *   POST /recurring-bookings/run
 *
 * §4 asks for a task that "continuously maintains a 2-month booking window" for
 * every Member with recurring slots. The issue thread's Q4 answer settles what
 * "task" means here:
 *
 *   > it should be a daily activity at night. System will check how sessions
 *   > are pre-booked and will book whatever needed to maintain 2 months.
 *
 * and Q5 settles what it does about the dates it cannot take:
 *
 *   > What we could do is that the night scheduler when trying to book the new
 *   > calendar_events, can publish an alert into the membership app informing
 *   > that the booking on May 1st could not be completed because it is a
 *   > festivity or the gym is closed or it was already booked by another event.
 *
 * **It is an endpoint, not an in-process scheduler.** `POST /billing/run` is
 * the precedent: the API exposes the run, something external (a cron, a
 * Kubernetes CronJob, a GitHub Action) fires it nightly, and the same
 * X-Internal-Secret header authenticates it. Putting a timer inside the API
 * process would misbehave the moment the API runs more than one replica — each
 * would run its own copy of the job — and "no new infrastructure" is the
 * codebase's standing answer to that question.
 *
 * **The window moves, the work does not accumulate.** Nothing here tracks how
 * far a Member has been booked. Each run re-projects the next two months from
 * *now* and books whatever is free and not already held — so yesterday's run
 * covering up to the 30th and today's covering up to the 1st differ by exactly
 * the dates that have newly come into range. §4's "creates only missing
 * bookings" and "does not create duplicates" therefore fall out of the
 * projection rather than out of bookkeeping that could drift.
 *
 * Every booking rule stays where it was: `bookSelectedSlots()` is the very
 * function `POST /members/:id/personal-training-slots/book` runs, so capacity,
 * waitlist mode, #481 eligibility, package-credit debiting and the §5
 * Professional Service re-check happen exactly once in the codebase.
 */
export const recurringBookingsRouter = Router();

/**
 * #780: the run history this job claims a row in, mirroring `POST
 * /billing/run`'s guard exactly — one **completed** run per UTC date, with a
 * short `in_progress` lock instead of a 23-hour window.
 *
 * The 23-hour rule this replaces had the same two defects here as there: a
 * cron that fired 22.5 h after a late one was refused (and this job's missed
 * day means a member's rolling window silently stops two months out), and a
 * run that died half way held the lock for the rest of the day. Unlike
 * billing, a second run would not double-charge anyone — the job is idempotent
 * by construction — so the guard exists to stop two runs walking the same
 * members at once, not to protect money, which is exactly what the
 * `in_progress` half of the new guard does.
 */
const RECURRING_BOOKING_RUN_LOG: RunLogTable = 'recurring_booking_run_log';

/** The flag the Member-facing slot endpoints are mounted behind (see app.ts). */
const FEATURE_KEY = 'organization.professional_services';

/**
 * Notifications are deduped against what the job already told this Member.
 * The lookback only has to cover the window the job can alert about — two
 * months — with room to spare for a run that was paused and resumed.
 */
const NOTIFICATION_LOOKBACK_DAYS = 120;

function checkInternalSecret(req: Request, res: Response): boolean {
  const secret = req.headers['x-internal-secret'];
  const expected = process.env.INTERNAL_JOBS_SECRET;
  if (!expected || secret !== expected) {
    res.status(401).json({ error: 'Unauthorized' });
    return false;
  }
  return true;
}

/** (gym, member) pairs that have at least one stored weekly pattern. */
interface RunTarget {
  gym_id: string;
  member_id: number;
}

/**
 * Members to walk.
 *
 * Driven by `member_recurring_slots` rather than by `members`: a Member without
 * a stored pattern has nothing to maintain, and on a platform of any size the
 * ones who do are a small minority. Soft-deleted members *and* soft-deleted
 * gyms are excluded, so the job never keeps filling a closed gym's calendar —
 * `member_recurring_slots` cascades on a hard delete, but a soft-deleted gym's
 * rows are all still there.
 *
 * `limit` is a safety valve, not a page size: there is no cursor, so a capped
 * run walks the same first N members every night and never reaches the rest.
 * The nightly run therefore passes none, and an operator who caps a run should
 * expect exactly that prefix.
 */
async function loadRunTargets(
  gymId: string | null,
  memberId: number | null,
  limit: number | null,
): Promise<RunTarget[]> {
  const where: string[] = ['m.deleted_at IS NULL', 'g.deleted_at IS NULL'];
  const params: unknown[] = [];
  if (gymId) {
    where.push('mrs.gym_id = ?');
    params.push(gymId);
  }
  if (memberId) {
    where.push('mrs.member_id = ?');
    params.push(memberId);
  }
  const { rows } = await db.query<RunTarget>(
    `SELECT DISTINCT mrs.gym_id, mrs.member_id
       FROM member_recurring_slots mrs
       JOIN members m ON m.id = mrs.member_id AND m.gym_id = mrs.gym_id
       JOIN gyms g ON g.id = mrs.gym_id
      WHERE ${where.join(' AND ')}
      ORDER BY mrs.gym_id ASC, mrs.member_id ASC
      ${limit === null ? '' : `LIMIT ${limit}`}`,
    params,
  );
  return rows.map((r) => ({ gym_id: String(r.gym_id), member_id: Number(r.member_id) }));
}

/**
 * Alerts this Member has already been sent, as `skipNotificationKey()` values.
 *
 * #3804: read from `recurring_booking_skip_notices` (one row per alerted slot and
 * date, written beside the alert) rather than from the alert rows themselves: the
 * daily retention job deletes every alert older than 30 days, and a date this run
 * alerts about can be up to two months away, so reading the alerts back would alert
 * the same date twice. The ledger keeps a row until its date has passed.
 *
 * The alert rows still inside the lookback are read too, so an alert whose ledger
 * row failed to be written (the two writes are not one transaction) is still not
 * sent twice while the alert exists.
 *
 * Read per member rather than per gym: the window is two months of a handful of
 * weekly slots, so this is tens of rows.
 */
async function loadSentNotificationKeys(gymId: string, memberId: number): Promise<Set<string>> {
  const { rows } = await db.query<{ slot_key: string | null; date: string | null }>(
    `SELECT slot_key, DATE_FORMAT(skip_date, '%Y-%m-%d') AS date
       FROM recurring_booking_skip_notices
      WHERE gym_id = ? AND member_id = ?
     UNION ALL
     SELECT payload ->> '$.slot_key' AS slot_key,
            payload ->> '$.date'     AS date
       FROM member_notifications
      WHERE gym_id = ? AND member_id = ?
        AND type = 'recurring_booking_skipped'
        AND created_at >= DATE_SUB(UTC_TIMESTAMP(), INTERVAL ? DAY)`,
    [gymId, memberId, gymId, memberId, NOTIFICATION_LOOKBACK_DAYS],
  );
  const keys = new Set<string>();
  for (const row of rows) {
    if (row.slot_key && row.date) keys.add(skipNotificationKey(row.slot_key, row.date));
  }
  return keys;
}

/**
 * #3804: records the (slot, date) pairs just alerted, so the dedupe outlives the
 * alert rows. INSERT IGNORE: a pair already recorded is not an error.
 */
async function recordSkipNotices(
  gymId: string,
  memberId: number,
  notifications: SkipNotification[],
): Promise<void> {
  if (notifications.length === 0) return;
  const values = notifications.map(() => '(?, ?, ?, ?)').join(', ');
  const params = notifications.flatMap((n) => [gymId, memberId, n.slot_key, n.date]);
  await db.query(
    `INSERT IGNORE INTO recurring_booking_skip_notices (gym_id, member_id, slot_key, skip_date) VALUES ${values}`,
    params,
  );
}

/**
 * Write the alerts for one Member.
 *
 * `entity_type`/`entity_id` point at the occurrence when there is one; a
 * `no_occurrence` date has nothing to point at, which is exactly why the
 * payload carries the slot and the date too. `title` is the field
 * `GET /me/notifications` and the member app already expect on every payload.
 */
async function writeSkipNotifications(
  gymId: string,
  memberId: number,
  notifications: SkipNotification[],
): Promise<number> {
  return recordNotifications(
    gymId,
    notifications.map((n) => ({
      memberId,
      type: 'recurring_booking_skipped' as const,
      entityType: n.calendar_event_id != null ? ('event' as const) : null,
      entityId: n.calendar_event_id,
      payload: {
        title: n.activity_type_name ?? n.professional_service_name ?? 'Personal Training',
        date: n.date,
        reason: n.reason,
        slot_key: n.slot_key,
        weekday: n.weekday,
        start_time: n.start_time,
        end_time: n.end_time,
        professional_service_name: n.professional_service_name,
        activity_type_name: n.activity_type_name,
      },
    })),
  );
}

/**
 * What one Member's pass produced, as the run report lists it. #4521: every counter but
 * `notified` counts booking occurrences (`domain/recurringBookingMetrics.ts`); `updated` is
 * this Member's Pre-booked sessions the run's settlement confirmed or released.
 */
interface MemberRunReport {
  gym_id: string;
  member_id: number;
  created: number;
  updated: number;
  skipped: number;
  failed: number;
  notified: number;
  /** Only present when `detail` was requested — the per-slot, per-date picture. */
  slots?: ReturnType<typeof describeSlotRun>;
  /** Set when the pass itself threw; the run continues with the next Member. */
  error?: string;
}

/**
 * Maintain the window for one Member: project, book what is free, alert on what
 * is not.
 *
 * Exported for the test suite and for any future targeted re-run. Never throws
 * for a reason the caller can do nothing about — the run has to survive one
 * Member's bad data.
 */
export async function runMemberRecurringBookings(
  gymId: string,
  memberId: number,
  detail = false,
  /** #4521: the occurrences this run's settlement already changed (`bookingOccurrenceKey()`). */
  settled: ReadonlySet<string> = new Set(),
): Promise<MemberRunReport> {
  const pass = await memberPass(gymId, memberId, false, settled);
  return {
    gym_id: gymId,
    member_id: memberId,
    created: pass.created,
    updated: settledForMember(settled, gymId, memberId),
    skipped: pass.skipped,
    failed: pass.failed,
    notified: pass.notified,
    ...(detail ? { slots: describeSlotRun(pass.slots) } : {}),
  };
}

/**
 * The occurrences settlement changed, collected while `settlePrebookings()` runs. A Sandbox run
 * does not settle, so it has none.
 */
async function settleAndCollect(scope: { gymId?: string }): Promise<{
  prebookings: Awaited<ReturnType<typeof settlePrebookings>>;
  settled: Set<string>;
}> {
  const settled = new Set<string>();
  const prebookings = await settlePrebookings(scope, (c) => {
    settled.add(bookingOccurrenceKey(c.gym_id, c.member_id, c.calendar_event_id));
  });
  return { prebookings, settled };
}

/** What one Member's pass did (or, in Sandbox, would do). */
interface MemberPass {
  created: number;
  skipped: number;
  failed: number;
  notified: number;
  slots: SlotRunReport[];
  /** The skip alerts written (or, in Sandbox, that would be written). */
  alerts: SkipNotification[];
}

/**
 * One Member's pass. The ordinary run and a Debug run book through `bookSelectedSlots()` and
 * write the skip alerts; a Sandbox pass (#3808 stage 5) reads the same selections, projection,
 * plan and sent-alert ledger and writes nothing: no booking, no alert, no ledger row.
 */
async function memberPass(
  gymId: string,
  memberId: number,
  sandbox: boolean,
  settled: ReadonlySet<string> = new Set(),
): Promise<MemberPass> {
  const empty: MemberPass = { created: 0, skipped: 0, failed: 0, notified: 0, slots: [], alerts: [] };

  const selections = await loadSelections(gymId, memberId);
  // A Member whose last selection was removed between the target query and here.
  if (selections.length === 0) return empty;

  const projection = await loadProjection(gymId, memberId, selections);
  const alreadySent = await loadSentNotificationKeys(gymId, memberId);

  if (sandbox) {
    const slots = plannedSlotRun(projection.days, selections, bookingHorizonEndDate(projection.timezone));
    const alerts = planSkipNotifications(slots, alreadySent);
    return {
      ...countPassOutcomes(gymId, memberId, slots, settled),
      notified: alerts.length,
      slots,
      alerts,
    };
  }

  const run = await bookSelectedSlots(gymId, memberId, selections, projection.days, SYSTEM_ACTOR);
  const notifications = planSkipNotifications(run.slots, alreadySent);
  const notified = await writeSkipNotifications(gymId, memberId, notifications);
  if (notified > 0) await recordSkipNotices(gymId, memberId, notifications);

  return {
    ...countPassOutcomes(gymId, memberId, run.slots, settled),
    notified,
    slots: run.slots,
    alerts: notified > 0 ? notifications : [],
  };
}

/**
 * POST /recurring-bookings/run
 *
 * Auth: X-Internal-Secret header (INTERNAL_JOBS_SECRET env var).
 *
 * #780 — a **full** run is guarded by the calendar, exactly as `POST
 * /billing/run` is: a run that already completed today (UTC) answers
 * `200 { skipped_reason: 'already_completed_today', run_date, …zeroed counters }`,
 * a run that started less than `STALE_RUN_MINUTES` ago and has not finished
 * answers `429`, and a run that crashed blocks nothing. A manual full run
 * (`MANUAL_RUN_HEADER`, Cordel → Jobs) is not refused because today's run
 * completed (#4567), only by the overlap. A **scoped** run
 * (`gym_id`/`member_id`) is a manual re-run and is never guarded.
 *
 * Body (all optional, all for operators rather than the nightly cron):
 *   gym_id     — restrict the run to one gym
 *   member_id  — restrict it to one Member (with or without gym_id)
 *   limit      — cap how many Members are walked (1..10000; default: no cap,
 *                since there is no cursor and a cap would strand the remainder)
 *   detail     — include each Member's per-date report in the response
 *
 * A *scoped* run (gym_id or member_id given) neither checks nor stamps the
 * rate limit: it is a targeted re-run after a fix, and refusing it because the
 * nightly job already ran would make the endpoint useless for the one case an
 * operator reaches for it. Only the unscoped run — the one the cron fires —
 * takes the lock.
 *
 * #4521 — every counter but `notified` counts **booking occurrences**
 * (`domain/recurringBookingMetrics.ts`): `processed = created + updated + skipped + failed`,
 * `updated` being the Pre-booked sessions settlement confirmed or released.
 * `members_processed` is how many Members were walked. Every unscoped call leaves
 * one row in `recurring_booking_run_log` carrying the HTTP status it answered: 200
 * `completed`, 500 `failed`, and a `skipped` row for a call refused because the
 * feature is off (403), today's run already completed (200) or another run is in
 * progress (429). A scoped re-run leaves none, as before.
 */
recurringBookingsRouter.post('/run', async (req: Request, res: Response) => {
  if (!checkInternalSecret(req, res)) return;
  const options = jobRunOptionsFromHeaders(req.headers as Record<string, unknown>);
  if (options.mode) return diagnosticRun(req, res, options);

  const body = (req.body ?? {}) as {
    gym_id?: unknown; member_id?: unknown; limit?: unknown; detail?: unknown;
  };

  const gymId = typeof body.gym_id === 'string' && body.gym_id.length > 0 ? body.gym_id : null;
  let memberId: number | null = null;
  if (body.member_id != null) {
    memberId = Number(body.member_id);
    if (!Number.isInteger(memberId) || memberId <= 0) {
      return res.status(400).json({ error: 'member_id must be a positive integer' });
    }
  }
  // No default cap: the job's whole point is that *every* member's window stays
  // two months deep, and `loadRunTargets` has no cursor — a default limit would
  // silently strand everyone past it, night after night, while `processed`
  // still looked healthy.
  let limit: number | null = null;
  if (body.limit != null) {
    limit = Number(body.limit);
    if (!Number.isInteger(limit) || limit <= 0 || limit > 10000) {
      return res.status(400).json({ error: 'limit must be an integer between 1 and 10000' });
    }
  }
  const detail = body.detail === true;
  const scoped = gymId !== null || memberId !== null;
  /** The `recurring_booking_run_log` row this call owns, for a full run. */
  let runId: number | null = null;

  try {
    // Turning the feature off has to stop the scheduler too, not just the UI —
    // otherwise bookings keep appearing for a feature nobody can see.
    if (!(await isFeatureEnabled(FEATURE_KEY))) {
      if (!scoped) await recordSkippedRun(RECURRING_BOOKING_RUN_LOG, 'feature_disabled', 403);
      return res.status(403).json({ error: 'Feature not available.' });
    }

    // A scoped run (one gym, one member) is a manual re-run and claims
    // nothing: it walks a subset nobody else is walking, and refusing it
    // because the night's full run succeeded would make it useless.
    if (!scoped) {
      // #4567: a run started from Cordel → Jobs is not refused because today's
      // run already completed, exactly as `POST /billing/run` (#3566); overlap
      // is still refused. The projection books only free, unbooked dates, so a
      // second full run the same day creates no duplicate.
      const manual = req.headers[MANUAL_RUN_HEADER] === MANUAL_RUN_HEADER_VALUE;
      const claim = await claimRun(RECURRING_BOOKING_RUN_LOG, new Date(), { allowAfterCompleted: manual });
      if (!claim.claimed) {
        if (claim.reason === 'already_completed_today') {
          // 200 with zeroed counters, for the reason `POST /billing/run` gives
          // in full: a refusal because the work is already done is not
          // something to alert on. `skipped_reason` rather than `skipped`,
          // because `skipped` is this run's own numeric counter for a date it
          // could not book (#647 Q5).
          req.log.info({ runDate: claim.runDate }, 'recurring-bookings/run: already completed today');
          await recordSkippedRun(RECURRING_BOOKING_RUN_LOG, 'already_completed_today', 200);
          return res.json({
            skipped_reason: 'already_completed_today',
            run_date: claim.runDate,
            processed: 0, created: 0, updated: 0, skipped: 0, failed: 0, notified: 0,
            members_processed: 0,
            members: [],
          });
        }
        await recordSkippedRun(RECURRING_BOOKING_RUN_LOG, 'in_progress', 429);
        req.log.warn({ startedAt: claim.startedAt }, 'recurring-bookings/run: another run is in progress');
        return res.status(429).json({
          error: 'A recurring booking run is already in progress',
          started_at: claim.startedAt,
        });
      }
      runId = claim.runId;
    }

    const targets = await loadRunTargets(gymId, memberId, limit);
    req.log.info({ count: targets.length, scoped }, 'recurring-bookings/run: members with recurring slots');

    // #3648: confirm Pre-booked sessions whose unit is now available before booking
    // new dates, so an earlier session takes a renewed unit first, and release those
    // whose credit is no longer due (stage 2).
    const { prebookings, settled } = await settleAndCollect({});

    const members: MemberRunReport[] = [];
    let created = 0;
    let skipped = 0;
    let failed = 0;
    let notified = 0;

    for (const target of targets) {
      try {
        const report = await runMemberRecurringBookings(target.gym_id, target.member_id, detail, settled);
        created += report.created;
        skipped += report.skipped;
        failed += report.failed;
        notified += report.notified;
        members.push(report);
      } catch (err) {
        // One Member's failure must not end the night's run — the next one may
        // be perfectly bookable, and a half-finished window is worse than a
        // reported one.
        const message = err instanceof Error ? err.message : String(err);
        req.log.error({ err, ...target }, 'recurring-bookings/run: member pass failed');
        // #4521: the pass is one failed operation; how many dates it would have reached is unknown.
        failed += 1;
        members.push({
          ...target, created: 0, updated: settledForMember(settled, target.gym_id, target.member_id),
          skipped: 0, failed: 1, notified: 0, error: message,
        });
      }
    }

    const metrics = buildOutcomeMetrics({ created, updated: settled.size, skipped, failed });
    if (runId !== null) {
      await finishRun(RECURRING_BOOKING_RUN_LOG, runId, 'completed', {
        processed: metrics.processed, created, updated: metrics.updated, skipped, failed, notified,
      }, { httpStatus: 200 });
    }

    res.json({
      processed: metrics.processed,
      created,
      updated: metrics.updated,
      skipped,
      failed,
      notified,
      members_processed: targets.length,
      prebookings,
      members,
    });
  } catch (err) {
    // Close the claimed row as `failed`, so a crash does not leave a run that
    // never ends — and does not count as today's completed run either.
    if (runId !== null) {
      await finishRun(RECURRING_BOOKING_RUN_LOG, runId, 'failed', {}, { httpStatus: 500 })
        .catch((logErr) => req.log.error({ err: logErr }, 'recurring-bookings/run: could not close run log'));
    }
    req.log.error({ err }, 'recurring-bookings/run: failed');
    res.status(500).json({ error: 'Recurring booking run failed' });
  }
});

/**
 * #3808 stage 5: the Debug / Sandbox run, started only from Cordel → Jobs (the in-process
 * trigger sends the mode; the admin relay forwards neither header, so the scheduled run never
 * takes this path).
 *
 * It walks every Member with stored weekly slots — limited to the gym scope when one is given
 * (`loadRunTargets()`, the scheduled run's own query) — and writes one report row per evaluated
 * date of each slot (`recurringBookingReportRows()`): Processed for a booking created (Amount 1),
 * Skipped with the projection's or the booking path's reason, Failed with the error. A Member
 * whose pass throws gets one Failed row and the run carries on, as the scheduled run does.
 *
 * Debug is the real run: it settles the scope's Pre-booked sessions first, books through
 * `bookSelectedSlots()` and writes the skip alerts. Sandbox runs the same selection, projection
 * and plan and has no write path. Neither claims the nightly run-log slot (like a scoped re-run,
 * the run is idempotent by construction); the run is recorded in `job_run_log`, which is where a
 * diagnostic run and its report live.
 */
async function diagnosticRun(req: Request, res: Response, options: JobRunOptions): Promise<void> {
  const sandbox = options.mode === 'sandbox';
  const jobRunId = await startJobRun('recurring_bookings', options);
  const report = new JobReport(jobRunId);
  try {
    if (!(await isFeatureEnabled(FEATURE_KEY))) {
      const result = { skipped_reason: 'feature_disabled', mode: options.mode };
      await finishJobRun(jobRunId, 'skipped', { httpStatus: 200, details: { ...result, metrics: buildOutcomeMetrics({}) } });
      res.json(result);
      return;
    }

    const settlement = sandbox ? null : await settleAndCollect(options.gymId ? { gymId: options.gymId } : {});
    const prebookings = settlement?.prebookings ?? null;
    const settled: ReadonlySet<string> = settlement?.settled ?? new Set();
    const targets = await loadRunTargets(options.gymId, null, null);
    const names = await loadTargetNames(targets);

    let created = 0;
    let skipped = 0;
    let failed = 0;
    let notified = 0;
    for (const target of targets) {
      const who = {
        gym_id: target.gym_id,
        gym_name: names.gyms.get(target.gym_id) ?? null,
        member_id: target.member_id,
        member_name: names.members.get(target.member_id) ?? null,
        provider_status: null,
        provider_message: null,
      };
      try {
        const pass = await memberPass(target.gym_id, target.member_id, sandbox, settled);
        created += pass.created;
        skipped += pass.skipped;
        failed += pass.failed;
        notified += pass.notified;
        for (const row of recurringBookingReportRows(pass.slots, pass.alerts, sandbox)) {
          await report.add({ ...who, ...row });
        }
      } catch (err) {
        failed += 1;
        const message = err instanceof Error ? err.message : String(err);
        req.log.error({ err, ...target }, 'recurring-bookings/run: diagnostic member pass failed');
        await report.add({
          ...who, entity_name: null, entity_id: null, related_entity_name: null, related_entity_id: null,
          process_status: 'failed', amount: null, internal_message: `Member pass failed: ${message}`,
        });
      }
    }
    await report.flush();

    const metrics = buildOutcomeMetrics({ created, updated: settled.size, skipped, failed });
    const result = {
      processed: metrics.processed, created, updated: metrics.updated, skipped, failed, notified,
      members_processed: targets.length, prebookings, mode: options.mode,
    };
    await finishJobRun(jobRunId, 'completed', { httpStatus: 200, details: { ...result, metrics } });
    req.log.info({ ...result, gym: options.gymId }, 'recurring bookings diagnostic run');
    res.json(result);
  } catch (err) {
    await report.flush();
    await finishJobRun(jobRunId, 'failed', { httpStatus: 500, error: err });
    req.log.error({ err: (err as Error).message }, 'recurring bookings diagnostic run failed');
    res.status(500).json({ error: 'Recurring booking run failed' });
  }
}

/** The gym and member names the report names its rows with, read once for the whole run. */
async function loadTargetNames(targets: RunTarget[]): Promise<{ gyms: Map<string, string>; members: Map<number, string> }> {
  const gyms = new Map<string, string>();
  const members = new Map<number, string>();
  if (targets.length === 0) return { gyms, members };
  const gymIds = [...new Set(targets.map((t) => t.gym_id))];
  const { rows: g } = await db.query<{ id: string; name: string }>(
    `SELECT id, name FROM gyms WHERE id IN (${gymIds.map(() => '?').join(', ')})`,
    gymIds,
  );
  for (const r of g) gyms.set(String(r.id), r.name);
  const memberIds = [...new Set(targets.map((t) => t.member_id))];
  const { rows: m } = await db.query<{ id: number; name: string }>(
    `SELECT id, name FROM members WHERE id IN (${memberIds.map(() => '?').join(', ')})`,
    memberIds,
  );
  for (const r of m) members.set(Number(r.id), r.name);
  return { gyms, members };
}
