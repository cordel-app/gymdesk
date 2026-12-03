// #3574 — the staff **Progress** dashboard of a Member's Nutrition Plan.
//
// Pure: no DB, no HTTP. It counts exactly what My Nutrition counts (#1580):
// a scheduled meal instance is (meal, date) of the assignment in force on that
// date (`isMealScheduledOn()` + `planWinsOn()`, #1957/#2338), it earns
// `mealCreditReader()`'s credit (1 Fully Done, ½ Partially Done, #3489), and a
// date after the gym's today is never in a denominator. The dashboard is about
// **meal compliance** throughout — every figure on it is meal credit over
// scheduled meals — so its daily values, its two KPIs and its two charts are
// one measure read over different windows and cannot disagree.
//
// Meals are grouped by the **Base Meal** a plan meal references (#3328 stage 2):
// "Breakfast" on Monday and on Tuesday, or in two successive assignments, is
// one series. Dates are `YYYY-MM-DD` in the gym's time zone (#1246).
import { DateTime } from 'luxon';
import {
  calendarMonthRange, isMealScheduledOn, mealCreditReader, mondayWeek, planWinsOn,
  type MealCompletion, type PlanMeal, type PlanWindow,
} from './nutritionProgress';

/** A plan meal with the Base Meal it is grouped under. */
export interface ComplianceMeal extends PlanMeal {
  /** The grouping key: the Base Meal's id (#3841: every meal references one). */
  key: string;
  name: string;
  /** Cordel's order of the Base Meal, so the series read Breakfast → Dinner. */
  position: number;
}

export interface ComplianceValue {
  /** Credit earned (a partial meal is ½). */
  completed: number;
  /** Scheduled meal instances up to today. */
  total: number;
  /** 0..100, or `null` when nothing was scheduled — never a 0 % that nothing earned. */
  percent: number | null;
}

export interface ComplianceDay { date: string; percent: number | null; future: boolean }

export interface ComplianceBucket {
  /** `YYYY-MM` — the month of the week's Monday, which is the month the point is grouped under. */
  month: string;
  /** 1..5 — the week's position among the Mondays of that month (#3600). */
  week: number;
  /** The Monday. */
  from: string;
  /** The Sunday. */
  to: string;
}

export interface NutritionComplianceDashboard {
  today: string;
  /** The Monday-first week containing today, and the one before it. */
  current_week_days: ComplianceDay[];
  previous_week_days: ComplianceDay[];
  /** Today alone (#3600). */
  day: ComplianceValue;
  /** Monday of the current week → today. */
  week: ComplianceValue;
  /** First of the current calendar month → today. */
  month: ComplianceValue;
  /** Each meal over the last 30 days (today included), in Base Meal order. */
  meals: { key: string; name: string; value: ComplianceValue }[];
  meals_from: string;
  /** The weekly trend: one point per Monday-first week over the last `TREND_MONTHS` months. */
  trend: {
    buckets: ComplianceBucket[];
    series: { key: string; name: string; values: (number | null)[] }[];
    /** Mean of the meals' values at each point (those with a value), or `null` when none has one. */
    average: (number | null)[];
  };
}

export const MEAL_WINDOW_DAYS = 30;
export const TREND_MONTHS = 3;

export function percentOf(completed: number, total: number): number | null {
  return total === 0 ? null : Math.round((completed / total) * 100);
}

export function datesBetween(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = DateTime.fromISO(from, { zone: 'UTC' }); (d.toISODate() as string) <= to; d = d.plus({ days: 1 })) {
    out.push(d.toISODate() as string);
  }
  return out;
}

/**
 * #3600 — the trend's points: every Monday-first week (Monday → Sunday) whose Monday
 * falls in one of the last `months` calendar months ending with today's, up to the
 * week containing today. A week belongs to its Monday's month, so a month has four or
 * five points. A week's days after today are never counted (`value()` stops at today).
 */
export function trendBuckets(today: string, months = TREND_MONTHS): ComplianceBucket[] {
  const firstMonth = DateTime.fromISO(today, { zone: 'UTC' }).startOf('month').minus({ months: months - 1 });
  // The first Monday on or after the first day of the window.
  let monday = firstMonth.plus({ days: (8 - firstMonth.weekday) % 7 });
  const buckets: ComplianceBucket[] = [];
  let month = '';
  let week = 0;
  while ((monday.toISODate() as string) <= today) {
    const m = monday.toFormat('yyyy-MM');
    week = m === month ? week + 1 : 1;
    month = m;
    buckets.push({ month, week, from: monday.toISODate() as string, to: monday.plus({ days: 6 }).toISODate() as string });
    monday = monday.plus({ weeks: 1 });
  }
  return buckets;
}

export function nutritionComplianceDashboard(
  meals: ComplianceMeal[],
  completions: MealCompletion[],
  today: string,
  plans?: PlanWindow[],
): NutritionComplianceDashboard {
  const credit = mealCreditReader(completions);
  const scheduled = (date: string, only?: string): ComplianceMeal[] =>
    meals.filter((m) => (only === undefined || m.key === only) && isMealScheduledOn(m, date) && planWinsOn(plans, m.plan, date));
  /** Credit over a window, its future days left out; `only` narrows it to one Base Meal. */
  const value = (from: string, to: string, only?: string): ComplianceValue => {
    let completed = 0, total = 0;
    const end = to > today ? today : to;
    if (from <= end) {
      for (const date of datesBetween(from, end)) {
        for (const m of scheduled(date, only)) { total++; completed += credit(m, date); }
      }
    }
    return { completed, total, percent: percentOf(completed, total) };
  };
  const day = (date: string): ComplianceDay =>
    ({ date, future: date > today, percent: date > today ? null : value(date, date).percent });

  const week = mondayWeek(today);
  const previous = mondayWeek(DateTime.fromISO(week[0], { zone: 'UTC' }).minus({ days: 7 }).toISODate() as string);
  const groups = new Map<string, { key: string; name: string; position: number }>();
  for (const m of meals) if (!groups.has(m.key)) groups.set(m.key, { key: m.key, name: m.name, position: m.position });
  const ordered = [...groups.values()].sort((a, b) => a.position - b.position || a.name.localeCompare(b.name));
  const mealsFrom = DateTime.fromISO(today, { zone: 'UTC' }).minus({ days: MEAL_WINDOW_DAYS - 1 }).toISODate() as string;
  const buckets = trendBuckets(today);
  const series = ordered.map((g) => ({ key: g.key, name: g.name, values: buckets.map((b) => value(b.from, b.to, g.key).percent) }));
  const average = buckets.map((_, i) => {
    const present = series.map((s) => s.values[i]).filter((v): v is number => v !== null);
    return present.length === 0 ? null : Math.round(present.reduce((a, b) => a + b, 0) / present.length);
  });

  return {
    today,
    current_week_days: week.map(day),
    previous_week_days: previous.map(day),
    day: value(today, today),
    week: value(week[0], today),
    month: value(...calendarMonthRange(today, today)),
    meals: ordered
      .map((g) => ({ key: g.key, name: g.name, value: value(mealsFrom, today, g.key) }))
      .filter((m) => m.value.total > 0),
    meals_from: mealsFrom,
    trend: { buckets, series: series.filter((s) => s.values.some((v) => v !== null)), average },
  };
}
