import { Router, Request, Response } from 'express';
import { db } from '../infra/db';
import { finishJobRun, startJobRun } from '../infra/job-run-log';
import {
  CALENDAR_EVENT_RETENTION_YEARS,
  CLEANUP_ACTOR,
  CLEANUP_CUTOFFS_SQL,
  EVENT_PURGE_BATCH_SIZE,
  SELECT_CONSOLIDATION_BATCH_SQL,
  SELECT_PURGE_BATCH_SQL,
  STATUS_CONSOLIDATION_BATCH_SIZE,
  calendarEventCleanupMetrics,
  consolidateBatchSql,
  purgeBatchSql,
  type CalendarEventCleanupCounts,
} from '../domain/calendarEventCleanup';
import { gymStorageFolderPrefix } from './member-image-storage';
import { sweepPurgedEventImage } from './calendar-event-image-storage';
import { logger } from '../lib/logger';

/**
 * #4498: the calendar event cleanup (`calendar_event_cleanup`).
 *
 * The shape of every other system job: system-wide, mounted outside
 * `tenantContext` behind the internal-run limiter, authenticated by
 * `INTERNAL_JOBS_SECRET`, fired by its own workflow
 * (`.github/workflows/calendar-event-cleanup.yml`) through the admin relay,
 * startable from Cordel → Jobs (`SYSTEM_JOBS`), with its history in `job_run_log`.
 *
 * First it stores the execution status of every ended `scheduled` event
 * (`completed` / `not_used`), then it hard-deletes every event that ended more
 * than two years ago. The rules are `domain/calendarEventCleanup.ts`'s. No
 * run-log claim: each statement re-checks its own predicate, so a retry or an
 * overlapping run changes and deletes nothing twice.
 */
export const calendarEventCleanupRouter = Router();

function checkInternalSecret(req: Request, res: Response): boolean {
  const secret = req.headers['x-internal-secret'];
  const expected = process.env.INTERNAL_JOBS_SECRET;
  if (!expected || secret !== expected) {
    res.status(401).json({ error: 'Unauthorized' });
    return false;
  }
  return true;
}

export interface CalendarEventCleanupResult extends CalendarEventCleanupCounts {
  /** Events ending at or before this instant were consolidated (ISO 8601). */
  ended_before: string;
  /** Events ending before this instant were deleted (ISO 8601). */
  purge_before: string;
  retention_years: number;
}

const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : String(v));

/** Consolidates statuses, then purges; `progress` holds the counts so far, readable after a throw. */
export async function runCalendarEventCleanup(
  progress: CalendarEventCleanupCounts = { marked_completed: 0, marked_not_used: 0, deleted: 0 },
): Promise<CalendarEventCleanupResult> {
  const { rows } = await db.query<{ ended_before: Date; purge_before: Date }>(CLEANUP_CUTOFFS_SQL);
  const { ended_before: endedBefore, purge_before: purgeBefore } = rows[0];

  // 1. Status consolidation, before any deletion.
  let lastId = 0;
  for (;;) {
    const { rows: batch } = await db.query<{ id: number }>(
      SELECT_CONSOLIDATION_BATCH_SQL, [endedBefore, endedBefore, lastId],
    );
    if (batch.length === 0) break;
    const ids = batch.map((r) => Number(r.id));
    const completed = await db.query(
      consolidateBatchSql('completed', ids.length), [CLEANUP_ACTOR, ...ids, endedBefore, endedBefore],
    );
    progress.marked_completed += completed.rowCount;
    const notUsed = await db.query(
      consolidateBatchSql('not_used', ids.length), [CLEANUP_ACTOR, ...ids, endedBefore, endedBefore],
    );
    progress.marked_not_used += notUsed.rowCount;
    if (batch.length < STATUS_CONSOLIDATION_BATCH_SIZE) break;
    lastId = ids[ids.length - 1];
  }

  // 2. Hard delete past retention, one short transaction per batch.
  const folderPrefixes = new Map<string, string | null>();
  for (;;) {
    const purged = await db.transaction(async (tx) => {
      const { rows: events } = await tx.query<{
        id: number; gym_id: string; image_url: string | null; image_thumbnail_url: string | null;
      }>(SELECT_PURGE_BATCH_SQL, [purgeBefore]);
      if (events.length === 0) return { events, deleted: 0 };
      const { rowCount } = await tx.query(purgeBatchSql(events.length), [purgeBefore, ...events.map((e) => e.id)]);
      return { events, deleted: rowCount };
    });
    progress.deleted += purged.deleted;

    // After the commit: the rows are gone, so their own images can go too.
    for (const event of purged.events) {
      if (!event.image_url) continue;
      try {
        if (!folderPrefixes.has(event.gym_id)) folderPrefixes.set(event.gym_id, await gymStorageFolderPrefix(event.gym_id));
        await sweepPurgedEventImage(folderPrefixes.get(event.gym_id) ?? null, event.id, event.image_url, event.image_thumbnail_url);
      } catch (err) {
        logger.warn({ err, eventId: event.id }, 'calendar event cleanup: purged event image was not swept');
      }
    }
    if (purged.events.length < EVENT_PURGE_BATCH_SIZE) break;
  }

  return {
    ended_before: iso(endedBefore),
    purge_before: iso(purgeBefore),
    retention_years: CALENDAR_EVENT_RETENTION_YEARS,
    ...progress,
  };
}

/**
 * POST /calendar-event-cleanup/run
 * Auth: X-Internal-Secret header (INTERNAL_JOBS_SECRET env var).
 * Answers `{ ended_before, purge_before, retention_years, marked_completed, marked_not_used, deleted }`;
 * a failure is a 500 and a `failed` row in `job_run_log`.
 */
calendarEventCleanupRouter.post('/run', async (req: Request, res: Response) => {
  if (!checkInternalSecret(req, res)) return;

  const jobRunId = await startJobRun('calendar_event_cleanup');
  const progress: CalendarEventCleanupCounts = { marked_completed: 0, marked_not_used: 0, deleted: 0 };
  try {
    const result = await runCalendarEventCleanup(progress);
    const metrics = calendarEventCleanupMetrics(result);
    req.log.info(result, 'calendar event cleanup: statuses consolidated, old events deleted');
    await finishJobRun(jobRunId, 'completed', { httpStatus: 200, details: { ...result, metrics } });
    res.json(result);
  } catch (err) {
    // Batches committed before the failure stay done: the failed run says how many.
    await finishJobRun(jobRunId, 'failed', {
      httpStatus: 500,
      error: err,
      details: { ...progress, metrics: calendarEventCleanupMetrics(progress) },
    });
    req.log.error({ err: (err as Error).message, ...progress }, 'calendar event cleanup failed');
    res.status(500).json({ error: 'Internal server error' });
  }
});
