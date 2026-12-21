// #4661 — Nutrition's own weekday numbering, Monday-first: 0=Monday … 6=Sunday,
// and 7 = "All Days". It is what the API stores (migrations 071 and 105, the
// day routers' `0–6 (Mon–Sun) or 7` validation), what `domain/nutritionProgress`
// counts and what the Members App filters with (`mondayIndex`). Workouts keep
// their own Sunday-first `scheduled_weekday` and `workouts.weekday_N` labels:
// never reuse those here, or a day stored as Monday reads "Sunday" in the Admin.

export const ALL_DAYS_WEEKDAY = 7;

/** Every value a Nutrition day can hold, in display order: Monday … Sunday, then All Days. */
export const NUTRITION_WEEKDAYS = [0, 1, 2, 3, 4, 5, 6, ALL_DAYS_WEEKDAY] as const;

/** The root-namespace translation key of a Nutrition day's label. */
export function nutritionWeekdayLabelKey(weekday: number): string {
  return `nutrition_plan_templates.weekday_${weekday}`;
}
