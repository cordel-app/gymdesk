// #4719 — the numbered workouts (Day 1 … Day 7) of My Training. Pure: no React, no `t()`,
// no network. Every decision (what is done, what is missing, whether a choice can still
// change) is the API's (`GET /me/training-progress` → `numbered`); this only joins it to
// the plans the page already holds.

export interface NumberedOption { workout_id: number; numbered_day: number; percent: number; done: boolean }
export interface NumberedPlan {
  training_plan_id: number;
  selected_workout_id: number | null;
  /** Progress is recorded on the selected workout that day, so the day keeps it. */
  locked: boolean;
  options: NumberedOption[];
}
export interface NumberedSelection { training_plan_id: number; workout_id: number; date: string }
export interface NumberedMissing { training_plan_id: number; workout_id: number; numbered_day: number }
export interface NumberedWeek {
  week_start: string;
  week_end: string;
  plans: NumberedPlan[];
  /** The selection of every day of the week. */
  selections: NumberedSelection[];
  missing: NumberedMissing[];
}

export const EMPTY_NUMBERED: NumberedWeek = { week_start: '', week_end: '', plans: [], selections: [], missing: [] };

/** The workouts a date lists: a numbered one only where it is selected, any other untouched. */
export function withoutUnselected<W extends { id: number; numbered_day?: number | null }>(
  workouts: W[], date: string, selections: NumberedSelection[],
): W[] {
  return workouts.filter((w) => w.numbered_day == null
    || selections.some((s) => s.workout_id === w.id && s.date === date));
}

/**
 * #4744: the other dates of the week a plan's workout is saved for, in order. `date`'s own
 * choice is the selector's value, so it is not one of them.
 */
export function otherAssignedDates(selections: NumberedSelection[], planId: number, workoutId: number, date: string): string[] {
  return selections
    .filter((s) => s.training_plan_id === planId && s.workout_id === workoutId && s.date !== date)
    .map((s) => s.date).sort();
}

/** Names as the language lists them: "Monday", "Monday and Wednesday". */
export function joinedList(names: string[], locale: string): string {
  return new Intl.ListFormat(locale, { type: 'conjunction' }).format(names);
}

/** A workout's name, from the plans the page loaded; `null` when it is not among them. */
export function workoutNameById(
  plans: { workouts: { id: number; name: string }[] | null }[], workoutId: number,
): string | null {
  for (const p of plans) {
    const w = (p.workouts ?? []).find((x) => x.id === workoutId);
    if (w) return w.name;
  }
  return null;
}
