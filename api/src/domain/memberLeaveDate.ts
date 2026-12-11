import { OWNED_ASSIGNMENTS_FROM_SQL, OWNED_ASSIGNMENT_IS_CURRENT_SQL, assignmentCoversMemberSql } from './planAssignments';

/**
 * #4281 — a Member's **leave date**: the last day they were a member, derived on
 * read from the authoritative dates that already exist, never stored.
 *
 * Members carry no leave column of their own, and adding one would be a second
 * record of facts the plan assignments already hold (#1196 decides a cancelled
 * plan's `ends_at`, the end-of-period sweep and the immediate cancellation keep
 * it). So the leave date is:
 *
 * * **from their plans** — over the plans the Member owns or is covered by
 *   (the relationship `latestEnrollmentStatusSql()` reads, each assignment's
 *   current snapshot, a Draft, a checkout awaiting payment and a superseded
 *   assignment left out): `NULL` while any of them has no end (the Member is
 *   still a member), else the latest end — `ends_at`, the plan's last entitled
 *   day, else the day it was closed. A Member who never committed a plan has
 *   never left, so `NULL` too.
 * * **or from their deletion** — a soft-deleted Member left on the day they
 *   were deleted, when that is earlier (`memberLeaveDate()`).
 *
 * The boundary is the project's own: `ends_at` is inclusive (#1196's
 * `ENTITLED_ASSIGNMENT_SQL` asks `ends_at >= today`), so a Member is still
 * active on their leave date and gone the day after.
 *
 * `alias` is the SQL alias of the `members` row — a code identifier, never
 * request input. The value is a `YYYY-MM-DD` string.
 */
export function memberPlanLeaveDateSql(alias: string): string {
  const end = 'COALESCE(pa.ends_at, DATE(pa.closed_at))';
  return `(SELECT DATE_FORMAT(
                    CASE WHEN SUM(CASE WHEN ${end} IS NULL THEN 1 ELSE 0 END) > 0 THEN NULL
                         ELSE MAX(${end}) END,
                    '%Y-%m-%d')
             FROM ${OWNED_ASSIGNMENTS_FROM_SQL}
            WHERE pa.gym_id = ${alias}.gym_id
              AND (pa.member_id = ${alias}.id OR ${assignmentCoversMemberSql('pa', `${alias}.id`)})
              AND pa.status NOT IN ('in_cart', 'pending_payment', 'superseded')
              AND ${OWNED_ASSIGNMENT_IS_CURRENT_SQL})`;
}

/** The earlier of the two leave dates that exist; `null` when neither does. Both `YYYY-MM-DD`. */
export function memberLeaveDate(planLeaveDate: string | null, deletedOn: string | null): string | null {
  if (planLeaveDate && deletedOn) return planLeaveDate < deletedOn ? planLeaveDate : deletedOn;
  return planLeaveDate ?? deletedOn ?? null;
}
