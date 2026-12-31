import type { Tx } from '../infra/db';
import { holdsPlace, LIVE_BOOKING_STATUSES_SQL } from '../domain/bookingStatus';
import { returnSessionForBooking } from './service-consumption';
import { releaseEventReservations } from './service-reservation';
import { refundPackageCredit } from './package-credits';
import { deleteTrialGuests } from './trial-guests';

export interface EventBookingsCancellation {
  /** Members who held a place (`booked` / `pre_booked`): the `event_cancelled` recipients. */
  placeMemberIds: number[];
  /** Every member whose booking or waiting-list place the cancellation took. */
  cancelledMemberIds: number[];
  /** Professional Service consumptions given back (each at most once, ever). */
  returnedSessions: number;
  /** Outstanding reservations released. */
  releasedReservations: number;
}

/**
 * #4601 — what cancelling an event does to the people on it, inside the
 * caller's transaction (the one that flips `calendar_events.status`, so the
 * event and its bookings never disagree after a partial failure).
 *
 * Every `booked`, `pre_booked` and `waitlisted` row of the event is cancelled
 * under `FOR UPDATE`, the way `cancelBooking()` writes a cancellation, and
 * nobody is promoted (the event is gone, there is no place to free). Each
 * cancelled row then goes through the existing return mechanisms only:
 *  - `returnSessionForBooking()` gives back the Professional Service session
 *    the booking already spent (a recorded consumption, e.g. the event-start
 *    conversion), crediting a purchased class package through its own ledger.
 *    It is guarded by `returned_at IS NULL`, so no path returns a session twice;
 *  - a legacy package credit held on the row (`user_class_package_id`) is
 *    refunded by `refundPackageCredit()`, which clears the column it reads;
 *  - `releaseEventReservations()` releases every still-`reserved` unit.
 *
 * Idempotent: a second call finds no affected row and no `reserved` unit, so
 * it changes nothing. Rows already `cancelled` (a member's own late
 * cancellation, a staff removal) are not this event's to undo and are left
 * exactly as they are.
 */
export async function cancelEventBookings(
  tx: Tx,
  gymId: string,
  eventId: number,
  actor: string | null,
): Promise<EventBookingsCancellation> {
  // #4877: a Trial Guest holds nothing to give back; the row goes with their details.
  await deleteTrialGuests(tx, gymId, [eventId]);
  const { rows } = await tx.query(
    `SELECT id, member_id, status, user_class_package_id FROM calendar_event_bookings
      WHERE calendar_event_id = ? AND gym_id = ? AND status IN ${LIVE_BOOKING_STATUSES_SQL}
      ORDER BY id ASC
      FOR UPDATE`,
    [eventId, gymId],
  );

  let returnedSessions = 0;
  if (rows.length > 0) {
    const ids = rows.map((r: any) => Number(r.id));
    await tx.query(
      `UPDATE calendar_event_bookings
          SET status = 'cancelled', cancelled_at = UTC_TIMESTAMP(),
              modified_at = UTC_TIMESTAMP(), modified_by = ?
        WHERE gym_id = ? AND id IN (${ids.map(() => '?').join(',')}) AND status IN ${LIVE_BOOKING_STATUSES_SQL}`,
      [actor, gymId, ...ids],
    );
    for (const r of rows) {
      if (await returnSessionForBooking(tx, gymId, Number(r.id), actor)) returnedSessions += 1;
      if (r.user_class_package_id) {
        await refundPackageCredit(tx, Number(r.id), Number(r.user_class_package_id), gymId, 'Event cancelled', null, actor);
      }
    }
  }

  const releasedReservations = await releaseEventReservations(tx, gymId, eventId);

  return {
    placeMemberIds: rows.filter((r: any) => holdsPlace(r.status)).map((r: any) => Number(r.member_id)),
    cancelledMemberIds: rows.map((r: any) => Number(r.member_id)),
    returnedSessions,
    releasedReservations,
  };
}
