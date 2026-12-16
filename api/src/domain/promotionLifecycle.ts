/**
 * #900: the Promotion lifecycle, and the one rule that decides when a Promotion
 * has **expired**.
 *
 * `inactive` and `expired` are different states and the ticket is explicit
 * about why: `inactive` is an administrative decision (somebody switched the
 * Promotion off), `expired` is the calendar catching up with a Promotion that
 * was left on. So the sweep only ever moves a Promotion *out of the statuses
 * that can expire naturally* — `EXPIRABLE_STATUSES`, which is `active` alone —
 * and an `inactive` Promotion whose `ends_at` has passed stays `inactive` for
 * ever (§5).
 *
 * **The end-date rule is the one already in force elsewhere**, not a new
 * convention: `validatePromotionSelection()` / `applyPromotionToMembership()`
 * (`api/src/api/membership-promotions.ts`) refuse a Promotion outside
 * `promotionWindowSql()` (`domain/promotionWindow.ts`, #4155: inclusive days in
 * UTC, evaluated by the database). `expired` therefore means exactly "no longer applicable", which is the
 * point of showing it: before this ticket the list said *Active* about a
 * Promotion every apply path already rejected. Anything that changes one side
 * of that pair has to change the other.
 *
 * Why the rule is SQL rather than a predicate: the sweep is one `UPDATE` over
 * every gym's Promotions (a system-wide job, like the nightly runs), so
 * re-deciding it row by row in TypeScript would mean reading the table into the
 * API to write it back. It is spelled once here, with `promotions` aliased by
 * the caller, so the status list above and the clause below cannot drift apart
 * — and so the clause is assertable without a database
 * (`api/src/test/promotion-lifecycle.unit.test.ts`).
 */

import { promotionEndedSql } from './promotionWindow';

/**
 * `promotions.lifecycle_status` (migration 093, widened by migration 202).
 *
 * A new value goes in **two** places: this union — with `LIFECYCLE_STATUSES`
 * below if the API may accept it — and the `chk_promotions_lifecycle_status`
 * CHECK (current definition: migration 202). Adding only the first makes every
 * write of that status fail at the database.
 */
export type PromotionLifecycleStatus = 'active' | 'inactive' | 'expired' | 'deleted';

/**
 * The statuses a client may filter by and write.
 *
 * `deleted` is deliberately absent: it is reached only through
 * `DELETE /promotions/:id` (soft delete) and restored only through the Recycle
 * Bin, and every read already excludes it. `expired` *is* here — not because a
 * gym is expected to pick it by hand (the editor offers Active and Inactive),
 * but because `PUT /promotions/:id` is a partial update whose body carries the
 * status back unchanged: refusing the value a row already holds would make an
 * expired Promotion un-editable.
 */
export const PROMOTION_LIFECYCLE_STATUSES: readonly PromotionLifecycleStatus[] = [
  'active', 'inactive', 'expired',
];

/**
 * The statuses that can expire on their own (§4, §5). Only `active`: an
 * `inactive` Promotion was switched off deliberately, a `deleted` one is in the
 * Recycle Bin, and an `expired` one is already there — which is also what makes
 * the sweep idempotent (§2), since its `UPDATE` matches no row the second time.
 */
export const EXPIRABLE_STATUSES: readonly PromotionLifecycleStatus[] = ['active'];

/**
 * The `WHERE` clause naming every Promotion that should now be `expired`, for
 * the rows of `promotions` aliased as `alias`.
 *
 * `alias` is a code-level SQL identifier, never request input. The clause takes
 * no parameters: the comparison is the End Date's day against `UTC_DATE()`
 * (`promotionEndedSql()`, #4155: the End Date is inclusive), evaluated by
 * the database, so no DATETIME crosses a timezone conversion on the way in or
 * out (the same reason #785 compares `last_failed_at` in SQL).
 *
 * `ends_at IS NOT NULL` is §6 — "Promotions without an End Date must never be
 * automatically expired". The column is NOT NULL today (migration 019), so the
 * clause is stating the rule rather than filtering anything; it is what keeps
 * the sweep correct if the column is ever relaxed.
 */
export function promotionExpiryWhereSql(alias: string): string {
  const statuses = EXPIRABLE_STATUSES.map((s) => `'${s}'`).join(', ');
  return `${alias}.lifecycle_status IN (${statuses})
      AND ${alias}.ends_at IS NOT NULL
      AND ${promotionEndedSql(`${alias}.ends_at`)}`;
}

/**
 * #3751: the statuses the **calendar** decides. A save that moves a Promotion's
 * dates re-decides which of these two it is — `expired` once `ends_at` has
 * passed, `active` otherwise — so a Promotion whose End Date was moved into the
 * future reads Active again at once, without waiting for (or being able to
 * outlive) the sweep above. `inactive` is a staff decision and is never in this
 * set, so a save never switches a Promotion back on; `deleted` is the Recycle
 * Bin's. There is no "upcoming" status in this model: a Promotion whose
 * `starts_at` is still ahead is `active`, exactly as the sweep and every apply
 * path already treat it (the apply paths refuse it until it starts).
 */
export const DATE_DRIVEN_STATUSES: readonly PromotionLifecycleStatus[] = ['active', 'expired'];

/**
 * The value `lifecycle_status` takes when a Promotion is saved, given the SQL
 * expressions for the status and the End Date that save leaves on the row
 * (`statusExpr`, `endsAtExpr`: code-level SQL, each typically one placeholder
 * or a `COALESCE(?, column)`). Each is spelled twice in the result, so a
 * caller binds `reconciledLifecycleStatusParams()` in its place.
 *
 * Same comparison as `promotionExpiryWhereSql()` — `promotionEndedSql()`,
 * evaluated by the database — so the save and the sweep cannot disagree about
 * one Promotion, and a status outside `DATE_DRIVEN_STATUSES` (an explicit
 * `inactive`) is returned unchanged.
 */
export function reconciledLifecycleStatusSql(statusExpr: string, endsAtExpr: string): string {
  const statuses = DATE_DRIVEN_STATUSES.map((s) => `'${s}'`).join(', ');
  return `CASE WHEN (${statusExpr}) IN (${statuses})
      THEN IF((${endsAtExpr}) IS NOT NULL AND ${promotionEndedSql(`(${endsAtExpr})`)}, 'expired', 'active')
      ELSE (${statusExpr}) END`;
}

/** The parameters for `reconciledLifecycleStatusSql()`, in placeholder order. */
export function reconciledLifecycleStatusParams<S, E>(status: S, endsAt: E): [S, E, E, S] {
  return [status, endsAt, endsAt, status];
}

/**
 * #4526: the statuses the scheduled Promotion Lifecycle job evaluates — its unit of work is one
 * Promotion in one of these. They are the date-driven pair: `active` (which the job may expire)
 * and `expired` (which it may reactivate). `inactive` is a staff decision and `deleted` is the
 * Recycle Bin's, so neither is read, written or counted by the job.
 */
export const LIFECYCLE_JOB_STATUSES: readonly PromotionLifecycleStatus[] = DATE_DRIVEN_STATUSES;

/**
 * #4526: the `WHERE` clause naming every Promotion the job moves back from `expired` to
 * `active`: one whose current End Date is **later than today** (`UTC_DATE()`, the same clock as
 * `promotionEndedSql()`). The issue is explicit that an End Date of today or in the past is not
 * reactivated by this rule, so the comparison is strict — even though a Promotion is still
 * applicable on its End Date (#4155), the save path (`reconciledLifecycleStatusSql()`) is what
 * decides that day, not the job. Matching only `expired` is what makes the rule idempotent: once
 * reactivated, the row is `active` and the clause no longer selects it.
 */
export function promotionReactivationWhereSql(alias: string): string {
  return `${alias}.lifecycle_status = 'expired'
      AND ${alias}.ends_at IS NOT NULL
      AND DATE(${alias}.ends_at) > UTC_DATE()`;
}

/** What the job did, or would do, to one in-scope Promotion. Each maps to exactly one counter. */
export type PromotionLifecycleAction = 'expire' | 'reactivate' | 'none';

/** The action for one evaluated row, from the two SQL flags the job selects (`expires`, `reactivates`). */
export function promotionLifecycleAction(row: { expires: unknown; reactivates: unknown }): PromotionLifecycleAction {
  if (Number(row.expires) === 1) return 'expire';
  if (Number(row.reactivates) === 1) return 'reactivate';
  return 'none';
}
