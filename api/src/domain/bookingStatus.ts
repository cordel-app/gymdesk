/**
 * #4098: a `calendar_event_bookings.status`, declared in one place.
 *
 * `booked` and `pre_booked` are both reservations: each holds a place on the
 * occurrence (capacity, Professional Service capacity, the roster, the duplicate
 * key) and is shown in the member's and staff's booking lists. The balance is the
 * one difference — only `booked` holds a `professional_service_reservations` row
 * and is consumed under the attendance / late-cancellation rules; `pre_booked`
 * holds and consumes nothing until `confirmPrebookings()` turns it into `booked`.
 *
 * Mirrored by `chk_ceb_status` (migration 553), so a new status goes in both.
 */
export const BOOKING_STATUSES = ['booked', 'pre_booked', 'waitlisted', 'cancelled'] as const;
export type BookingStatus = (typeof BOOKING_STATUSES)[number];

/** The statuses that hold a place on the occurrence. */
export const PLACE_HOLDING_BOOKING_STATUSES = ['booked', 'pre_booked'] as const;

/** `PLACE_HOLDING_BOOKING_STATUSES` as an SQL list: `ceb.status IN ${PLACE_HOLDING_STATUSES_SQL}`. */
export const PLACE_HOLDING_STATUSES_SQL = "('booked','pre_booked')";

/** A live booking: one holding a place, or one in the waiting list. */
export const LIVE_BOOKING_STATUSES_SQL = "('booked','pre_booked','waitlisted')";

/** Whether a booking status holds a place on its occurrence. */
export function holdsPlace(status: unknown): boolean {
  return status === 'booked' || status === 'pre_booked';
}
