import { describe, expect, it } from 'vitest';
import {
  calendarEventBadgeStatus, isCalendarEventFull, serviceOccupancyLabel,
} from '../lib/calendarEventFullness';
import { sessionEventView } from '../app/[locale]/calendar/calendarEventView';

describe('isCalendarEventFull (#4095)', () => {
  it('a scheduled class session at capacity is full', () => {
    expect(calendarEventBadgeStatus({ execution_status: 'scheduled', booked_count: 10, effective_capacity: 10 })).toBe('full');
  });

  it('below capacity stays scheduled, and releasing a place returns to scheduled', () => {
    expect(calendarEventBadgeStatus({ execution_status: 'scheduled', booked_count: '9', effective_capacity: '10' })).toBe('scheduled');
  });

  it('a manual Calendar Event at its own capacity is full', () => {
    expect(calendarEventBadgeStatus({ status: 'scheduled', booked_count: 3, capacity: 3 })).toBe('full');
  });

  it('an event with no capacity is never full', () => {
    expect(isCalendarEventFull({ status: 'scheduled', booked_count: 0, capacity: null })).toBe(false);
  });

  it('only overrides scheduled', () => {
    for (const s of ['not_used', 'completed', 'cancelled', 'draft']) {
      expect(calendarEventBadgeStatus({ execution_status: s, booked_count: 5, effective_capacity: 5 })).toBe(s);
    }
  });

  it('a Professional Services event at 1 / 1 on its only service is full', () => {
    expect(isCalendarEventFull({
      execution_status: 'scheduled', booked_count: 1, effective_capacity: 10,
      services: [{ capacity: 1, occupied: 1 }],
    })).toBe(true);
  });

  it('#4494: one full service among others with room makes the event full', () => {
    expect(isCalendarEventFull({
      execution_status: 'scheduled', booked_count: 1, effective_capacity: 10,
      services: [{ capacity: 2, occupied: 0 }, { capacity: 1, occupied: 1 }],
    })).toBe(true);
  });

  it('#4494: once no service is at its capacity the event is no longer full', () => {
    expect(calendarEventBadgeStatus({
      execution_status: 'scheduled', booked_count: 1, effective_capacity: 10,
      services: [{ capacity: 2, occupied: 1 }, { capacity: 1, occupied: 0 }],
    })).toBe('scheduled');
  });

  it('a service reporting no capacity never makes the event full', () => {
    expect(isCalendarEventFull({
      execution_status: 'scheduled', booked_count: 0, effective_capacity: 10,
      services: [{ capacity: null, occupied: 0 }],
    })).toBe(false);
  });

  it('the event ceiling still makes a service event full', () => {
    expect(isCalendarEventFull({
      execution_status: 'scheduled', booked_count: 2, effective_capacity: 2,
      services: [{ capacity: 2, occupied: 1 }, { capacity: 2, occupied: 1 }],
    })).toBe(true);
  });

  it('labels a service occupancy', () => {
    expect(serviceOccupancyLabel({ capacity: 1, occupied: 1 })).toBe('1/1');
    expect(serviceOccupancyLabel({ capacity: null, occupied: 0 })).toBeNull();
  });

  it('the session detail panel shows the same Full badge', () => {
    const base = {
      class_type_name: 'Yoga', starts_at: '2026-12-10T10:00:00Z', ends_at: '2026-12-10T11:00:00Z',
      professional_service_name: null, trainer_name: null, effective_trainer_name: null, space_name: null,
      effective_capacity: 2, status: 'scheduled', execution_status: 'scheduled',
    };
    expect(sessionEventView(base, 2).status).toBe('full');
    expect(sessionEventView(base, 1).status).toBe('scheduled');
  });
});
