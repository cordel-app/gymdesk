/**
 * #4719 — the day a workout of a Training Plan is on, at the three levels (Base template,
 * gym template, Assigned Training Plan). Three kinds, told apart by the column that holds
 * them, never by a value:
 *
 *  - a weekday: `scheduled_weekday` 0=Monday … 6=Sunday (#4662);
 *  - a numbered day: `numbered_day` 1 … 7, *Day 1* … *Day 7*, on no date of its own;
 *  - All Days: both NULL (#1709).
 *
 * A request that names either field sets the whole day, so moving a workout from a weekday
 * to a numbered day (or back) needs only the new value. The CHECKs of migration 592 say the same.
 */
export const NUMBERED_DAYS = [1, 2, 3, 4, 5, 6, 7] as const;

export interface WorkoutDay { scheduled_weekday: number | null; numbered_day: number | null }
export type WorkoutDayInput =
  | { kind: 'absent' }
  | { kind: 'error'; error: string }
  | ({ kind: 'value' } & WorkoutDay);

const blank = (v: unknown) => v === undefined || v === null || v === '';

export function parseWorkoutDayInput(body: Record<string, unknown> | null | undefined): WorkoutDayInput {
  const b = body ?? {};
  if (!('scheduled_weekday' in b) && !('numbered_day' in b)) return { kind: 'absent' };
  const weekday = blank(b.scheduled_weekday) ? null : Number(b.scheduled_weekday);
  if (weekday !== null && (!Number.isInteger(weekday) || weekday < 0 || weekday > 6)) {
    return { kind: 'error', error: 'scheduled_weekday must be between 0 (Monday) and 6 (Sunday)' };
  }
  const numbered = blank(b.numbered_day) ? null : Number(b.numbered_day);
  if (numbered !== null && (!Number.isInteger(numbered) || numbered < 1 || numbered > 7)) {
    return { kind: 'error', error: 'numbered_day must be between 1 and 7' };
  }
  if (weekday !== null && numbered !== null) {
    return { kind: 'error', error: 'a workout is on a scheduled_weekday or on a numbered_day, not both' };
  }
  return { kind: 'value', scheduled_weekday: weekday, numbered_day: numbered };
}

/** The day to store for a new workout, or for a template link whose `PUT` states its day whole: absent is All Days. */
export function workoutDayOrAllDays(input: Exclude<WorkoutDayInput, { kind: 'error' }>): WorkoutDay {
  return input.kind === 'value'
    ? { scheduled_weekday: input.scheduled_weekday, numbered_day: input.numbered_day }
    : { scheduled_weekday: null, numbered_day: null };
}
