import { SYSTEM_ACTOR } from '../domain/auditActor';
import { Router, Request, Response } from 'express';
import { db } from '../infra/db';
import { RunLogTable, claimRun, finishRun } from '../infra/run-log';
import { isFeatureEnabled } from '../infra/featureFlags';
import { recordNotifications } from '../infra/notifications';
import {
  SkipNotification,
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

/** What one Member's pass produced, as the run report lists it. */
interface MemberRunReport {
  gym_id: string;
  member_id: number;
  created: number;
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
): Promise<MemberRunReport> {
  const base = { gym_id: gymId, member_id: memberId, created: 0, skipped: 0, failed: 0, notified: 0 };

  const selections = await loadSelections(gymId, memberId);
  // A Member whose last selection was removed between the target query and here.
  if (selections.length === 0) return base;

  const projection = await loadProjection(gymId, memberId, selections);
  const run = await bookSelectedSlots(gymId, memberId, selections, projection.days, SYSTEM_ACTOR);

  const alreadySent = await loadSentNotificationKeys(gymId, memberId);
  const notifications = planSkipNotifications(run.slots, alreadySent);
  const notified = await writeSkipNotifications(gymId, memberId, notifications);
  if (notified > 0) await recordSkipNotices(gymId, memberId, notifications);

  return {
    ...base,
    created: run.created,
    skipped: run.skipped,
    failed: run.failed,
    notified,
    ...(detail ? { slots: describeSlotRun(run.slots) } : {}),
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
 * answers `429`, and a run that crashed blocks nothing. A **scoped** run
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
 */
recurringBookingsRouter.post('/run', async (req: Request, res: Response) => {
  if (!checkInternalSecret(req, res)) return;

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
      return res.status(403).json({ error: 'Feature not available.' });
    }

    // A scoped run (one gym, one member) is a manual re-run and claims
    // nothing: it walks a subset nobody else is walking, and refusing it
    // because the night's full run succeeded would make it useless.
    if (!scoped) {
      const claim = await claimRun(RECURRING_BOOKING_RUN_LOG);
      if (!claim.claimed) {
        if (claim.reason === 'already_completed_today') {
          // 200 with zeroed counters, for the reason `POST /billing/run` gives
          // in full: a refusal because the work is already done is not
          // something to alert on. `skipped_reason` rather than `skipped`,
          // because `skipped` is this run's own numeric counter for a date it
          // could not book (#647 Q5).
          req.log.info({ runDate: claim.runDate }, 'recurring-bookings/run: already completed today');
          return res.json({
            skipped_reason: 'already_completed_today',
            run_date: claim.runDate,
            processed: 0, created: 0, skipped: 0, failed: 0, notified: 0,
            members: [],
          });
        }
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
    const prebookings = await settlePrebookings();

    const members: MemberRunReport[] = [];
    let created = 0;
    let skipped = 0;
    let failed = 0;
    let notified = 0;

    for (const target of targets) {
      try {
        const report = await runMemberRecurringBookings(target.gym_id, target.member_id, detail);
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
        members.push({ ...target, created: 0, skipped: 0, failed: 0, notified: 0, error: message });
      }
    }

    if (runId !== null) {
      await finishRun(RECURRING_BOOKING_RUN_LOG, runId, 'completed', {
        processed: targets.length, created, skipped, failed, notified,
      });
    }

    res.json({
      processed: targets.length,
      created,
      skipped,
      failed,
      notified,
      prebookings,
      members,
    });
  } catch (err) {
    // Close the claimed row as `failed`, so a crash does not leave a run that
    // never ends — and does not count as today's completed run either.
    if (runId !== null) {
      await finishRun(RECURRING_BOOKING_RUN_LOG, runId, 'failed')
        .catch((logErr) => req.log.error({ err: logErr }, 'recurring-bookings/run: could not close run log'));
    }
    req.log.error({ err }, 'recurring-bookings/run: failed');
    res.status(500).json({ error: 'Recurring booking run failed' });
  }
});
