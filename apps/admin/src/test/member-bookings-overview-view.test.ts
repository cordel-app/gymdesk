// #4217 stage 2 — the Bookings tab overview's labels and its Today week.
import { describe, expect, it } from 'vitest';
import { DEFAULT_GYM_FORMAT } from '@/lib/gymFormat';
import {
  hasWeeklyBookings, shareLabel, todayWeekIndex, topActivitySlices, weeklyAttendedLine, weeklyBookedBars,
} from '../app/[locale]/members/bookingsOverviewView';

const weeks = [
  { week_start: '2026-11-23', booked: 2, attended: 1 },
  { week_start: '2026-11-30', booked: 3, attended: 0 },
  { week_start: '2026-12-07', booked: 1, attended: 0 },
];

describe('bookingsOverviewView (#4217 stage 2)', () => {
  it('finds the week containing today, and none outside the chart', () => {
    expect(todayWeekIndex(weeks, '2026-12-10')).toBe(2);
    expect(todayWeekIndex(weeks, '2026-12-07')).toBe(2);
    expect(todayWeekIndex(weeks, '2026-12-06')).toBe(1);
    expect(todayWeekIndex(weeks, '2026-12-14')).toBe(-1);
    expect(todayWeekIndex(weeks, '2026-11-01')).toBe(-1);
  });

  it('draws one bar per week and the attended line on the same weeks, zero included', () => {
    const bars = weeklyBookedBars(weeks, DEFAULT_GYM_FORMAT);
    expect(bars.map((b) => b.value)).toEqual([2, 3, 1]);
    expect(bars[0].category).toBe('23/11/2026');
    const line = weeklyAttendedLine(weeks, DEFAULT_GYM_FORMAT, 'Attended');
    expect(line.points.map((p) => p.value)).toEqual([1, 0, 0]);
    expect(line.name).toBe('Attended');
  });

  it('says whether there is anything to draw', () => {
    expect(hasWeeklyBookings(weeks)).toBe(true);
    expect(hasWeeklyBookings(weeks.map((w) => ({ ...w, booked: 0, attended: 0 })))).toBe(false);
  });

  it('labels each donut slice with its count and its share of the Top 10', () => {
    const slices = topActivitySlices([
      { activity_type_id: 4, name: 'Yoga', attended: 2, share: 66.7 },
      { activity_type_id: 5, name: 'Boxing', attended: 1, share: 33.3 },
    ], DEFAULT_GYM_FORMAT);
    expect(slices.map((s) => [s.id, s.value])).toEqual([['4', 2], ['5', 1]]);
    expect(slices[0].valueLabel).toBe(`2 (${shareLabel(66.7, DEFAULT_GYM_FORMAT)})`);
  });
});
