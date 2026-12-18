import type { StatusTone } from './memberChrome';

/**
 * #4619 — the status chip a collapsed My Bookings card lays over the bottom-left
 * corner of its image. Presentation only: it reads the status the API already
 * reports and decides nothing about the booking.
 *
 * Only the member's **own booking** gets a chip. The availability indicators a
 * card shows when the member holds no booking (places left, *Full*, *Plan only*)
 * describe the event rather than a booking, so they stay in the card's time row.
 *
 * Each status reads in its own tone so it is recognised at a glance; the tones
 * are distinct within each tab (Upcoming: booked / pre-booked / waitlisted;
 * Past: present / absent / cancelled / pending), and the colours are the
 * Theme's own status colours, so a gym's theme recolours them.
 */
export interface BookingStatusChip {
  /** Key under `member_schedule`. */
  labelKey: string;
  tone: StatusTone;
}

/** An upcoming card's chip, or `null` when the member holds no booking on it. */
export function upcomingBookingChip(myStatus: string | null | undefined): BookingStatusChip | null {
  switch (myStatus) {
    case 'booked': return { labelKey: 'status_booked', tone: 'success' };
    case 'pre_booked': return { labelKey: 'status_pre_booked', tone: 'info' };
    case 'waitlisted': return { labelKey: 'waitlist_pos', tone: 'warning' };
    default: return null;
  }
}

/** A past booking's chip: cancelled first, then the attendance taken. */
export function pastBookingChip(item: { booking_status?: string | null; attendance_status?: string | null }): BookingStatusChip {
  if (item.booking_status === 'cancelled') return { labelKey: 'past_status_cancelled', tone: 'error' };
  if (item.attendance_status === 'present') return { labelKey: 'past_status_present', tone: 'success' };
  if (item.attendance_status === 'absent') return { labelKey: 'past_status_absent', tone: 'warning' };
  return { labelKey: 'past_status_pending', tone: 'info' };
}
