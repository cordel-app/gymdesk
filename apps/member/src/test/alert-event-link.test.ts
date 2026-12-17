// #4602 — a Staff booking alert opens its Calendar Event: the Alerts page and
// the push tap build the same link, and the Calendar page reads it back.
import { describe, expect, it } from 'vitest';
import { alertEventPath, parseCalendarDeepLink, pushTapPath } from '../lib/alertEventLink';

const startsAt = '2026-12-20T09:00:00.000Z';

describe('alertEventPath()', () => {
  it('links each of the three Staff booking alerts to its event on its day', () => {
    for (const type of ['staff_booking_added', 'staff_booking_cancelled', 'staff_booking_waitlisted']) {
      const path = alertEventPath('es', { type, entity_type: 'session', entity_id: 42, payload: { starts_at: startsAt } });
      expect(path).toBe(`/es/calendar?event=42&date=${encodeURIComponent(startsAt)}`);
      expect(parseCalendarDeepLink(path!.split('?')[1])).toEqual({ eventId: 42, date: startsAt });
    }
  });

  it('links nothing for an Auto alert or a staff message', () => {
    for (const type of ['booking_confirmed', 'waitlist_joined', 'waitlist_removed', 'staff_message']) {
      expect(alertEventPath('en', { type, entity_type: 'session', entity_id: 42, payload: { starts_at: startsAt } })).toBeNull();
    }
  });

  it('links nothing without an event, and leaves an unreadable date out', () => {
    expect(alertEventPath('en', { type: 'staff_booking_added', entity_type: null, entity_id: null })).toBeNull();
    expect(alertEventPath('en', { type: 'staff_booking_added', entity_type: 'session', entity_id: 42, payload: { starts_at: 'soon' } }))
      .toBe('/en/calendar?event=42');
  });
});

describe('parseCalendarDeepLink()', () => {
  it('ignores a Calendar URL without a valid event id', () => {
    expect(parseCalendarDeepLink('')).toBeNull();
    expect(parseCalendarDeepLink('?event=abc')).toBeNull();
    expect(parseCalendarDeepLink('?event=0')).toBeNull();
    expect(parseCalendarDeepLink('?event=7&date=nope')).toEqual({ eventId: 7, date: null });
  });
});

describe('pushTapPath()', () => {
  it('opens the event for a Staff booking push, from FCM’s string data', () => {
    const data = { type: 'staff_booking_waitlisted', entity_type: 'session', entity_id: '9', payload: JSON.stringify({ starts_at: startsAt }) };
    expect(pushTapPath('ca', data)).toBe(`/ca/calendar?event=9&date=${encodeURIComponent(startsAt)}`);
  });

  it('opens the Alerts page for every other push, or a missing data block', () => {
    expect(pushTapPath('en', { type: 'staff_message', entity_type: 'session', entity_id: '9', payload: '{}' })).toBe('/en/notifications');
    expect(pushTapPath('en', undefined)).toBe('/en/notifications');
  });
});
