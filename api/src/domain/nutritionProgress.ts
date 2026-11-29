// #1580 — what "done" means for My Nutrition and how its progress is counted.
// Pure: no DB, no HTTP. Dates are `YYYY-MM-DD` in the gym's time zone (#1246);
// weekday is the nutrition plan's own numbering — 0=Monday … 6=Sunday, NOT the
// training/calendar 0=Sunday base (migration 105, member-nutrition-plans.ts) —
// and 7 means "every day". A scheduled meal instance is (meal id, date); it is eligible for
// completion when its date is today or earlier. Windows follow My Training's
// (#1524): a rolling 7 days ending on the selected date, never past today, and
// a period with nothing eligible reads 0 %. The month is the selected date's
// calendar month (#3331), never past today.
import { DateTime } from 'luxon';
import { calendarMonthRange, ROLLING_WEEK_DAYS } from './workoutProgress';

// #3401: the calendar-month rule lives beside My Training's, which shares it.
export { calendarMonthRange };


export const ALL_DAYS_WEEKDAY = 7;

/** Inclusive effective range of the assignment a meal or requirement belongs to (#1957); null = unbounded. */
export interface DateWindow { from?: string | null; to?: string | null }
export interface PlanMeal extends DateWindow { id: number; weekday: number; plan?: number }
/** An assignment in force; on a date with several, only the newest (`order` highest) is the one My Nutrition shows (#2338). */
export interface PlanWindow extends DateWindow { id: number; order: number }
/** #3489: `level` absent reads `done` (every completion written before Partially Done existed). */
export interface MealCompletion { mealId: number; date: string; level?: RequirementLevel }
export interface ProgressCounts { completed: number; total: number; percent: number }
export type NutritionDayStatus = 'completed' | 'partial' | 'pending' | 'scheduled' | 'rest';
export type RequirementKind = 'goal' | 'restriction';
export type RequirementLevel = 'partial' | 'done';
/** The plan's goals and dietary restrictions; both apply on every day (applies_all_days). */
export interface PlanRequirements {
  goalIds: number[]; restrictionIds: number[];
  /** Effective range per `goal|id` / `restriction|id` (#1957); absent = every date. */
  windows?: Record<string, DateWindow>;
  /** Assignments in force, and which one each `goal|id` / `restriction|id` belongs to (#2338). Absent = no narrowing. */
  plans?: PlanWindow[]; planOf?: Record<string, number>;
}
export interface RequirementCompletion { kind: RequirementKind; itemId: number; date: string; level: RequirementLevel }

// #1603 — the daily score is weighted: restrictions 30 %, goals 30 %, meals 40 %.
// A category that does not apply that day drops out and the rest are re-based,
// so a day with only goals is scored on goals alone.
export const WEIGHT_RESTRICTIONS = 30;
export const WEIGHT_GOALS = 30;
export const WEIGHT_MEALS = 40;
/** A restriction or (since #3489) a meal marked "partially done" earns half of its share. */
export const PARTIAL_CREDIT = 0.5;
export interface NutritionProgress {
  day: ProgressCounts; week: ProgressCounts; month: ProgressCounts;
  week_days: { date: string; status: NutritionDayStatus; score: number | null }[];
}

function counts(completed: number, total: number): ProgressCounts {
  return { completed, total, percent: total === 0 ? 0 : Math.round((completed / total) * 100) };
}

/** 0=Monday … 6=Sunday, the nutrition plan day numbering. */
export function weekdayOf(date: string): number {
  return DateTime.fromISO(date, { zone: 'UTC' }).weekday - 1;
}

/** Both bounds inclusive, as `planEffectiveOnSql()`. */
export function inWindow(w: DateWindow | undefined, date: string): boolean {
  return !w || ((!w.from || w.from <= date) && (!w.to || w.to >= date));
}

/** A meal is scheduled on a date when its assignment covers it and its day is that weekday or "all days". */
export function isMealScheduledOn(meal: PlanMeal, date: string): boolean {
  return inWindow(meal, date) && (meal.weekday === ALL_DAYS_WEEKDAY || meal.weekday === weekdayOf(date));
}

/** Only today and the past can be marked done. */
export function canCompleteOn(date: string, today: string): boolean {
  return date <= today;
}

/** The seven dates of the Monday-first week containing `date`. */
export function mondayWeek(date: string): string[] {
  const d = DateTime.fromISO(date, { zone: 'UTC' });
  const start = d.minus({ days: d.weekday - 1 });
  return Array.from({ length: 7 }, (_, i) => start.plus({ days: i }).toISODate() as string);
}

/**
 * #2338: the page shows one plan per date (the newest in force), so only that plan counts.
 * Exported for #3574's staff dashboard, which must count exactly what My Nutrition counts.
 */
export function planWinsOn(plans: PlanWindow[] | undefined, plan: number | undefined, date: string): boolean {
  if (!plans || plan === undefined) return true;
  let win: PlanWindow | undefined;
  for (const p of plans) if (inWindow(p, date) && (!win || p.order > win.order)) win = p;
  return !win || win.id === plan;
}

/** #3489: a meal's credit on a date — 1 Fully Done, PARTIAL_CREDIT Partially Done, 0 otherwise. */
export function mealCreditReader(completions: MealCompletion[]): (m: PlanMeal, date: string) => number {
  const mealLevel = new Map<string, RequirementLevel>();
  for (const c of completions) mealLevel.set(`${c.mealId}|${String(c.date).slice(0, 10)}`, c.level ?? 'done');
  return (m, date) => {
    const level = mealLevel.get(`${m.id}|${date}`);
    return level === 'done' ? 1 : level === 'partial' ? PARTIAL_CREDIT : 0;
  };
}

export function nutritionProgress(
  meals: PlanMeal[],
  completions: MealCompletion[],
  today: string,
  selected: string = today,
  requirements: PlanRequirements = { goalIds: [], restrictionIds: [] },
  requirementLogs: RequirementCompletion[] = [],
): NutritionProgress {
  const planWins = (plan: number | undefined, date: string): boolean => planWinsOn(requirements.plans, plan, date);
  const mealCredit = mealCreditReader(completions);
  const range = (from: string, to: string): ProgressCounts => {
    let c = 0, t = 0;
    for (let d = DateTime.fromISO(from, { zone: 'UTC' }); (d.toISODate() as string) <= to; d = d.plus({ days: 1 })) {
      const date = d.toISODate() as string;
      for (const m of meals) {
        if (!isMealScheduledOn(m, date) || !planWins(m.plan, date)) continue;
        t++;
        c += mealCredit(m, date);
      }
    }
    return counts(c, t);
  };
  const sel = DateTime.fromISO(selected, { zone: 'UTC' });
  const end = selected > today ? today : selected;
  const reqLevel = new Map(requirementLogs.map((l) => [`${l.kind}|${l.itemId}|${String(l.date).slice(0, 10)}`, l.level]));
  /** Weighted 0..100 score of a date, or null when nothing at all applies to it. */
  const dayScore = (date: string): number | null => {
    const scheduled = meals.filter((m) => isMealScheduledOn(m, date) && planWins(m.plan, date));
    let earned = 0, possible = 0;
    if (scheduled.length > 0) {
      possible += WEIGHT_MEALS;
      earned += WEIGHT_MEALS * (scheduled.reduce((sum, m) => sum + mealCredit(m, date), 0) / scheduled.length);
    }
    const goalIds = requirements.goalIds.filter((id) => inWindow(requirements.windows?.[`goal|${id}`], date) && planWins(requirements.planOf?.[`goal|${id}`], date));
    const restrictionIds = requirements.restrictionIds.filter((id) => inWindow(requirements.windows?.[`restriction|${id}`], date) && planWins(requirements.planOf?.[`restriction|${id}`], date));
    if (goalIds.length > 0) {
      possible += WEIGHT_GOALS;
      const done = goalIds.filter((id) => reqLevel.get(`goal|${id}|${date}`) === 'done').length;
      earned += WEIGHT_GOALS * (done / goalIds.length);
    }
    if (restrictionIds.length > 0) {
      possible += WEIGHT_RESTRICTIONS;
      const credit = restrictionIds.reduce((sum, id) => {
        const level = reqLevel.get(`restriction|${id}|${date}`);
        return sum + (level === 'done' ? 1 : level === 'partial' ? PARTIAL_CREDIT : 0);
      }, 0);
      earned += WEIGHT_RESTRICTIONS * (credit / restrictionIds.length);
    }
    return possible === 0 ? null : Math.round((earned / possible) * 100);
  };
  // Grey only when nothing applies. A closed day (before today) is judged by its
  // score — red up to 50 %, half-and-half above it, green at 100 %; today stays
  // open (red until complete) and a later day is "scheduled".
  const dayStatus = (date: string): NutritionDayStatus => {
    const score = dayScore(date);
    if (score === null) return 'rest';
    if (score === 100) return 'completed';
    if (date > today) return 'scheduled';
    if (date === today) return 'pending';
    return score > 50 ? 'partial' : 'pending';
  };
  return {
    day: selected > today ? counts(0, 0) : { ...range(selected, selected), percent: dayScore(selected) ?? 0 },
    week: range(sel.minus({ days: ROLLING_WEEK_DAYS - 1 }).toISODate() as string, end),
    month: range(...calendarMonthRange(selected, today)),
    week_days: mondayWeek(selected).map((date) => ({ date, status: dayStatus(date), score: date > today ? null : dayScore(date) })),
  };
}
