// #3575 — the staff **Progress** dashboard of a Member's Training Plan, the
// workout twin of #3574's Nutrition one.
//
// Pure: no DB, no HTTP. It counts exactly what My Training counts (#1370,
// #3494): a scheduled workout instance is (workout, date) where
// `workoutListedOn()` lists it (its weekday, or every day for a workout with
// none, inside its plan's dates), it counts 1 in the denominator, and it earns
// the mean of its blocks' credit that date (`blockCredit()`: Fully Done 1,
// Partially Done ½, no log 0; several logs of one block on one date count once,
// at the highest level). A date after the gym's today is never in a
// denominator. Every figure is that one measure read over a different window,
// so the daily values, the two KPIs and the two charts cannot disagree.
//
// #4719: a numbered workout (Day 1 … Day 7) is one slot of its week, worth its best session
// (`numberedSlots()`), in every window longer than a day; a day counts the one selected for it.
//
// Workouts are grouped by **name** (trimmed, case-folded): a plan superseded by
// a new version, or edited as a Draft copy (#1969/#3547), gets new workout ids
// with the same names, and "Leg Day" across them is one series. Dates are
// `YYYY-MM-DD` in the gym's time zone (#1246).
import { DateTime } from 'luxon';
import { mondayWeek } from './nutritionProgress';
import {
  calendarMonthRange, isNumbered, numberedSlots, workoutCreditFrom, workoutListedOn, type Completed, type WorkoutDef,
} from './workoutProgress';
import {
  MEAL_WINDOW_DAYS, datesBetween, percentOf, trendBuckets,
  type ComplianceBucket, type ComplianceDay, type ComplianceValue,
} from './nutritionCompliance';

/** The bar chart's window: the same 30 days (today included) the Nutrition dashboard uses. */
export const WORKOUT_WINDOW_DAYS = MEAL_WINDOW_DAYS;

/** A scheduled workout with the name it is grouped under. */
export interface ComplianceWorkout extends WorkoutDef {
  name: string;
  /** The workout's position within its plan, so the series read in the plan's order. */
  position: number;
}

export interface TrainingComplianceDashboard {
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
  /** Each workout over the last 30 days (today included), in plan order. */
  workouts: { key: string; name: string; value: ComplianceValue }[];
  workouts_from: string;
  /** The weekly trend: one point per Monday-first week over the last three months (#3600's buckets). */
  trend: {
    buckets: ComplianceBucket[];
    series: { key: string; name: string; values: (number | null)[] }[];
    /** Mean of the workouts' values at each point (those with a value), or `null` when none has one. */
    average: (number | null)[];
  };
}

/** The grouping key of a workout: its name, trimmed and case-folded. */
export function workoutGroupKey(name: string): string {
  return name.trim().toLocaleLowerCase();
}

/** Rank of a workout's day: Monday-first weekdays (0 … 6, #4662), every day (7), then Day 1 … Day 7 (#4719). */
function dayRank(w: WorkoutDef): number {
  if (isNumbered(w)) return 7 + Number(w.numberedDay);
  return w.weekday === null ? 7 : w.weekday;
}

export function trainingComplianceDashboard(
  workouts: ComplianceWorkout[],
  logs: Completed[],
  today: string,
): TrainingComplianceDashboard {
  const credit = workoutCreditFrom(logs);

  /** Credit over a window, its future days left out; `only` narrows it to one workout group. */
  const value = (from: string, to: string, only?: string): ComplianceValue => {
    const end = to > today ? today : to;
    const group = only === undefined ? workouts : workouts.filter((w) => workoutGroupKey(w.name) === only);
    let { completed, total } = numberedSlots(group, from, end, today, credit);
    if (from <= end) {
      for (const date of datesBetween(from, end)) {
        for (const w of group) {
          if (isNumbered(w) || !workoutListedOn(w, date)) continue;
          total++;
          completed += credit(w, date);
        }
      }
    }
    return { completed: Math.round(completed * 100) / 100, total, percent: percentOf(completed, total) };
  };
  const dayValue = (date: string): ComplianceValue => {
    const listed = workouts.filter((w) => workoutListedOn(w, date));
    const completed = listed.reduce((s, w) => s + credit(w, date), 0);
    return { completed: Math.round(completed * 100) / 100, total: listed.length, percent: percentOf(completed, listed.length) };
  };
  const day = (date: string): ComplianceDay =>
    ({ date, future: date > today, percent: date > today ? null : dayValue(date).percent });

  const week = mondayWeek(today);
  const previous = mondayWeek(DateTime.fromISO(week[0], { zone: 'UTC' }).minus({ days: 7 }).toISODate() as string);

  // One group per name; its display name and order are those of the newest plan carrying it.
  const groups = new Map<string, { key: string; name: string; rank: number; position: number; start: string }>();
  for (const w of workouts) {
    const key = workoutGroupKey(w.name);
    const start = w.startDate ? String(w.startDate).slice(0, 10) : '';
    const current = groups.get(key);
    if (!current || start > current.start) {
      groups.set(key, { key, name: w.name.trim(), rank: dayRank(w), position: w.position, start });
    }
  }
  const ordered = [...groups.values()]
    .sort((a, b) => a.rank - b.rank || a.position - b.position || a.name.localeCompare(b.name));
  const workoutsFrom = DateTime.fromISO(today, { zone: 'UTC' }).minus({ days: WORKOUT_WINDOW_DAYS - 1 }).toISODate() as string;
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
    day: dayValue(today),
    week: value(week[0], today),
    month: value(...calendarMonthRange(today, today)),
    workouts: ordered
      .map((g) => ({ key: g.key, name: g.name, value: value(workoutsFrom, today, g.key) }))
      .filter((w) => w.value.total > 0),
    workouts_from: workoutsFrom,
    trend: { buckets, series: series.filter((s) => s.values.some((v) => v !== null)), average },
  };
}
