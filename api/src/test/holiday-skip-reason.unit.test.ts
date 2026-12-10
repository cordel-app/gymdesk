// #4228: the pure rule deciding whether a generated occurrence is kept out by
// a gym holiday, closure or special opening hours.

import { describe, expect, it } from 'vitest';
import { holidaySkipReason, type HolidayRow } from '../domain/operatingHours';

function holiday(overrides: Partial<HolidayRow>): HolidayRow {
  return {
    date_start: '2026-12-24', date_end: '2026-12-24',
    start_time: null, end_time: null, is_closed: true, annual_renewal: false,
    ...overrides,
  };
}

describe('holidaySkipReason', () => {
  it('keeps every occurrence on a date no holiday covers', () => {
    expect(holidaySkipReason([holiday({})], '2026-12-23', '09:00', '10:00')).toBeNull();
    expect(holidaySkipReason([], '2026-12-24', '09:00', '10:00')).toBeNull();
  });

  it('skips every occurrence on a full-day closure, including a multi-day one', () => {
    const h = holiday({ date_start: '2026-12-24', date_end: '2026-12-26' });
    expect(holidaySkipReason([h], '2026-12-25', '07:00', '08:00')).toBe('closed');
  });

  it('matches an annual closure on later years, across new year', () => {
    const h = holiday({ date_start: '2023-12-31', date_end: '2024-01-01', annual_renewal: true });
    expect(holidaySkipReason([h], '2027-01-01', '09:00', '10:00')).toBe('closed');
    expect(holidaySkipReason([h], '2027-01-02', '09:00', '10:00')).toBeNull();
  });

  it('keeps an occurrence only when it fits wholly inside the special hours', () => {
    const h = holiday({ is_closed: false, start_time: '10:00:00', end_time: '14:00:00' });
    expect(holidaySkipReason([h], '2026-12-24', '10:00', '14:00')).toBeNull();
    expect(holidaySkipReason([h], '2026-12-24', '09:30', '10:30')).toBe('outside_special_hours');
    expect(holidaySkipReason([h], '2026-12-24', '13:30', '14:30')).toBe('outside_special_hours');
    expect(holidaySkipReason([h], '2026-12-24', '18:00', '19:00')).toBe('outside_special_hours');
  });
});
