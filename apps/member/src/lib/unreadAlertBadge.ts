/**
 * #3805: what the notification bell's unread badge says.
 *
 * The count is the API's (`GET /me/notifications/count`, the same predicate
 * the Alerts page's own `unread` is read with), so this module decides only how
 * it is written: nothing at zero (or for a value that is not a usable count),
 * the number up to `UNREAD_BADGE_CAP`, then `99+`. Pure, so the API suite can
 * assert it (CI runs `npm test` in `api/` only).
 */
export const UNREAD_BADGE_CAP = 99;

export function unreadBadgeLabel(count: number | null | undefined): string | null {
  if (typeof count !== 'number' || !Number.isFinite(count)) return null;
  const n = Math.floor(count);
  if (n <= 0) return null;
  return n > UNREAD_BADGE_CAP ? `${UNREAD_BADGE_CAP}+` : String(n);
}

/** How often the header re-reads the count while the page is visible. */
export const UNREAD_COUNT_POLL_MS = 60_000;
