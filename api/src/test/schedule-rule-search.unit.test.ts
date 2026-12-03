// #3895 stage 3 — the Search of `+ Add Schedule Rule` (`domain/scheduleRuleSearch.ts`):
// the slots a group of family members could take together.
import { describe, expect, it } from 'vitest';
import { participantRequirementMet, searchRuleSlots } from '../domain/scheduleRuleSearch';
import { occurrenceFreePlaces, type SlotDate, type WeeklySlot, type WeeklySlotDay } from '../domain/personalTrainingSlots';

const SID = 7;

function slot(start: string, dates: SlotDate[], over: Partial<WeeklySlot> = {}): WeeklySlot {
  return {
    weekday: 2, start_time: start, end_time: `${String(Number(start.slice(0, 2)) + 1).padStart(2, '0')}:00`,
    activity_type_id: 3, professional_service_id: SID, center_id: null,
    professional_service_name: 'PT', activity_type_name: 'Act', center_name: null,
    dates, occurrence_count: dates.length, available_count: 0, already_booked_count: 0, prebooked_count: 0,
    fully_available: false, availability_percent: 0, selected: false, ...over,
  };
}

const free = (date: string, places: number | null = null): SlotDate => ({ date, calendar_event_id: 1, status: 'available', free_places: places });
const full = (date: string): SlotDate => ({ date, calendar_event_id: 1, status: 'full' });
const days = (...slots: WeeklySlot[]): WeeklySlotDay[] => [{ weekday: 2, slots }];
const D = ['2026-12-08', '2026-12-15', '2026-12-22', '2026-12-29'];

describe('participantRequirementMet', () => {
  it('needs one member, and a family_only service its minimum', () => {
    expect(participantRequirementMet({ booking_type: 'open_group', min_participants: 3 }, 1)).toBe(true);
    expect(participantRequirementMet({ booking_type: 'open_group', min_participants: 3 }, 0)).toBe(false);
    expect(participantRequirementMet({ booking_type: 'family_only', min_participants: 2 }, 1)).toBe(false);
    expect(participantRequirementMet({ booking_type: 'family_only', min_participants: 2 }, 2)).toBe(true);
    expect(participantRequirementMet(null, 1)).toBe(true);
  });
});

describe('searchRuleSlots', () => {
  it('returns seven weekdays and keeps only slots free on more than half their dates', () => {
    const r = searchRuleSlots([days(
      slot('09:00', [free(D[0]), free(D[1]), free(D[2]), full(D[3])]),
      slot('10:00', [free(D[0]), free(D[1]), full(D[2]), full(D[3])]),
    )], SID);
    expect(r.days.map((d) => d.weekday)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(r.days[1].slots.map((s) => [s.start_time, s.available_count, s.availability_percent])).toEqual([['09:00', 3, 75]]);
    expect(r.offered).toBe(true);
    expect(r.days[0].slots).toEqual([]);
  });

  it('requires a free place for every selected member on a date', () => {
    const a = days(slot('09:00', [free(D[0], 1), free(D[1], 2), free(D[2], null), free(D[3], 1)]));
    const b = days(slot('09:00', [free(D[0], 1), free(D[1], 2), free(D[2], null), free(D[3], 1)]));
    expect(searchRuleSlots([a], SID).days[1].slots[0].available_count).toBe(4);
    // Two members: only the dates with 2+ (or unlimited) places count — 2 of 4 is not more than half.
    expect(searchRuleSlots([a, b], SID).days[1].slots).toEqual([]);
    expect(searchRuleSlots([a, b], SID).offered).toBe(true);
  });

  it('keeps only slots offered to every member, and a date every member can book', () => {
    const a = days(slot('09:00', [free(D[0]), free(D[1]), free(D[2]), free(D[3])]), slot('11:00', [free(D[0])]));
    const b = days(slot('09:00', [free(D[0]), { date: D[1], calendar_event_id: 1, status: 'already_booked' }, free(D[2]), free(D[3])]));
    const r = searchRuleSlots([a, b], SID);
    expect(r.days[1].slots.map((s) => [s.start_time, s.available_count])).toEqual([['09:00', 3]]);
  });

  it('ignores another service and reports nothing offered', () => {
    const r = searchRuleSlots([days(slot('09:00', [free(D[0])], { professional_service_id: 99 }))], SID);
    expect(r.offered).toBe(false);
    expect(r.days.every((d) => d.slots.length === 0)).toBe(true);
  });
});

describe('occurrenceFreePlaces', () => {
  it('is the lower of the event and service free places, null when unlimited', () => {
    const base = {
      calendar_event_id: 1, starts_at: '', ends_at: '', status: 'scheduled', activity_type_id: 1, activity_type_name: '',
      professional_service_id: 1, professional_service_name: '', center_id: null, center_name: null, member_booked: 0,
    };
    expect(occurrenceFreePlaces({ ...base, effective_capacity: null, booked_count: 3 })).toBeNull();
    expect(occurrenceFreePlaces({ ...base, effective_capacity: 5, booked_count: 2 })).toBe(3);
    expect(occurrenceFreePlaces({ ...base, effective_capacity: 5, booked_count: 1, service_max_capacity: 2, service_booked_count: 1 })).toBe(1);
  });
});
