/**
 * #4536: which alert a member gets when **staff** change their place on a
 * session, and who gets it. The pure half; `api/staff-booking-alerts.ts` is the
 * I/O half (loads the members and the sender, writes the rows after the commit).
 *
 * - A booking staff created that holds a place (`booked`, or `pre_booked`
 *   awaiting its balance) raises `staff_booking_added`. A staff-created
 *   waiting-list entry raises `staff_booking_waitlisted` (#4602; it was the
 *   Auto `waitlist_joined` until then, and is never both).
 * - A place-holding booking staff removed or cancelled raises
 *   `staff_booking_cancelled`. A waiting-list entry taken off keeps
 *   `waitlist_removed`; a row that was already cancelled raises nothing.
 * - Both are Staff alerts (`STAFF_NOTIFICATION_TYPES`). They are never sent to
 *   the person who acted: a staff user booking or cancelling the member record
 *   linked to their own account did it themselves (§ "not for actions
 *   performed by the Member themselves").
 * - #4602: every one of them carries the calendar icon
 *   (`STAFF_BOOKING_ALERT_ICON`), the same `payload.icon` a staff communication
 *   carries when staff pick one, so the Members App and the push draw it the
 *   same way.
 */
import { holdsPlace } from './bookingStatus';
import type { CommunicationIcon } from './staffCommunication';

export type StaffBookingAlertType = 'staff_booking_added' | 'staff_booking_cancelled' | 'staff_booking_waitlisted';

/** #4602: the icon every Staff booking alert is sent with. */
export const STAFF_BOOKING_ALERT_ICON: CommunicationIcon = 'calendar';

export type StaffBookingChange =
  | { kind: 'added'; status: string }
  | { kind: 'cancelled'; previousStatus: string };

export function staffBookingAlertType(change: StaffBookingChange): StaffBookingAlertType | null {
  if (change.kind === 'added') {
    if (holdsPlace(change.status)) return 'staff_booking_added';
    return change.status === 'waitlisted' ? 'staff_booking_waitlisted' : null;
  }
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
