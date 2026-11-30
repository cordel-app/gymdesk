/**
 * #3648 stage 3 — Booked vs Pre-booked, as the Admin reads it. The state is the
 * API's (`entitlement_state`, decided by `api/src/domain/prebooking.ts`); this
 * module only answers whether a row carries the Pre-booked one, so the Member's
 * Bookings tab, the Calendar's enrolled list and the recurring slots grid label
 * it from one place and never re-derive it from `prebooked_at` or a balance.
 */
export type BookingEntitlementState = 'booked' | 'pre_booked';

export function isPreBooked(row: { entitlement_state?: BookingEntitlementState | null | string }): boolean {
  return row.entitlement_state === 'pre_booked';
}
