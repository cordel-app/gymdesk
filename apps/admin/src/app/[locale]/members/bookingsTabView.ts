/**
 * #2720 — what the Member card's Bookings tab says about one booking. Pure: the
 * split into upcoming and past is the API's (`domain/memberBookingHistory.ts`),
 * this module only picks locale keys and joins the location line.
 */

import { holdsPlace, isPreBooked, type BookingEntitlementState } from '@/lib/bookingEntitlement';
import { nextSort, type ListSort } from '@/lib/listSort';

export interface MemberBooking {
  id: number;
  status: 'booked' | 'pre_booked' | 'waitlisted' | 'cancelled' | string;
  waitlist_position: number | null;
  attendance_status: 'pending' | 'present' | 'absent' | string | null;
  /** #3648 stage 3: Booked vs Pre-booked on a booked place, the API's; null otherwise. */
  entitlement_state?: BookingEntitlementState | null;
  /** #4217: the occurrence the booking is on, which the row's Calendar action opens. */
  calendar_event_id?: number | null;
  starts_at: string;
  ends_at: string | null;
  session_status: string | null;
  event_name: string | null;
  center_name: string | null;
  space_name: string | null;
  trainer_name: string | null;
  professional_service_name: string | null;
  /** #4598: who the booking is for (Upcoming only), the card's Member first — the API decides the unit. */
  beneficiaries?: { member_id: number; name: string | null }[];
}

/** #4598: the Beneficiaries column's lines — each name once, in the API's order; an unnamed Member reads `#id`. */
export function bookingBeneficiaryNames(b: Pick<MemberBooking, 'beneficiaries'>): string[] {
  return (b.beneficiaries ?? []).map((x) => (x.name && x.name.trim()) || `#${x.member_id}`);
}

export interface MemberBookingsResponse {
  upcoming: MemberBooking[];
  past: MemberBooking[];
}

/**
 * The booking's own status label: the attendance once it was recorded on a
 * booked place (Present / Absent), else Pre-booked for a place awaiting its
 * credit (#3648), else the booking status itself.
 */
export function bookingStatusKey(b: Pick<MemberBooking, 'status' | 'attendance_status' | 'entitlement_state'>): string {
  if (holdsPlace(b.status) && b.attendance_status === 'present') return 'calendar.attendance_present';
  if (holdsPlace(b.status) && b.attendance_status === 'absent') return 'calendar.attendance_absent';
  // #3648 stage 3 / #4098: a place held before its credit arrived reads Pre-booked.
  if (holdsPlace(b.status) && isPreBooked(b)) return 'members.booking_status_pre_booked';
  if (b.status === 'booked' || b.status === 'waitlisted' || b.status === 'cancelled') {
    return `members.booking_status_${b.status}`;
  }
  return 'members.booking_status_unknown';
}

/**
 * #4217 — the chip tone of a booking's status: one of `StatusBadge`'s existing
 * palette keys, so a booking status declares no colour of its own. Present is
 * the green of a completed thing, Absent the red of a failed one, Pre-booked the
 * waiting tone, Booked the green of an active one, a waiting-list place the
 * blue-grey of something in progress, Cancelled the red of a cancelled one.
 */
export function bookingStatusTone(b: Pick<MemberBooking, 'status' | 'attendance_status' | 'entitlement_state'>): string {
  if (holdsPlace(b.status) && b.attendance_status === 'present') return 'completed';
  if (holdsPlace(b.status) && b.attendance_status === 'absent') return 'failed';
  if (holdsPlace(b.status) && isPreBooked(b)) return 'pending';
  if (b.status === 'booked') return 'active';
  if (b.status === 'waitlisted') return 'in_progress';
  if (b.status === 'cancelled') return 'cancelled';
  return 'inactive';
}

/** A second line beside the status when the gym cancelled the event itself. */
export function eventCancelled(b: Pick<MemberBooking, 'session_status'>): boolean {
  return b.session_status === 'cancelled';
}

/** Center · Space, whichever exist; `null` renders `—`. */
export function bookingLocation(b: Pick<MemberBooking, 'center_name' | 'space_name'>): string | null {
  const parts = [b.center_name, b.space_name].map((p) => p?.trim()).filter((p): p is string => !!p);
  return parts.length ? parts.join(' · ') : null;
}

/**
 * #4217 — the columns both Bookings tables sort by (`domain/memberBookingSort.ts`
 * in the API, which orders the rows; this module only builds the query).
 */
export type MemberBookingSortKey = 'event' | 'date' | 'time' | 'status' | 'location' | 'trainer' | 'professional_service';

/** Upcoming keeps its nearest-first order and Past its most-recent-first one until a header is clicked. */
export const DEFAULT_UPCOMING_SORT: ListSort<MemberBookingSortKey> = { key: 'date', direction: 'asc' };
export const DEFAULT_PAST_SORT: ListSort<MemberBookingSortKey> = { key: 'date', direction: 'desc' };

/** A header click on one of the two tables. */
export function nextBookingSort(current: ListSort<MemberBookingSortKey>, key: string): ListSort<MemberBookingSortKey> {
  return nextSort(current, key as MemberBookingSortKey);
}

/** `GET /members/:id/bookings?scope=upcoming&sort=…&order=…`. */
export function upcomingBookingsQuery(sort: ListSort<MemberBookingSortKey>): string {
  const params = new URLSearchParams({ scope: 'upcoming', sort: sort.key, order: sort.direction });
  return params.toString();
}

/** #4217 §5 — the Past Events date range, inclusive gym-local dates (`YYYY-MM-DD`), `''` for no bound. */
export interface PastBookingRange {
  from: string;
  to: string;
}

/** The Past Events default: today and the 59 calendar days before it, inclusive (60 days). */
export const PAST_DEFAULT_RANGE_DAYS = 60;

function addDays(isoDate: string, days: number): string {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** The default range for a gym-local `today` (`YYYY-MM-DD`, from `gymWallIso()`). */
export function defaultPastRange(today: string): PastBookingRange {
  return { from: addDays(today, -(PAST_DEFAULT_RANGE_DAYS - 1)), to: today };
}

/** A range the API would refuse (`from` after `to`); the controls show it and nothing is fetched. */
export function pastRangeInvalid(r: PastBookingRange): boolean {
  return r.from !== '' && r.to !== '' && r.from > r.to;
}

/** #2731 — `GET /members/:id/bookings?scope=upcoming`: the Upcoming list alone. */
export interface MemberUpcomingBookingsResponse {
  upcoming: MemberBooking[];
}

export interface PastBookingOption {
  id: number;
  name: string | null;
}

/** The status values the API's Status filter accepts (`PAST_BOOKING_STATUS_FILTERS`). */
export type PastBookingStatusFilter = 'booked' | 'present' | 'absent' | 'waitlisted' | 'cancelled';

/** #2731 — `GET /members/:id/bookings/past`: one page of the filtered history. */
export interface PastBookingsPage {
  rows: MemberBooking[];
  total: number;
  page: number;
  page_size: number;
  options: {
    activities: PastBookingOption[];
    centers: PastBookingOption[];
    trainers: PastBookingOption[];
    professional_services: PastBookingOption[];
    statuses: PastBookingStatusFilter[];
  };
}

/** The five filters of the Past Events section; `''` is "any". */
export interface PastBookingFilters {
  activity_type_id: string;
  center_id: string;
  trainer_membership_id: string;
  status: string;
  professional_service_id: string;
}

export const EMPTY_PAST_BOOKING_FILTERS: PastBookingFilters = {
  activity_type_id: '', center_id: '', trainer_membership_id: '', status: '', professional_service_id: '',
};

export function hasPastBookingFilters(f: PastBookingFilters): boolean {
  return Object.values(f).some((v) => v !== '');
}

/**
 * The query string of one page: every chosen filter, combined, plus the page,
 * and (#4217) the date range and the sort.
 */
export function pastBookingsQuery(
  f: PastBookingFilters,
  page: number,
  range: PastBookingRange = { from: '', to: '' },
  sort: ListSort<MemberBookingSortKey> = DEFAULT_PAST_SORT,
): string {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(f)) if (v !== '') params.set(k, v);
  if (range.from) params.set('from', range.from);
  if (range.to) params.set('to', range.to);
  params.set('sort', sort.key);
  params.set('order', sort.direction);
  params.set('page', String(page));
  return params.toString();
}

/** How many pages `total` rows take (at least one, so "Page 1 of 1" on an empty list). */
export function pastBookingsPageCount(total: number, pageSize: number): number {
  return Math.max(1, Math.ceil(total / Math.max(1, pageSize)));
}

/** The Status filter's label key for one value, the same words the Status column uses. */
export function pastStatusFilterKey(s: PastBookingStatusFilter | string): string {
  if (s === 'present') return 'calendar.attendance_present';
  if (s === 'absent') return 'calendar.attendance_absent';
  return bookingStatusKey({ status: s, attendance_status: null });
}
