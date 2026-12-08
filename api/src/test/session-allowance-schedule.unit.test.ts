// #4132 — which schedule a plan's Session Benefit line bills on.
import { describe, expect, it } from 'vitest';
import { fourWeekGridScheduleKey, sessionLineScheduleKey } from '../domain/sessionAllowanceSchedule';

const monthly = { interval: 1, unit: 'month' };
const fourWeekly = { interval: 4, unit: 'week' };
const gridSchedule = { key: 's2', anchorDate: '2026-11-02', cadence: fourWeekly }; // the grid epoch
const offGrid = { key: 's3', anchorDate: '2026-11-05', cadence: fourWeekly };
const base = { planStartsAt: '2026-12-08', planScheduleKey: 'plan', schedules: [] as typeof gridSchedule[] };

describe('sessionLineScheduleKey', () => {
  it('a one-off or unset allowance has no schedule', () => {
    expect(sessionLineScheduleKey({ ...base, frequency: 'once', planCadence: monthly })).toBeNull();
    expect(sessionLineScheduleKey({ ...base, frequency: null, planCadence: monthly })).toBeNull();
  });

  it('a weekly, monthly or yearly allowance takes the plan schedule', () => {
    for (const frequency of ['week', 'month', 'year'] as const) {
      expect(sessionLineScheduleKey({ ...base, frequency, planCadence: monthly })).toBe('plan');
    }
  });

  it('a plan with no cadence has no schedule to bill a renewal on', () => {
    expect(sessionLineScheduleKey({ ...base, frequency: 'week', planCadence: null })).toBeNull();
  });

  it('a 4-week grid allowance takes the plan schedule of a 4-weekly plan, else the owner\'s grid schedule', () => {
    expect(sessionLineScheduleKey({ ...base, frequency: 'four_weeks', planCadence: fourWeekly })).toBe('plan');
    expect(sessionLineScheduleKey({ ...base, frequency: 'four_weeks', planCadence: monthly, schedules: [offGrid, gridSchedule] })).toBe('s2');
    expect(sessionLineScheduleKey({ ...base, frequency: 'four_weeks', planCadence: monthly, schedules: [offGrid] })).toBeNull();
  });

  it('a 4-weekly allowance of a plan started before the grid rule keeps the plan schedule', () => {
    expect(sessionLineScheduleKey({ ...base, planStartsAt: '2025-01-10', frequency: 'four_weeks', planCadence: monthly })).toBe('plan');
  });
});

describe('fourWeekGridScheduleKey', () => {
  it('accepts a 28-day spelling on the grid and ignores other cadences', () => {
    expect(fourWeekGridScheduleKey([{ key: 'a', anchorDate: '2026-11-02', cadence: { interval: 28, unit: 'day' } }])).toBe('a');
    expect(fourWeekGridScheduleKey([{ key: 'b', anchorDate: '2026-11-01', cadence: monthly }])).toBeNull();
  });
});
