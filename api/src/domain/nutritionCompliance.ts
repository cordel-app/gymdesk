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
  /** The grouping key: the Base Meal's id, else the legacy `meal_type` slug. */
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
  /** `YYYY-MM`. */
  month: string;
  /** 1..4 — the four weekly points of a month (days 1–7, 8–14, 15–21, 22–end). */
  week: number;
  from: string;
  to: string;
}

export interface NutritionComplianceDashboard {
  today: string;
  /** The Monday-first week containing today, and the one before it. */
  current_week_days: ComplianceDay[];
  previous_week_days: ComplianceDay[];
  /** Monday of the current week → today. */
  week: ComplianceValue;
  /** First of the current calendar month → today. */
  month: ComplianceValue;
  /** Each meal over the last 30 days (today included), in Base Meal order. */
  meals: { key: string; name: string; value: ComplianceValue }[];
  meals_from: string;
  /** The weekly trend: four points per month over the last `TREND_MONTHS` months. */
  trend: {
    buckets: ComplianceBucket[];
    series: { key: string; name: string; values: (number | null)[] }[];
    /** Mean of the meals' values at each point (those with a value), or `null` when none has one. */
    average: (number | null)[];
  };
}

export const MEAL_WINDOW_DAYS = 30;
export const TREND_MONTHS = 3;
/** The first day of each of the four weekly points of a month; the fourth runs to the month's end. */
const WEEK_STARTS = [1, 8, 15, 22];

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

/** The four weekly points of each of the last `months` calendar months ending with today's. */
export function trendBuckets(today: string, months = TREND_MONTHS): ComplianceBucket[] {
  const first = DateTime.fromISO(today, { zone: 'UTC' }).startOf('month');
  const buckets: ComplianceBucket[] = [];
  for (let i = months - 1; i >= 0; i--) {
    const m = first.minus({ months: i });
    const end = m.endOf('month').toISODate() as string;
    WEEK_STARTS.forEach((day, index) => {
      const from = m.set({ day }).toISODate() as string;
      const to = index === WEEK_STARTS.length - 1 ? end : (m.set({ day: WEEK_STARTS[index + 1] - 1 }).toISODate() as string);
      buckets.push({ month: m.toFormat('yyyy-MM'), week: index + 1, from, to });
    });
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
    week: value(week[0], today),
    month: value(...calendarMonthRange(today, today)),
    meals: ordered
      .map((g) => ({ key: g.key, name: g.name, value: value(mealsFrom, today, g.key) }))
      .filter((m) => m.value.total > 0),
    meals_from: mealsFrom,
    trend: { buckets, series: series.filter((s) => s.values.some((v) => v !== null)), average },
  };
}
