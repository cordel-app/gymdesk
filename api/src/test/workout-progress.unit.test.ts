import { describe, it, expect } from 'vitest';
import { gymToday, parseBlockLevelInput, trainingProgress, workoutListedOn } from '../domain/workoutProgress';

describe('workoutProgress (#1370)', () => {
  it('uses the gym zone for today', () => {
    const now = new Date('2026-10-10T23:30:00Z');
    expect(gymToday(now, 'Europe/Madrid')).toBe('2026-10-11');
  });
  it('counts day/week/month, excluding future days, 0% when total is 0', () => {
    // 2026-10-14 is a Wednesday (weekday 2)
    const w = [{ id: 1, weekday: 0, blockIds: [10, 11] }, { id: 2, weekday: 2, blockIds: [20] }];
    const logs = [
      { blockId: 10, date: '2026-10-12' }, { blockId: 11, date: '2026-10-12' },
      { blockId: 20, date: '2026-10-14' },
    ];
    const p = trainingProgress(w, logs, '2026-10-14', 1);
    expect(p.day).toEqual({ completed: 1, total: 1, percent: 100 });
    expect(p.week).toEqual({ completed: 2, total: 2, percent: 100 });
    // Calendar month up to today = 10-01..10-14: Mondays 10/5,10/12 + Wednesdays 10/7,10/14 (#3401)
    expect(p.month.total).toBe(4);
    expect(p.month.completed).toBe(2);
    expect(trainingProgress([], [], '2026-10-14').day.percent).toBe(0);
  });
  it('a workout with a block missing is not done, but its logged block counts (#3494)', () => {
    const p = trainingProgress([{ id: 1, weekday: 2, blockIds: [1, 2] }], [{ blockId: 1, date: '2026-10-14' }], '2026-10-14');
    expect(p.day).toEqual({ completed: 0.5, total: 1, percent: 50 });
  });
});

describe('trainingProgress for a selected date (#1370 stage 2)', () => {
  // Mondays (weekday 0) in Oct 2026: 5, 12, 19, 26
  const w = [{ id: 1, weekday: 0, blockIds: [1] }];
  const logs = [{ blockId: 1, date: '2026-10-05' }, { blockId: 1, date: '2026-10-12' }];
  it('uses a rolling 7-day week ending on the selected date (#1524) and its calendar month (#3401)', () => {
    const p = trainingProgress(w, logs, '2026-10-14', 1, '2026-10-05');
    expect(p.day).toEqual({ completed: 1, total: 1, percent: 100 });
    // Last 7 days = 09-29..10-05: only Monday 10/5 (9/28 is out)
    expect(p.week).toEqual({ completed: 1, total: 1, percent: 100 });
    // October up to today (10-14): Mondays 10/5 and 10/12, both done
    expect(p.month).toEqual({ completed: 2, total: 2, percent: 100 });
  });
  it('a future selected day counts its own workouts (#1549), a future week none', () => {
    const p = trainingProgress(w, logs, '2026-10-14', 1, '2026-10-19');
    expect(p.day).toEqual({ completed: 0, total: 1, percent: 0 });
    expect(p.week.total).toBe(0);
    expect(p.month.total).toBe(2); // October capped at today: 10/5, 10/12
  });
  it('the window includes both boundary days (#1524)', () => {
    const wed = [{ id: 1, weekday: 2, blockIds: [1] }];
    // 7 days ending Wed 10-14 start Thu 10-08, so Wed 10-07 is out and 10-14 is in
    expect(trainingProgress(wed, [], '2026-10-14').week.total).toBe(1);
    // October up to 10-14: Wed 10/7 and 10/14; September's are out
    expect(trainingProgress(wed, [], '2026-10-14').month.total).toBe(2);
  });
  it('a past date reports its own whole calendar month, not today\'s (#3401)', () => {
    // All of October: Mondays 5, 12, 19, 26
    expect(trainingProgress(w, logs, '2026-11-20', 1, '2026-10-14').month).toEqual({ completed: 2, total: 4, percent: 50 });
  });
  it('a month across a year boundary is its own calendar month (#3401)', () => {
    // Mondays of December 2025: 1, 8, 15, 22, 29
    expect(trainingProgress(w, [], '2026-01-03', 1, '2025-12-15').month.total).toBe(5);
  });
  it('a month that has not started yet reads 0 %', () => {
    expect(trainingProgress(w, [], '2026-10-14', 1, '2026-11-02').month).toEqual({ completed: 0, total: 0, percent: 0 });
  });
});

describe('partial completion and unscheduled workouts (#3494)', () => {
  // 2026-10-14 is a Wednesday (weekday 2)
  const w = [{ id: 1, weekday: 2, blockIds: [1, 2] }];
  it('a workout contributes the mean of its blocks: Fully Done 1, Partially Done 0.5', () => {
    expect(trainingProgress(w, [{ blockId: 1, date: '2026-10-14' }], '2026-10-14').day)
      .toEqual({ completed: 0.5, total: 1, percent: 50 });
    expect(trainingProgress(w, [{ blockId: 1, date: '2026-10-14', level: 'partial' }], '2026-10-14').day)
      .toEqual({ completed: 0.25, total: 1, percent: 25 });
  });
  it('a block logged twice counts its highest level once', () => {
    const logs = [
      { blockId: 1, date: '2026-10-14', level: 'partial' }, { blockId: 1, date: '2026-10-14', level: 'done' },
      { blockId: 1, date: '2026-10-14', level: 'done' }, { blockId: 2, date: '2026-10-14', level: 'done' },
    ];
    expect(trainingProgress(w, logs, '2026-10-14').day).toEqual({ completed: 1, total: 1, percent: 100 });
  });
  it('a workout with no weekday is counted every day, inside its plan dates', () => {
    const any = [{ id: 2, weekday: null, blockIds: [5], startDate: '2026-10-13', endDate: null }];
    const p = trainingProgress(any, [{ blockId: 5, date: '2026-10-14' }], '2026-10-14');
    expect(p.day).toEqual({ completed: 1, total: 1, percent: 100 });
    expect(p.week).toEqual({ completed: 1, total: 2, percent: 50 }); // 10-13 and 10-14 only
  });
  it('parses the level: absent is done, anything else is refused', () => {
    expect(parseBlockLevelInput(undefined)).toBe('done');
    expect(parseBlockLevelInput('partial')).toBe('partial');
    expect(parseBlockLevelInput('half')).toMatch(/level must be/);
  });
});

describe('Workouts weekday numbering is Monday-first (#4662)', () => {
  // The week of Monday 2026-10-12 … Sunday 2026-10-18.
  const WEEK = ['2026-10-12', '2026-10-13', '2026-10-14', '2026-10-15', '2026-10-16', '2026-10-17', '2026-10-18'];
  for (let weekday = 0; weekday <= 6; weekday++) {
    it(`weekday ${weekday} is listed on ${WEEK[weekday]} and on no other day of that week`, () => {
      const w = { id: 1, weekday, blockIds: [1] };
      expect(WEEK.filter((date) => workoutListedOn(w, date))).toEqual([WEEK[weekday]]);
    });
  }
  it('Monday is 0 and Sunday is 6', () => {
    expect(workoutListedOn({ id: 1, weekday: 0, blockIds: [] }, '2026-10-12')).toBe(true); // Monday
    expect(workoutListedOn({ id: 1, weekday: 6, blockIds: [] }, '2026-10-18')).toBe(true); // Sunday
  });
});

describe('numbered workouts (#4719)', () => {
  // Wednesday 2026-10-14, in the week of Monday 12 … Sunday 18 October.
  const TODAY = '2026-10-14';
  const day1 = { id: 1, weekday: null, numberedDay: 1, blockIds: [10] };
  const day2 = { id: 2, weekday: null, numberedDay: 2, blockIds: [20] };

  it('is listed only on the dates it is selected for, never every day', () => {
    expect(workoutListedOn(day1, TODAY)).toBe(false);
    const selected = { ...day1, selectedDates: [TODAY], endDate: '2026-10-14' };
    expect(workoutListedOn(selected, TODAY)).toBe(true);
    expect(workoutListedOn(selected, '2026-10-15')).toBe(false);
    expect(workoutListedOn({ ...selected, endDate: '2026-10-13' }, TODAY)).toBe(false);
  });

  it('counts the whole week in progress, the weekdays still to come included at 0', () => {
    const friday = { id: 3, weekday: 4, blockIds: [30] };
    const p = trainingProgress([day1, day2, friday], [{ blockId: 10, date: '2026-10-12' }], TODAY);
    expect(p.week).toEqual({ completed: 1, total: 3, percent: 33 });
  });

  it('leaves the slots of a plan replaced mid-week to the plan that replaced it', () => {
    const old = { ...day1, startDate: '2026-10-01', endDate: '2026-10-13' };
    const current = { ...day2, startDate: '2026-10-14', endDate: null };
    expect(trainingProgress([old, current], [], TODAY).week.total).toBe(1);
  });

  it('counts each week of the month once, on its Sunday, and the current one on today', () => {
    // Weeks ending 4 and 11 October, and the week in progress.
    expect(trainingProgress([day1], [{ blockId: 10, date: '2026-09-30' }], TODAY).month).toEqual({ completed: 1, total: 3, percent: 33 });
  });
});
