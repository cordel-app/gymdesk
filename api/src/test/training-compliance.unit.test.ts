// #3602 §5 — the weekly trend of the Training Progress dashboard reads each week
// against the Training Plan in force that week: a workout that plan schedules
// and that has no completed or partial log that week is 0 %, a workout absent
// from that week's plan is not missed (no value), and the average follows the
// same rule. Pure: `trainingComplianceDashboard()` over hand-built plans and logs.
import { describe, it, expect } from 'vitest';
import { trainingComplianceDashboard, type ComplianceWorkout } from '../domain/trainingCompliance';
import type { Completed } from '../domain/workoutProgress';

const TODAY = '2026-11-25'; // a Wednesday

// Plan A (completed, 1 Sep → 31 Oct): Legs on Monday, Arms on Tuesday.
// Plan B (active from Sunday 1 Nov): Legs on Monday, Core on Friday.
const workouts: ComplianceWorkout[] = [
  { id: 1, name: 'Legs', position: 1, weekday: 0, blockIds: [11], startDate: '2026-09-01', endDate: '2026-10-31' },
  { id: 2, name: 'Arms', position: 2, weekday: 1, blockIds: [21], startDate: '2026-09-01', endDate: '2026-10-31' },
  { id: 3, name: 'Legs', position: 1, weekday: 0, blockIds: [31], startDate: '2026-11-01', endDate: null },
  { id: 4, name: 'Core', position: 2, weekday: 4, blockIds: [41], startDate: '2026-11-01', endDate: null },
];

const logs: Completed[] = [
  { blockId: 31, date: '2026-11-23', level: 'done' }, // Legs, this week's Monday
  { blockId: 41, date: '2026-11-13', level: 'partial' }, // Core, Friday of the week of 9 Nov
];

const d = trainingComplianceDashboard(workouts, logs, TODAY);
const at = (monday: string) => d.trend.buckets.findIndex((b) => b.from === monday);
const valueOf = (name: string, monday: string) => {
  const s = d.trend.series.find((x) => x.name === name);
  return s ? s.values[at(monday)] : undefined;
};

describe('trainingComplianceDashboard — weekly trend (#3602 §5)', () => {
  it('reports 0 % for a workout the week\'s plan schedules but that has no log that week', () => {
    expect(at('2026-11-16')).toBeGreaterThanOrEqual(0);
    expect(valueOf('Legs', '2026-11-16')).toBe(0);
    expect(valueOf('Core', '2026-11-16')).toBe(0);
    expect(d.trend.average[at('2026-11-16')]).toBe(0);
  });

  it('does not count a workout absent from that week\'s plan as missed', () => {
    // Arms left the plan on 31 Oct: no value from the week of 2 Nov on, not a 0 %.
    expect(valueOf('Arms', '2026-11-02')).toBeNull();
    expect(valueOf('Arms', '2026-11-16')).toBeNull();
    // Core joined on 1 Nov: no value in the weeks before it.
    expect(valueOf('Core', '2026-10-19')).toBeNull();
  });

  it('reads a week a plan change cuts in two against the plan in force on each day', () => {
    // Week of 26 Oct (Mon) → 1 Nov (Sun): Plan A schedules Legs Mon 26 and Arms Tue 27, neither
    // logged; Plan B starts on the Sunday and schedules no Friday inside the week.
    expect(valueOf('Legs', '2026-10-26')).toBe(0);
    expect(valueOf('Arms', '2026-10-26')).toBe(0);
    expect(valueOf('Core', '2026-10-26')).toBeNull();
    expect(d.trend.average[at('2026-10-26')]).toBe(0);
  });

  it('averages the scheduled workouts only, a missed one counting as 0 %', () => {
    // Week of 9 Nov: Legs missed (0), Core partially done (50); Arms is not in the plan.
    expect(valueOf('Legs', '2026-11-09')).toBe(0);
    expect(valueOf('Core', '2026-11-09')).toBe(50);
    expect(d.trend.average[at('2026-11-09')]).toBe(25);
  });

  it('leaves a day after today out of the current week', () => {
    // This week: Legs done on Monday; Core's Friday has not come yet.
    expect(valueOf('Legs', '2026-11-23')).toBe(100);
    expect(valueOf('Core', '2026-11-23')).toBeNull();
    expect(d.trend.average[at('2026-11-23')]).toBe(100);
  });
});

describe('numbered workouts in the staff dashboard (#4719)', () => {
  const push: ComplianceWorkout = {
    id: 5, name: 'Push', position: 1, weekday: null, numberedDay: 1, blockIds: [51], selectedDates: ['2026-11-23', '2026-11-24'], startDate: '2026-11-02', endDate: null,
  };
  const pull: ComplianceWorkout = { ...push, id: 6, name: 'Pull', numberedDay: 2, blockIds: [61], selectedDates: [] };
  const n = trainingComplianceDashboard([pull, push], [
    { blockId: 51, date: '2026-11-23', level: 'done' }, { blockId: 51, date: '2026-11-24', level: 'partial' },
  ], TODAY);

  it('gives each one slot a week, worth its best session', () => {
    expect(n.week).toEqual({ completed: 1, total: 2, percent: 50 });
    // Four weeks are counted in the last 30 days: those of 2, 9 and 16 November, and this one.
    expect(n.workouts.map((w) => [w.name, w.value.completed, w.value.total])).toEqual([['Push', 1, 4], ['Pull', 0, 4]]);
  });

  it('reads a day from the workout selected for it', () => {
    expect(n.current_week_days.slice(0, 3).map((x) => x.percent)).toEqual([100, 50, null]);
    expect(n.day.total).toBe(0);
  });
});
