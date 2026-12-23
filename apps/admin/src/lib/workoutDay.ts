/**
 * #4719 — the day of a workout in the Admin's three editors (Base and gym Training Plan
 * Templates, Assigned Training Plans): a weekday, All Days or a numbered day. One `<select>`
 * offers the three, so each option's value says its kind (`w0` = Monday, `n1` = Day 1, '' =
 * All Days) and a weekday can never be read as a numbered day.
 */
export interface WorkoutDay { scheduled_weekday: number | null; numbered_day?: number | null }

export const WEEKDAY_VALUES = [0, 1, 2, 3, 4, 5, 6] as const;
export const NUMBERED_DAY_VALUES = [1, 2, 3, 4, 5, 6, 7] as const;

export function workoutDayValue(day: WorkoutDay): string {
  if (day.numbered_day != null) return `n${day.numbered_day}`;
  return day.scheduled_weekday != null ? `w${day.scheduled_weekday}` : '';
}

/** What the API is sent: always both fields, so choosing one kind clears the other. */
export function workoutDayBody(value: string): { scheduled_weekday: number | null; numbered_day: number | null } {
  const n = value === '' ? null : Number(value.slice(1));
  return {
    scheduled_weekday: value.startsWith('w') ? n : null,
    numbered_day: value.startsWith('n') ? n : null,
  };
}

type Translate = (key: string, values?: Record<string, string | number>) => string;

export function workoutDayLabel(t: Translate, day: WorkoutDay): string {
  if (day.numbered_day != null) return t('workouts.numbered_day', { day: day.numbered_day });
  return day.scheduled_weekday != null ? t(`workouts.weekday_${day.scheduled_weekday}`) : t('training_plan_templates.tree_no_weekday');
}

/** Every option of the selector, in order: All Days, Monday … Sunday, Day 1 … Day 7. */
export function workoutDayOptions(t: Translate): { value: string; label: string }[] {
  const days: WorkoutDay[] = [
    { scheduled_weekday: null },
    ...WEEKDAY_VALUES.map((d) => ({ scheduled_weekday: d })),
    ...NUMBERED_DAY_VALUES.map((d) => ({ scheduled_weekday: null, numbered_day: d })),
  ];
  return days.map((d) => ({ value: workoutDayValue(d), label: workoutDayLabel(t, d) }));
}
