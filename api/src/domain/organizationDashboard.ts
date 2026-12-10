/**
 * #4219 — Organization → General → Dashboard: the rules that decide its figures,
 * pure (no DB, no HTTP). `api/src/api/organization-dashboard.ts` is the I/O half.
 *
 * Five of its answers are the rule rather than the implementation.
 *
 * * **A Member belongs to a center through their effective center access** — the
 *   union over their live plans that the booking gate, the Member Profile's
 *   Center Access section and Send Mass Communication read (`resolveCenterAccess()`).
 *   An *All Centers* access counts toward every center, once; a Member with no
 *   live plan has no center access and counts toward none.
 * * **A family is a family of two or more live Members.** Every Member belongs to
 *   a family since #2670, so a family of one is a Member without a family
 *   relationship and is not counted.
 * * **A Staff member belongs to a center through `staff_centers` or `all_centers`**
 *   (`STAFF_AT_CENTER_SQL`'s rule), counted while employed (`employment_status =
 *   'active'`, #986's rule for who works at the gym).
 * * **An event was held** when it has ended inside the window and its execution
 *   status (#977) is `completed`, or `scheduled` — an ended occurrence that still
 *   holds bookings and awaits a person's confirmation. A cancelled, draft, future
 *   or `not_used` occurrence was not held, and an Online event belongs to no center.
 * * **Average attendees is attended bookings ÷ events held**, where attended is
 *   #4217's definition (a place-holding booking marked present), one decimal, and
 *   `null` — never 0 and never a division by zero — for a center that held none.
 */
import { DateTime } from 'luxon';
import { centerAllowed, type EffectiveCenterAccess } from './planCenterAccess';
import { PLACE_HOLDING_STATUSES_SQL } from './bookingStatus';

/** The window the event figures cover, in gym-local days, today included. */
export const EVENT_WINDOW_DAYS = 90;

const SQL_FORMAT = 'yyyy-MM-dd HH:mm:ss';

export interface EventWindow {
  /** Gym-local first day of the window, `YYYY-MM-DD`. */
  from_date: string;
  /** Gym-local today, `YYYY-MM-DD`. */
  to_date: string;
  /** UTC instant the window starts at (the gym-local midnight of `from_date`), for SQL. */
  from: string;
  /** UTC instant the window ends at (now), for SQL. */
  to: string;
}

/** The last `EVENT_WINDOW_DAYS` gym-local days, today included, ending now. */
export function eventWindow(zone: string, now: DateTime = DateTime.utc()): EventWindow {
  const local = now.setZone(zone);
  const start = local.startOf('day').minus({ days: EVENT_WINDOW_DAYS - 1 });
  return {
    from_date: start.toISODate()!,
    to_date: local.toISODate()!,
    from: start.toUTC().toFormat(SQL_FORMAT),
    to: now.toUTC().toFormat(SQL_FORMAT),
  };
}

/** Attended ÷ held, one decimal; `null` when nothing was held. */
export function averageAttendees(attendees: number, events: number): number | null {
  if (!(events > 0)) return null;
  return Math.round((attendees / events) * 10) / 10;
}

/**
 * How many Members each center counts: every Member whose access allows it,
 * once per center. `access` holds only Members with a live plan.
 */
export function membersPerCenter(
  centerIds: readonly number[],
  access: Iterable<EffectiveCenterAccess>,
): Map<number, number> {
  const counts = new Map<number, number>(centerIds.map((id) => [id, 0]));
  for (const a of access) {
    for (const id of centerIds) {
      if (centerAllowed(a, id)) counts.set(id, (counts.get(id) ?? 0) + 1);
    }
  }
  return counts;
}

/**
 * SQL predicate: the occurrence `ce` was held inside the window (binds the
 * window's `from` and `to`). `booked` is a correlated count of its
 * place-holding bookings, so an ended `scheduled` occurrence with none
 * (`not_used`) is excluded exactly as `eventExecutionStatus()` classifies it.
 */
export function heldEventSql(alias = 'ce'): string {
  return `${alias}.deleted_at IS NULL
      AND ${alias}.center_id IS NOT NULL
      AND COALESCE(${alias}.location_type, 'physical') <> 'online'
      AND ${alias}.starts_at >= ? AND ${alias}.ends_at <= ?
      AND (${alias}.status = 'completed'
           OR (${alias}.status = 'scheduled' AND EXISTS (
                 SELECT 1 FROM calendar_event_bookings hb
                  WHERE hb.calendar_event_id = ${alias}.id AND hb.gym_id = ${alias}.gym_id
                    AND hb.status IN ${PLACE_HOLDING_STATUSES_SQL})))`;
}
