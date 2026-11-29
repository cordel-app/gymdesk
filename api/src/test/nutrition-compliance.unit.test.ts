// #3574: the staff Nutrition Progress dashboard's figures (pure).
import { describe, expect, it } from 'vitest';
import { nutritionComplianceDashboard, trendBuckets, type ComplianceMeal } from '../domain/nutritionCompliance';

// 2026-11-18 is a Wednesday.
const TODAY = '2026-11-18';
const breakfast = (over: Partial<ComplianceMeal> = {}): ComplianceMeal =>
  ({ id: 1, weekday: 7, key: '1', name: 'Breakfast', position: 1, ...over });
const lunchMonday: ComplianceMeal = { id: 2, weekday: 0, key: '2', name: 'Lunch', position: 2 };

describe('trendBuckets', () => {
  it('gives one Monday-first week per point, grouped under its Monday\'s month, up to the week of today (#3600)', () => {
    const b = trendBuckets(TODAY);
    // Mondays from 2026-09-01: Sep 7, 14, 21, 28; Oct 5, 12, 19, 26; Nov 2, 9, 16.
    expect(b.map((x) => x.from)).toEqual([
      '2026-09-07', '2026-09-14', '2026-09-21', '2026-09-28',
      '2026-10-05', '2026-10-12', '2026-10-19', '2026-10-26',
      '2026-11-02', '2026-11-09', '2026-11-16',
    ]);
    expect(b[3]).toEqual({ month: '2026-09', week: 4, from: '2026-09-28', to: '2026-10-04' });
    expect(b[4]).toEqual({ month: '2026-10', week: 1, from: '2026-10-05', to: '2026-10-11' });
    expect(b[10].to).toBe('2026-11-22');
  });

  it('gives a month five points when it has five Mondays', () => {
    // June 2026 has Mondays 1, 8, 15, 22, 29.
    const b = trendBuckets('2026-06-30');
    expect(b.filter((x) => x.month === '2026-06').map((x) => x.week)).toEqual([1, 2, 3, 4, 5]);
    expect(b[0].from).toBe('2026-04-06');
  });
});

describe('nutritionComplianceDashboard', () => {
  it('counts meal credit, a partial meal earning half, and leaves the future out', () => {
    const d = nutritionComplianceDashboard(
      [breakfast(), lunchMonday],
      [
        { mealId: 1, date: '2026-11-18' },
        { mealId: 1, date: '2026-11-17', level: 'partial' },
        { mealId: 2, date: '2026-11-16' },
      ],
      TODAY,
    );
    expect(d.current_week_days.map((x) => x.date)).toEqual(['2026-11-16', '2026-11-17', '2026-11-18', '2026-11-19', '2026-11-20', '2026-11-21', '2026-11-22']);
    // Monday: breakfast not done, lunch done → 1/2.
    expect(d.current_week_days[0].percent).toBe(50);
    expect(d.current_week_days[1].percent).toBe(50);
    expect(d.current_week_days[2].percent).toBe(100);
    expect(d.current_week_days[3]).toEqual({ date: '2026-11-19', percent: null, future: true });
    expect(d.previous_week_days[0].date).toBe('2026-11-09');
    expect(d.previous_week_days[0].percent).toBe(0);
    // Week: Mon (2 meals) + Tue + Wed breakfasts = 4 scheduled, 2.5 earned.
    expect(d.week).toEqual({ completed: 2.5, total: 4, percent: 63 });
    expect(d.month.total).toBe(18 + 3); // 18 breakfasts + Mondays 2, 9, 16
  });

  it('reads a window with nothing scheduled as null, never 0 %', () => {
    const d = nutritionComplianceDashboard([], [], TODAY);
    expect(d.week.percent).toBeNull();
    expect(d.current_week_days[0].percent).toBeNull();
    expect(d.meals).toEqual([]);
    expect(d.trend.series).toEqual([]);
    expect(d.trend.average.every((v) => v === null)).toBe(true);
  });

  it('groups meals by Base Meal across weekdays and plans, in Base Meal order', () => {
    const d = nutritionComplianceDashboard(
      [lunchMonday, breakfast({ id: 3, weekday: 1 }), breakfast({ id: 4, weekday: 2 })],
      [{ mealId: 3, date: '2026-11-17' }],
      TODAY,
    );
    expect(d.meals.map((m) => m.name)).toEqual(['Breakfast', 'Lunch']);
    // Tuesdays and Wednesdays in the 30 days 2026-10-20 → 2026-11-18: 5 + 5.
    expect(d.meals[0].value.total).toBe(10);
    expect(d.meals[0].value.completed).toBe(1);
  });

  it('only counts the assignment in force on each date', () => {
    const d = nutritionComplianceDashboard(
      [breakfast({ id: 1, plan: 10, to: '2026-11-15' }), breakfast({ id: 5, plan: 11, from: '2026-11-16' })],
      [{ mealId: 5, date: '2026-11-16' }],
      TODAY,
      [{ id: 10, order: 0, to: '2026-11-15' }, { id: 11, order: 1, from: '2026-11-16' }],
    );
    expect(d.week).toEqual({ completed: 1, total: 3, percent: 33 });
  });

  it('averages the meals that have a value at each point', () => {
    const d = nutritionComplianceDashboard(
      [breakfast({ from: '2026-11-02' }), { ...lunchMonday, from: '2026-11-02' }],
      [{ mealId: 2, date: '2026-11-02' }],
      TODAY,
    );
    const nov2 = d.trend.buckets.findIndex((b) => b.from === '2026-11-02');
    const series = Object.fromEntries(d.trend.series.map((s) => [s.name, s.values[nov2]]));
    expect(series).toEqual({ Breakfast: 0, Lunch: 100 });
    expect(d.trend.average[nov2]).toBe(50);
    expect(d.trend.average[0]).toBeNull();
  });

  it('reads a week of the applicable plan with no log as 0 %, and a meal absent from it as no value (#3600)', () => {
    // Plan 10 (breakfast daily) until 2026-11-08, then plan 11 (Monday lunch) from 2026-11-09.
    const d = nutritionComplianceDashboard(
      [breakfast({ plan: 10, from: '2026-11-02', to: '2026-11-08' }), { ...lunchMonday, id: 6, plan: 11, from: '2026-11-09' }],
      [{ mealId: 6, date: '2026-11-16', level: 'partial' }],
      TODAY,
      [{ id: 10, order: 0, from: '2026-11-02', to: '2026-11-08' }, { id: 11, order: 1, from: '2026-11-09' }],
    );
    const at = (from: string) => d.trend.buckets.findIndex((b) => b.from === from);
    const values = (key: string) => d.trend.series.find((s) => s.key === key)!.values;
    // Week of Nov 2: breakfast in the plan, nothing logged → 0 %; lunch not in that week's plan → no value.
    expect(values('1')[at('2026-11-02')]).toBe(0);
    expect(values('2')[at('2026-11-02')]).toBeNull();
    expect(d.trend.average[at('2026-11-02')]).toBe(0);
    // Week of Nov 9: lunch planned, not logged → 0 %; breakfast no longer planned → no value.
    expect(values('2')[at('2026-11-09')]).toBe(0);
    expect(values('1')[at('2026-11-09')]).toBeNull();
    // Week of Nov 16: partially done → 50 %.
    expect(values('2')[at('2026-11-16')]).toBe(50);
    expect(d.trend.average[at('2026-11-16')]).toBe(50);
  });

  it('reports today on its own', () => {
    const d = nutritionComplianceDashboard([breakfast(), lunchMonday], [{ mealId: 1, date: TODAY, level: 'partial' }], TODAY);
    expect(d.day).toEqual({ completed: 0.5, total: 1, percent: 50 });
  });
});
