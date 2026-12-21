import { describe, it, expect } from 'vitest';
import { stepWeek, addDays, canShowNextWeek, mondayIndex, parseTrainingDateParam, shiftWeek, shiftWeekWithin, swipeWeekDelta, weekDates, weekStart } from '../lib/trainingWeek';

describe('trainingWeek (#1370 stage 2)', () => {
  it('builds Monday-first weeks', () => {
    expect(weekDates('2026-10-14')).toEqual(['2026-10-12', '2026-10-13', '2026-10-14', '2026-10-15', '2026-10-16', '2026-10-17', '2026-10-18']);
    expect(weekStart('2026-10-18')).toBe('2026-10-12');
    expect(mondayIndex('2026-10-18')).toBe(6);
  });
  // #4661 / #4662 — My Nutrition and My Training both filter a day with mondayIndex:
  // Monday = 0 … Sunday = 6, what a Nutrition day's `weekday` and a workout's
  // `scheduled_weekday` store.
  it('numbers every day of the week Monday = 0 … Sunday = 6 for Nutrition and Workouts', () => {
    expect(weekDates('2026-12-23').map(mondayIndex)).toEqual([0, 1, 2, 3, 4, 5, 6]);
  });
  it('keeps the weekday when moving a week, across month and year edges', () => {
    expect(shiftWeek('2026-10-13', -1)).toBe('2026-10-06');
    expect(shiftWeek('2026-12-30', 1)).toBe('2027-01-06');
    expect(mondayIndex(shiftWeek('2026-10-13', 5))).toBe(mondayIndex('2026-10-13'));
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
  });
  it('only a long, mostly horizontal swipe changes the week', () => {
    expect(swipeWeekDelta(-80, 10)).toBe(1);
    expect(swipeWeekDelta(80, -10)).toBe(-1);
    expect(swipeWeekDelta(-30, 0)).toBe(0);
    expect(swipeWeekDelta(-80, 120)).toBe(0); // a vertical scroll
  });
});

describe('shiftWeekWithin / canShowNextWeek (#1815)', () => {
  const today = '2026-10-14'; // Wednesday
  it('goes back across month and year boundaries', () => {
    expect(shiftWeekWithin('2027-01-02', -1, '2027-01-02')).toBe('2026-12-26');
    expect(shiftWeekWithin('2026-10-14', -3, today)).toBe('2026-09-23');
  });
  it('never moves past the current week', () => {
    expect(shiftWeekWithin(today, 1, today)).toBe(today);
    expect(canShowNextWeek(today, today)).toBe(false);
  });
  it('lands on today, not a future day, when returning to the current week', () => {
    expect(shiftWeekWithin('2026-10-07', 1, today)).toBe('2026-10-14');
    expect(shiftWeekWithin('2026-10-09', 1, today)).toBe('2026-10-14');
    expect(canShowNextWeek('2026-10-07', today)).toBe(true);
  });
});

describe('stepWeek (#1816)', () => {
  const today = '2026-10-14';
  it('moves exactly one week and lands on the first day of another week', () => {
    expect(stepWeek('2026-10-14', -1, today)).toBe('2026-10-05');
    expect(stepWeek('2026-10-14', 1, today)).toBe('2026-10-19');
  });
  it('lands on today when the week is the current one', () => {
    expect(stepWeek('2026-10-07', 1, today)).toBe(today);
    expect(stepWeek('2026-10-21', -1, today)).toBe(today);
  });
  it('crosses month and year boundaries', () => {
    expect(stepWeek('2026-01-01', -1, today)).toBe('2025-12-22');
  });
});

describe('parseTrainingDateParam() (#4431)', () => {
  it('reads a real calendar date', () => {
    expect(parseTrainingDateParam('2026-12-15')).toBe('2026-12-15');
    expect(parseTrainingDateParam(' 2024-02-29 ')).toBe('2024-02-29');
  });

  it('answers null — today — for a missing or invalid date', () => {
    expect(parseTrainingDateParam(null)).toBeNull();
    expect(parseTrainingDateParam(undefined)).toBeNull();
    expect(parseTrainingDateParam('')).toBeNull();
    expect(parseTrainingDateParam('2026-12-1')).toBeNull();
    expect(parseTrainingDateParam('15/12/2026')).toBeNull();
    expect(parseTrainingDateParam('2026-13-01')).toBeNull();
    expect(parseTrainingDateParam('2026-02-30')).toBeNull();
    expect(parseTrainingDateParam('2025-02-29')).toBeNull();
    expect(parseTrainingDateParam('2026-12-15T10:00')).toBeNull();
  });
});
