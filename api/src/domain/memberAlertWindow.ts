/**
 * #3803: the Members App's Alerts show only the last 30 days.
 *
 * A display window, never a deletion: rows older than this stay in
 * `member_notifications` (retention is #3804's job). Every read the Alerts
 * surface makes — the list, its unread count, the badge count and the
 * read-all that runs when the page opens — asks this one predicate, so the
 * badge can never count an alert the page will not show. Compared in SQL
 * against `UTC_TIMESTAMP()`, as every other alert window here is, so no
 * DATETIME crosses a timezone conversion.
 */
export const ALERT_WINDOW_DAYS = 30;

/** Applies to the alias `mn` (member_notifications). */
export const ALERT_WINDOW_SQL = `mn.created_at >= UTC_TIMESTAMP() - INTERVAL ${ALERT_WINDOW_DAYS} DAY`;
