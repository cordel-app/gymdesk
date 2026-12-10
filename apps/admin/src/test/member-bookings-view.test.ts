// #2720 — the Bookings tab's labels: attendance over a booked place, else the booking status.
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PAST_SORT, DEFAULT_UPCOMING_SORT, EMPTY_PAST_BOOKING_FILTERS, bookingLocation, bookingStatusKey,
  bookingStatusTone, defaultPastRange, eventCancelled, nextBookingSort, pastBookingsQuery, pastRangeInvalid,
  upcomingBookingsQuery,
} from '../app/[locale]/members/bookingsTabView';

describe('bookingsTabView (#2720)', () => {
  it('reads a recorded attendance on a booked place, else the booking status', () => {
    expect(bookingStatusKey({ status: 'booked', attendance_status: 'present' })).toBe('calendar.attendance_present');
    expect(bookingStatusKey({ status: 'booked', attendance_status: 'absent' })).toBe('calendar.attendance_absent');
    expect(bookingStatusKey({ status: 'booked', attendance_status: 'pending' })).toBe('members.booking_status_booked');
    expect(bookingStatusKey({ status: 'waitlisted', attendance_status: 'pending' })).toBe('members.booking_status_waitlisted');
    expect(bookingStatusKey({ status: 'cancelled', attendance_status: 'absent' })).toBe('members.booking_status_cancelled');
    expect(bookingStatusKey({ status: 'odd', attendance_status: null })).toBe('members.booking_status_unknown');
  });

  it('#3648 stage 3: a booked place awaiting its credit reads Pre-booked, until attendance is recorded', () => {
    expect(bookingStatusKey({ status: 'booked', attendance_status: 'pending', entitlement_state: 'pre_booked' }))
      .toBe('members.booking_status_pre_booked');
    expect(bookingStatusKey({ status: 'booked', attendance_status: 'pending', entitlement_state: 'booked' }))
      .toBe('members.booking_status_booked');
    expect(bookingStatusKey({ status: 'booked', attendance_status: 'present', entitlement_state: 'pre_booked' }))
      .toBe('calendar.attendance_present');
    expect(bookingStatusKey({ status: 'cancelled', attendance_status: null, entitlement_state: null }))
      .toBe('members.booking_status_cancelled');
  });

  it('joins the center and space it has, and flags a cancelled event', () => {
    expect(bookingLocation({ center_name: 'Downtown', space_name: 'Room 1' })).toBe('Downtown · Room 1');
    expect(bookingLocation({ center_name: null, space_name: ' Room 1 ' })).toBe('Room 1');
    expect(bookingLocation({ center_name: '', space_name: null })).toBeNull();
    expect(eventCancelled({ session_status: 'cancelled' })).toBe(true);
    expect(eventCancelled({ session_status: 'scheduled' })).toBe(false);
  });
});

describe('bookingsTabView (#4217 stage 1)', () => {
  it('defaults Past Events to today and the 59 days before it, across a month and a year boundary', () => {
    expect(defaultPastRange('2026-12-10')).toEqual({ from: '2026-10-12', to: '2026-12-10' });
    expect(defaultPastRange('2026-02-15')).toEqual({ from: '2025-12-18', to: '2026-02-15' });
  });

  it('flags a range whose start is after its end, and nothing else', () => {
    expect(pastRangeInvalid({ from: '2026-02-01', to: '2026-01-01' })).toBe(true);
    expect(pastRangeInvalid({ from: '2026-01-01', to: '2026-01-01' })).toBe(false);
    expect(pastRangeInvalid({ from: '', to: '2026-01-01' })).toBe(false);
  });

  it('sends the filters, the range, the sort and the page', () => {
    const q = new URLSearchParams(pastBookingsQuery(
      { ...EMPTY_PAST_BOOKING_FILTERS, status: 'present' }, 2,
      { from: '2026-10-12', to: '2026-12-10' }, { key: 'trainer', direction: 'asc' },
    ));
    expect(Object.fromEntries(q)).toEqual({
      status: 'present', from: '2026-10-12', to: '2026-12-10', sort: 'trainer', order: 'asc', page: '2',
    });
    expect(new URLSearchParams(pastBookingsQuery(EMPTY_PAST_BOOKING_FILTERS, 1)).get('from')).toBeNull();
    expect(Object.fromEntries(new URLSearchParams(upcomingBookingsQuery(DEFAULT_UPCOMING_SORT))))
      .toEqual({ scope: 'upcoming', sort: 'date', order: 'asc' });
  });

  it('reverses the same header and starts another ascending', () => {
    expect(nextBookingSort(DEFAULT_PAST_SORT, 'date')).toEqual({ key: 'date', direction: 'asc' });
    expect(nextBookingSort(DEFAULT_PAST_SORT, 'event')).toEqual({ key: 'event', direction: 'asc' });
  });

  it('draws each status in an existing StatusBadge tone', () => {
    expect(bookingStatusTone({ status: 'booked', attendance_status: 'present' })).toBe('completed');
    expect(bookingStatusTone({ status: 'booked', attendance_status: 'absent' })).toBe('failed');
    expect(bookingStatusTone({ status: 'pre_booked', attendance_status: 'pending', entitlement_state: 'pre_booked' })).toBe('pending');
    expect(bookingStatusTone({ status: 'booked', attendance_status: 'pending' })).toBe('active');
    expect(bookingStatusTone({ status: 'waitlisted', attendance_status: null })).toBe('in_progress');
    expect(bookingStatusTone({ status: 'cancelled', attendance_status: null })).toBe('cancelled');
  });
});
