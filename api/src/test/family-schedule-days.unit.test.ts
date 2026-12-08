// #4093 — familyScheduleDays() keeps only the slots a family member holds.
import { describe, expect, it } from 'vitest';
import { familyScheduleDays, slotIdentityKey, type WeeklySlotDay } from '../domain/personalTrainingSlots';

const slot = (start: string) => ({
  weekday: 1, start_time: start, end_time: '11:00', activity_type_id: 1, professional_service_id: 2, center_id: null,
  professional_service_name: 'PT', activity_type_name: 'PT', center_name: null, dates: [], occurrence_count: 0,
  available_count: 0, already_booked_count: 0, prebooked_count: 0, fully_available: false, availability_percent: 0, selected: false,
});

describe('familyScheduleDays', () => {
  const days: WeeklySlotDay[] = [{ weekday: 1, slots: [slot('10:00'), slot('12:00')] }, { weekday: 2, slots: [] }];

  it('keeps every column and no slot when the family holds none', () => {
    expect(familyScheduleDays(days, new Set())).toEqual([{ weekday: 1, slots: [] }, { weekday: 2, slots: [] }]);
  });

  it('keeps only the held slots', () => {
    const out = familyScheduleDays(days, new Set([slotIdentityKey(slot('12:00'))]));
    expect(out[0].slots.map((s) => s.start_time)).toEqual(['12:00']);
  });
});
