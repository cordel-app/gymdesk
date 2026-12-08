/**
 * #3648 stage 3 — Booked vs Pre-booked, as the Admin reads it. The state is the
 * API's (`entitlement_state`, decided by `api/src/domain/prebooking.ts`); this
 * module only answers whether a row carries the Pre-booked one, so the Member's
 * Bookings tab, the Calendar's enrolled list and the recurring slots grid label
 * it from one place and never re-derive it from `prebooked_at` or a balance.
 */
export type BookingEntitlementState = 'booked' | 'pre_booked';

export function isPreBooked(row: { entitlement_state?: BookingEntitlementState | null | string; status?: string }): boolean {
  return row.entitlement_state === 'pre_booked' || row.status === 'pre_booked';
}

/**
 * #4098: `booked` and `pre_booked` both hold a place on the occurrence, so both
 * are on its roster (the enrolled list, the attendees). Mirrors the API's
 * `holdsPlace()` (`api/src/domain/bookingStatus.ts`).
 */
export function holdsPlace(status: string | null | undefined): boolean {
  return status === 'booked' || status === 'pre_booked';
}
