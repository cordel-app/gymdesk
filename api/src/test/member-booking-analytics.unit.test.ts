// #4217 stage 2 — the Member Bookings tab overview's rules (domain/memberBookingAnalytics.ts).
import { describe, expect, it } from 'vitest';
import {
  ANALYTICS_FUTURE_WEEKS, ANALYTICS_PAST_WEEKS, analyticsWeeks, analyticsWindow, countsAsAttended, countsAsBooked,
  topActivities, weekStartOf, weeklyBookingSeries,
} from '../domain/memberBookingAnalytics';

const row = (starts_at: string, status = 'booked', attendance_status: string | null = 'pending', session_status = 'scheduled') =>
  ({ starts_at, status, attendance_status, session_status });

describe('booked and attended', () => {
  it('counts a Pre-booked session as booked, never a waiting-list place or a cancellation', () => {
    expect(countsAsBooked({ status: 'booked', session_status: 'scheduled' })).toBe(true);
    expect(countsAsBooked({ status: 'pre_booked', session_status: 'scheduled' })).toBe(true);
    expect(countsAsBooked({ status: 'waitlisted', session_status: 'scheduled' })).toBe(false);
    expect(countsAsBooked({ status: 'cancelled', session_status: 'scheduled' })).toBe(false);
    expect(countsAsBooked({ status: 'booked', session_status: 'cancelled' })).toBe(false);
  });

  it('counts only a present booking as attended', () => {
    expect(countsAsAttended({ status: 'booked', session_status: 'completed', attendance_status: 'present' })).toBe(true);
    expect(countsAsAttended({ status: 'booked', session_status: 'completed', attendance_status: 'absent' })).toBe(false);
    expect(countsAsAttended({ status: 'pre_booked', session_status: 'scheduled', attendance_status: 'pending' })).toBe(false);
    expect(countsAsAttended({ status: 'cancelled', session_status: 'completed', attendance_status: 'present' })).toBe(false);
  });
});

describe('weeks', () => {
  it('starts a week on the gym’s first day', () => {
    // 2026-12-10 is a Thursday.
    expect(weekStartOf('2026-12-10', 1)).toBe('2026-12-07'); // Monday
    expect(weekStartOf('2026-12-10', 0)).toBe('2026-12-06'); // Sunday
    expect(weekStartOf('2026-12-07', 1)).toBe('2026-12-07');
    expect(weekStartOf('2026-12-06', 1)).toBe('2026-11-30');
  });

  it('spans the past weeks, the current one and the future ones', () => {
    const weeks = analyticsWeeks('2026-12-10', 1);
    expect(weeks).toHaveLength(ANALYTICS_PAST_WEEKS + 1 + ANALYTICS_FUTURE_WEEKS);
    expect(weeks[ANALYTICS_PAST_WEEKS]).toBe('2026-12-07');
    expect(weeks[0]).toBe('2026-09-14');
    expect(weeks[weeks.length - 1]).toBe('2027-01-04');
  });

  it('reads the window in the gym’s zone', () => {
    const w = analyticsWindow('2026-12-10', 'Europe/Madrid', 1);
    expect(w.from).toBe('2026-09-13 22:00:00'); // Madrid is UTC+2 in September
    expect(w.to).toBe('2027-01-10 23:00:00'); // and UTC+1 in January
  });
});

describe('weeklyBookingSeries', () => {
  it('groups by the gym-local week, counting Pre-booked as booked and only present as attended', () => {
    const series = weeklyBookingSeries([
      row('2026-12-07 09:00:00', 'booked', 'present', 'completed'),
      row('2026-12-08 09:00:00', 'booked', 'absent', 'completed'),
      row('2026-12-12 10:00:00', 'pre_booked'),
      row('2026-12-09 09:00:00', 'booked', 'present', 'cancelled'), // cancelled event
      row('2026-12-09 09:00:00', 'waitlisted'),
    ], '2026-12-10', 'Europe/Madrid', 1);
    const current = series.find((w) => w.week_start === '2026-12-07')!;
    expect(current).toEqual({ week_start: '2026-12-07', booked: 3, attended: 1 });
    expect(series.filter((w) => w.booked > 0)).toHaveLength(1);
  });

  it('puts a session on the gym-local day, not the UTC one', () => {
    // Sunday 23:30 UTC is Monday 00:30 in Madrid: the next week.
    const series = weeklyBookingSeries([row('2026-12-06 23:30:00')], '2026-12-10', 'Europe/Madrid', 1);
    expect(series.find((w) => w.week_start === '2026-12-07')!.booked).toBe(1);
    expect(series.find((w) => w.week_start === '2026-11-30')!.booked).toBe(0);
  });

  it('keeps every week, empty ones as zero', () => {
    const series = weeklyBookingSeries([], '2026-12-10', 'UTC', 1);
    expect(series.every((w) => w.booked === 0 && w.attended === 0)).toBe(true);
    expect(series).toHaveLength(ANALYTICS_PAST_WEEKS + 1 + ANALYTICS_FUTURE_WEEKS);
  });
});

describe('topActivities', () => {
  it('ranks by attendance, keeps ten and shares the ten’s own total', () => {
    const rows = Array.from({ length: 12 }, (_, i) => ({ activity_type_id: i + 1, name: `A${String(i + 1).padStart(2, '0')}`, attended: i + 1 }));
    const { activities, total } = topActivities(rows);
    expect(activities).toHaveLength(10);
    expect(activities[0].activity_type_id).toBe(12);
    expect(activities[9].activity_type_id).toBe(3);
    expect(total).toBe(12 + 11 + 10 + 9 + 8 + 7 + 6 + 5 + 4 + 3);
    expect(activities[0].share).toBeCloseTo((12 / 75) * 100, 1);
    const sum = activities.reduce((s, a) => s + a.share, 0);
    expect(sum).toBeGreaterThan(99.5);
    expect(sum).toBeLessThan(100.5);
  });

  it('breaks a tie by name and drops an activity nobody attended', () => {
    const { activities } = topActivities([
      { activity_type_id: 1, name: 'Yoga', attended: 2 },
      { activity_type_id: 2, name: 'Boxing', attended: 2 },
      { activity_type_id: 3, name: 'Pilates', attended: 0 },
    ]);
    expect(activities.map((a) => a.name)).toEqual(['Boxing', 'Yoga']);
    expect(activities.map((a) => a.share)).toEqual([50, 50]);
  });

  it('answers nothing for no attendance', () => {
    expect(topActivities([])).toEqual({ activities: [], total: 0 });
  });
});
