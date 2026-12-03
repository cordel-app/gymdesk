/**
 * #3804: the retention rule of a member's alerts (`member_notifications`).
 *
 * Every alert whose `created_at` (the moment it was sent, written by the database
 * on insert and never updated) is more than `ALERT_RETENTION_DAYS` days old is
 * deleted, whatever its `read_at` or type. The cutoff is one UTC instant taken once
 * per run (`UTC_TIMESTAMP()`, DATETIME columns are UTC by convention), so a run that
 * deletes in several batches applies one boundary throughout.
 *
 * The deletion is batched (`ALERT_RETENTION_BATCH_SIZE` rows per statement, each its
 * own short autocommit statement, ordered by id) so a large backlog never holds one
 * long transaction. A statement deletes only rows still matching, so a retried or
 * overlapping run deletes nothing twice: it is idempotent by construction.
 *
 * The one record that relied on an old alert row is the recurring-booking skip
 * alert's dedupe (#647), which looked back 120 days over the alert rows themselves.
 * It now reads `recurring_booking_skip_notices` (migration 524), which this run
 * prunes only once the skipped date has passed, so a skipped date is never alerted
 * twice because its alert was deleted.
 */

import { ALERT_WINDOW_DAYS } from './memberAlertWindow';

/** The Alerts page's own window (#3803): an alert the page can show is never deleted, and none it cannot show is kept. */
export const ALERT_RETENTION_DAYS = ALERT_WINDOW_DAYS;

/** Rows deleted per statement. A literal in the SQL: no query binds `LIMIT`. */
export const ALERT_RETENTION_BATCH_SIZE = 5000;

/** The UTC instant before which an alert is deleted, taken from the database clock. */
export const ALERT_RETENTION_CUTOFF_SQL =
  `DATE_SUB(UTC_TIMESTAMP(), INTERVAL ${ALERT_RETENTION_DAYS} DAY)`;

/** One batch: the oldest expired alerts first. The cutoff is bound, the limit is the declared integer. */
export const DELETE_EXPIRED_ALERTS_SQL =
  `DELETE FROM member_notifications WHERE created_at < ? ORDER BY id LIMIT ${ALERT_RETENTION_BATCH_SIZE}`;

/**
 * #3808: the name an alert carries in a diagnostic report — its own `title` when the payload
 * has one (a staff communication's, a reminder's), else its type. Read from the stored payload,
 * which may arrive as a JSON string or an already-parsed object.
 */
export function alertReportTitle(type: string, payload: unknown): string {
  let p: unknown = payload;
  if (typeof p === 'string') {
    try { p = JSON.parse(p); } catch { p = null; }
  }
  const title = p && typeof p === 'object' ? (p as Record<string, unknown>).title : null;
  return typeof title === 'string' && title.trim() !== '' ? title.trim() : type;
}
