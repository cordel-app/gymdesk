/**
 * #4498: the rules of the calendar event cleanup job (`calendar_event_cleanup`).
 *
 * The job does two things, in this order, every run:
 *
 * 1. **Consolidates execution statuses.** Every live (`deleted_at IS NULL`)
 *    event still `scheduled` whose `ends_at` has passed is stored as
 *    `completed` when it holds at least one place-holding booking (`booked` or
 *    `pre_booked`, `PLACE_HOLDING_STATUSES_SQL`) and as `not_used` when it holds
 *    none. Only `scheduled` rows are written, so an explicit `completed` or
 *    `cancelled` (a person's decision) and a `draft` are never touched, and a
 *    rerun finds nothing left to change. An event that still holds an
 *    unconverted reservation (a `reserved` row of a `booked` booking) waits
 *    for the event-start conversion (`convertStartedReservations()`, which only
 *    reads `scheduled` events) so no member keeps a session they used.
 *
 * 2. **Purges old events.** Every event whose `ends_at` is more than
 *    `CALENDAR_EVENT_RETENTION_YEARS` years before the run's cutoff is
 *    hard-deleted, soft-deleted ones included. Its bookings, reservations,
 *    translations, capacities, eligible services and shared-training requests
 *    go with it through their `ON DELETE CASCADE`; the Professional Service
 *    spend ledger (`professional_service_consumptions`) and the class-package
 *    ledger are kept (`ON DELETE SET NULL`, migration 577), so no balance
 *    moves; audit rows are history and stay.
 *
 * Both halves work in bounded batches, each its own short statement or
 * transaction, with the cutoffs taken once per run from the database clock.
 */

import { PLACE_HOLDING_STATUSES_SQL } from './bookingStatus';
import { buildOutcomeMetrics } from './jobRuns';

/** Rolling retention window of a calendar event, measured from its `ends_at`. */
export const CALENDAR_EVENT_RETENTION_YEARS = 2;

/** Events whose status one statement consolidates. A literal: no query binds `LIMIT`. */
export const STATUS_CONSOLIDATION_BATCH_SIZE = 500;

/** Events hard-deleted per transaction (each cascades to its bookings, so kept small). */
export const EVENT_PURGE_BATCH_SIZE = 200;

/** Written to `modified_by` on a status the job decides. */
export const CLEANUP_ACTOR = 'System';

/** The run's two instants, from the database clock (DATETIME columns are UTC). */
export const CLEANUP_CUTOFFS_SQL =
  `SELECT UTC_TIMESTAMP() AS ended_before,
          DATE_SUB(UTC_TIMESTAMP(), INTERVAL ${CALENDAR_EVENT_RETENTION_YEARS} YEAR) AS purge_before`;

/** A place-holding booking on event `alias`. */
export function qualifyingBookingSql(alias = 'ce'): string {
  return `EXISTS (SELECT 1 FROM calendar_event_bookings qb
                   WHERE qb.calendar_event_id = ${alias}.id
                     AND qb.status IN ${PLACE_HOLDING_STATUSES_SQL})`;
}

/** A reservation the event-start conversion has still to turn into a spend. */
function pendingReservationSql(alias: string): string {
  return `EXISTS (SELECT 1 FROM professional_service_reservations pr
                    JOIN calendar_event_bookings prb ON prb.id = pr.calendar_event_booking_id
                   WHERE pr.calendar_event_id = ${alias}.id
                     AND pr.status = 'reserved' AND prb.status = 'booked')`;
}

/**
 * An event the consolidation may decide (binds the run's `ended_before`).
 * `starts_at < ?` is implied by `ends_at <= ?` and is there for `ce_status_starts_idx`.
 */
export function consolidationCandidateSql(alias = 'ce'): string {
  return `${alias}.status = 'scheduled'
      AND ${alias}.deleted_at IS NULL
      AND ${alias}.starts_at < ?
      AND ${alias}.ends_at <= ?
      AND NOT ${pendingReservationSql(alias)}`;
}

/** One batch of candidate ids after `id > ?` (binds ended_before twice, then the last id). */
export const SELECT_CONSOLIDATION_BATCH_SQL =
  `SELECT ce.id FROM calendar_events ce
    WHERE ${consolidationCandidateSql('ce')} AND ce.id > ?
    ORDER BY ce.id
    LIMIT ${STATUS_CONSOLIDATION_BATCH_SIZE}`;

/**
 * Stores the verdict on a batch of ids: `completed` with a place-holding booking,
 * `not_used` without. The candidate predicate is repeated, so a row that changed
 * since it was selected (a person completed or cancelled it) is left alone.
 */
export function consolidateBatchSql(verdict: 'completed' | 'not_used', idCount: number): string {
  const ids = Array.from({ length: idCount }, () => '?').join(', ');
  return `UPDATE calendar_events ce
             SET ce.status = '${verdict}', ce.modified_at = UTC_TIMESTAMP(), ce.modified_by = ?
           WHERE ce.id IN (${ids})
             AND ${consolidationCandidateSql('ce')}
             AND ${verdict === 'completed' ? '' : 'NOT '}${qualifyingBookingSql('ce')}`;
}

/** One batch of events past retention, oldest first, locked (binds purge_before). */
export const SELECT_PURGE_BATCH_SQL =
  `SELECT ce.id, ce.gym_id, ce.image_url, ce.image_thumbnail_url
     FROM calendar_events ce
    WHERE ce.ends_at < ?
    ORDER BY ce.ends_at, ce.id
    LIMIT ${EVENT_PURGE_BATCH_SIZE}
    FOR UPDATE`;

export function purgeBatchSql(idCount: number): string {
  const ids = Array.from({ length: idCount }, () => '?').join(', ');
  return `DELETE FROM calendar_events WHERE ends_at < ? AND id IN (${ids})`;
}

export interface CalendarEventCleanupCounts {
  marked_completed: number;
  marked_not_used: number;
  deleted: number;
}

/**
 * The run's standard metrics: a consolidated event is `updated`, a purged one
 * `deleted`. Nothing is `skipped` or `failed` per record — a statement that
 * fails is the run's error.
 */
export function calendarEventCleanupMetrics(c: CalendarEventCleanupCounts) {
  return buildOutcomeMetrics({ updated: c.marked_completed + c.marked_not_used, deleted: c.deleted });
}
