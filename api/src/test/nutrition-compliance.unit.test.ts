// #3574: the staff Nutrition Progress dashboard's figures (pure).
import { describe, expect, it } from 'vitest';
import { nutritionComplianceDashboard, trendBuckets, type ComplianceMeal } from '../domain/nutritionCompliance';

// 2026-11-18 is a Wednesday.
const TODAY = '2026-11-18';
const breakfast = (over: Partial<ComplianceMeal> = {}): ComplianceMeal =>
  ({ id: 1, weekday: 7, key: '1', name: 'Breakfast', position: 1, ...over });
const lunchMonday: ComplianceMeal = { id: 2, weekday: 0, key: '2', name: 'Lunch', position: 2 };

describe('trendBuckets', () => {
  it('gives four weekly points per month over three months, the fourth running to the month end', () => {
    const b = trendBuckets(TODAY);
    expect(b).toHaveLength(12);
    expect(b.map((x) => x.month)).toEqual(['2026-09', '2026-09', '2026-09', '2026-09', '2026-10', '2026-10', '2026-10', '2026-10', '2026-11', '2026-11', '2026-11', '2026-11']);
    expect(b[0]).toEqual({ month: '2026-09', week: 1, from: '2026-09-01', to: '2026-09-07' });
    expect(b[3]).toEqual({ month: '2026-09', week: 4, from: '2026-09-22', to: '2026-09-30' });
    expect(b[7].to).toBe('2026-10-31');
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
      [breakfast({ from: '2026-11-01' }), { ...lunchMonday, from: '2026-11-01' }],
      [{ mealId: 2, date: '2026-11-02' }],
      TODAY,
    );
    const nov1 = d.trend.buckets.findIndex((b) => b.from === '2026-11-01');
    const series = Object.fromEntries(d.trend.series.map((s) => [s.name, s.values[nov1]]));
    expect(series).toEqual({ Breakfast: 0, Lunch: 100 });
    expect(d.trend.average[nov1]).toBe(50);
    expect(d.trend.average[0]).toBeNull();
    // The last bucket of the month has not started yet.
    expect(d.trend.average[d.trend.buckets.length - 1]).toBeNull();
  });
});
