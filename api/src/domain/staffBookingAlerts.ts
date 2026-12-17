/**
 * #4536: which alert a member gets when **staff** change their place on a
 * session, and who gets it. The pure half; `api/staff-booking-alerts.ts` is the
 * I/O half (loads the members and the sender, writes the rows after the commit).
 *
 * - A booking staff created that holds a place (`booked`, or `pre_booked`
 *   awaiting its balance) raises `staff_booking_added`. A staff-created
 *   waiting-list entry keeps its own `waitlist_joined` and raises nothing else.
 * - A place-holding booking staff removed or cancelled raises
 *   `staff_booking_cancelled`. A waiting-list entry taken off keeps
 *   `waitlist_removed`; a row that was already cancelled raises nothing.
 * - Both are Staff alerts (`STAFF_NOTIFICATION_TYPES`). They are never sent to
 *   the person who acted: a staff user booking or cancelling the member record
 *   linked to their own account did it themselves (§ "not for actions
 *   performed by the Member themselves").
 */
import { holdsPlace } from './bookingStatus';

export type StaffBookingAlertType = 'staff_booking_added' | 'staff_booking_cancelled';

export type StaffBookingChange =
  | { kind: 'added'; status: string }
  | { kind: 'cancelled'; previousStatus: string };

export function staffBookingAlertType(change: StaffBookingChange): StaffBookingAlertType | null {
  if (change.kind === 'added') return holdsPlace(change.status) ? 'staff_booking_added' : null;
  return holdsPlace(change.previousStatus) ? 'staff_booking_cancelled' : null;
}

/**
 * The members to alert: each once, never the actor's own member record
 * (`members.clerk_user_id` is the acting user's id).
 */
export function staffBookingAlertRecipients(
  members: Array<{ id: number; clerk_user_id: string | null }>,
  actorUserId: string | null,
): number[] {
  const out: number[] = [];
  for (const m of members) {
    const id = Number(m.id);
    if (out.includes(id)) continue;
    if (actorUserId && m.clerk_user_id && m.clerk_user_id === actorUserId) continue;
    out.push(id);
  }
  return out;
}
