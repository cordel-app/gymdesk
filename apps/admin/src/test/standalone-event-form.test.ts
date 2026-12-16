import { describe, expect, it } from 'vitest';
import { EMPTY_FORM, type CalendarEventForm } from '../app/[locale]/calendar/CalendarEventModal';
import {
  clearActivityDefaults, standaloneFormError, withCenter, withCenterTrainers, withEventType, withSpace,
} from '../app/[locale]/calendar/standaloneEventForm';

// #4544: a standalone Calendar Event's fields and how an upstream change
// clears what it invalidates.
const spaces = [
  { id: 1, center_id: 10 },   // a Space of Center 10
  { id: 2, center_id: 20 },   // a Space of Center 20
  { id: 3, center_id: null }, // a Space of no Center
];
const form = (over: Partial<CalendarEventForm> = {}): CalendarEventForm => ({ ...EMPTY_FORM, title: 'Event', ...over });

describe('standalone event form (#4544)', () => {
  it('a new event starts with no type chosen and no intensity', () => {
    expect(EMPTY_FORM.event_type).toBe('');
    expect(EMPTY_FORM.intensity_level).toBe('');
    expect(EMPTY_FORM.activity_type_id).toBe('');
  });

  it('cannot be saved standalone without a type, nor Professional Services Based without a service', () => {
    expect(standaloneFormError(form())).toBe('error_event_type_required');
    expect(standaloneFormError(form({ event_type: 'professional_services' }))).toBe('error_event_services_required');
    expect(standaloneFormError(form({ event_type: 'professional_services', eligible_professional_service_ids: ['4'] }))).toBeNull();
    expect(standaloneFormError(form({ event_type: 'private' }))).toBeNull();
    // An Activity-based event keeps its existing rules.
    expect(standaloneFormError(form({ activity_type_id: '5' }))).toBeNull();
  });

  it('changing the Center clears a Space of another Center and keeps one of no Center', () => {
    expect(withCenter(form({ center_id: '10', space_id: '1' }), '20', spaces).space_id).toBe('');
    expect(withCenter(form({ center_id: '10', space_id: '3' }), '20', spaces).space_id).toBe('3');
    expect(withCenter(form({ center_id: '10', space_id: '1' }), '10', spaces).space_id).toBe('1');
  });

  it('choosing a Space with no Center gives the event the Space\'s Center', () => {
    expect(withSpace(form(), '2', spaces)).toMatchObject({ space_id: '2', center_id: '20' });
    expect(withSpace(form(), '3', spaces)).toMatchObject({ space_id: '3', center_id: '' });
  });

  it('a trainer the new Center does not hold is cleared', () => {
    const f = form({ trainer_membership_id: '7' });
    expect(withCenterTrainers(f, [{ gym_membership_id: 8 }]).trainer_membership_id).toBe('');
    expect(withCenterTrainers(f, [{ gym_membership_id: 7 }]).trainer_membership_id).toBe('7');
  });

  it('switching the type drops the other type\'s capacity or service list', () => {
    expect(withEventType(form({ capacity: '12' }), 'professional_services').capacity).toBe('');
    expect(withEventType(form({ eligible_professional_service_ids: ['4'] }), 'private').eligible_professional_service_ids).toEqual([]);
  });

  it('clearing the Activity drops everything it filled in but the times', () => {
    const f = clearActivityDefaults(form({
      activity_type_id: '5', color: '#f00', location_type: 'online', center_id: '10', space_id: '1',
      trainer_membership_id: '7', starts_at: '2026-12-20T10:00', ends_at: '2026-12-20T11:00',
    }));
    expect(f).toMatchObject({
      activity_type_id: '', color: '', location_type: 'physical', center_id: '', space_id: '', trainer_membership_id: '',
      starts_at: '2026-12-20T10:00', ends_at: '2026-12-20T11:00',
    });
  });
});
