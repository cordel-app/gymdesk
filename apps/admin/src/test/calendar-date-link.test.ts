// #4209 — the Professional Services Schedule's date links open the Calendar on
// the occurrence's day with that exact occurrence's panel open.
import { describe, expect, it } from 'vitest';
import { calendarEventOnDateHref, parseCalendarDateParam } from '@/lib/homeDashboard';

describe('calendar date deep link', () => {
  it('names the occurrence and its gym-local date', () => {
    expect(calendarEventOnDateHref(42, '2026-12-15', 'es')).toBe('/es/calendar?session=42&date=2026-12-15');
  });

  it('accepts only a real YYYY-MM-DD', () => {
    expect(parseCalendarDateParam('2026-12-15')).toBe('2026-12-15');
    expect(parseCalendarDateParam('2028-02-29')).toBe('2028-02-29');
    expect(parseCalendarDateParam('2026-02-30')).toBeNull();
    expect(parseCalendarDateParam('2026-1-5')).toBeNull();
    expect(parseCalendarDateParam('tomorrow')).toBeNull();
    expect(parseCalendarDateParam(null)).toBeNull();
  });
});
