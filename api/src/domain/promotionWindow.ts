/**
 * #4155: a Promotion's **active window**, decided in one place.
 *
 * Both dates are **inclusive calendar days**: a Promotion is offered and
 * applicable from the first moment of its Start Date to the last moment of its
 * End Date, and from the next day on it is not. The editor stores a date-only
 * value as midnight (`2026-12-09 00:00:00`), so comparing the stored DATETIME
 * against the current instant — what the apply paths did — rejected a
 * Promotion for the whole of its last day while the Admin picker (which
 * compared against a date) still offered it.
 *
 * The convention is the one every stored DATETIME here already follows: UTC
 * (the pool runs on UTC, #3952), with "today" the database's `UTC_DATE()`.
 * The comparison is made in SQL by every caller — the picker's list, the two
 * apply paths, the member-facing offers and the expiry sweep — so no DATETIME
 * crosses a timezone conversion and no caller can spell a second rule.
 */

/** `YYYY-MM-DD`, the only form a client may name a day in. */
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * The day a client names (`GET /promotions?active_on=`), or `null` when it is
 * not a valid calendar date. Never coerced.
 */
export function parsePromotionDay(value: unknown): string | null {
  if (typeof value !== 'string' || !DAY_RE.test(value)) return null;
  const d = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== value) return null;
  return value;
}

/**
 * The predicate "the Promotion aliased `alias` is inside its window on `daySql`".
 * `alias` is a code-level SQL identifier; `daySql` is `UTC_DATE()` (today, the
 * default) or one `?` placeholder binding a day from `parsePromotionDay()` —
 * bound **twice** (`promotionWindowParams()`).
 */
export function promotionWindowSql(alias: string, daySql: 'UTC_DATE()' | '?' = 'UTC_DATE()'): string {
  return `(DATE(${alias}.starts_at) <= ${daySql} AND DATE(${alias}.ends_at) >= ${daySql})`;
}

/** The parameters for `promotionWindowSql(alias, '?')`, in placeholder order. */
export function promotionWindowParams(day: string): [string, string] {
  return [day, day];
}

/**
 * "The End Date expression `endsAtExpr` has passed": its day is before today.
 * The complement of the window's end half, used by the expiry sweep and the
 * status a save reconciles (`promotionLifecycle.ts`), so a Promotion is never
 * `expired` on a day it is still applicable.
 */
export function promotionEndedSql(endsAtExpr: string): string {
  return `DATE(${endsAtExpr}) < UTC_DATE()`;
}
