// #1370 stage 1 — what "done" may be claimed for, and how My Training counts
// progress. Pure: no DB, no HTTP. Dates are `YYYY-MM-DD` strings in the gym's
// time zone (#1246); weekday is 0=Monday … 6=Sunday (#4662).
import { DateTime } from 'luxon';

export const ROLLING_WEEK_DAYS = 7;

/**
 * #3331 / #3401 — the month the third summary card of My Nutrition and My
 * Training reports: the calendar month of the selected date, from its 1st to
 * its last day, never past today. A month that has not started yet is an empty
 * range (from > to), which reads 0 %.
 */
export function calendarMonthRange(selected: string, today: string): [string, string] {
  const sel = DateTime.fromISO(selected, { zone: 'UTC' });
  const from = sel.startOf('month').toISODate() as string;
  const last = sel.endOf('month').toISODate() as string;
  return [from, last > today ? today : last];
}

export function gymToday(now: Date, timeZone: string): string {
  const d = DateTime.fromJSDate(now, { zone: timeZone });
  return (d.isValid ? d : DateTime.fromJSDate(now, { zone: 'UTC' })).toISODate() as string;
}

/**
 * #3494 — how much of a block a log claims. `done` (Fully Done) is the whole
 * contribution the old Mark done recorded, `partial` (Partially Done) exactly
 * half of it. Mirrored by `chk_workout_block_logs_level` (migration 496) and,
 * for the Members App, by `apps/member/src/lib/trainingDayStatus.ts`.
 */
export const BLOCK_COMPLETION_LEVELS = ['partial', 'done'] as const;
export type BlockCompletionLevel = (typeof BLOCK_COMPLETION_LEVELS)[number];
export const BLOCK_LEVEL_CREDIT: Record<BlockCompletionLevel, number> = { partial: 0.5, done: 1 };

/** Absent → `done` (what every pre-#3494 client means); anything but the two levels is an error string. */
export function parseBlockLevelInput(raw: unknown): BlockCompletionLevel | string {
  if (raw === undefined || raw === null) return 'done';
  return (BLOCK_COMPLETION_LEVELS as readonly unknown[]).includes(raw)
    ? (raw as BlockCompletionLevel)
    : `level must be one of: ${BLOCK_COMPLETION_LEVELS.join(', ')}`;
}

/** A log's credit; an unknown or missing level reads as a full completion (the column's default). */
export function blockCredit(level: unknown): number {
  return level === 'partial' ? BLOCK_LEVEL_CREDIT.partial : BLOCK_LEVEL_CREDIT.done;
}

export interface WorkoutDef {
  id: number;
  /** 0=Monday … 6=Sunday (#4662); `null` = listed on every day (#1709), unless `numberedDay` is set. */
  weekday: number | null;
  /** 1 … 7 (#4719): on no date of its own, listed only on the dates the member selected it for. */
  numberedDay?: number | null;
  selectedDates?: string[];
  blockIds: number[];
  /** The plan's own dates (`YYYY-MM-DD`); a day outside them lists no workout of it. */
  startDate?: string | null;
  endDate?: string | null;
}
export interface Completed { blockId: number; date: string; level?: string | null }
export interface ProgressCounts { completed: number; total: number; percent: number }
export interface TrainingProgress {
  /** The gym's today, so a client never derives it from the device clock. */
  today?: string; day: ProgressCounts; week: ProgressCounts; month: ProgressCounts }

function counts(completed: number, total: number): ProgressCounts {
  const c = Math.round(completed * 100) / 100;
  return { completed: c, total, percent: total === 0 ? 0 : Math.round((completed / total) * 100) };
}

/** 0=Monday … 6=Sunday, the numbering of `scheduled_weekday` (#4662). */
export function workoutWeekdayOf(date: string): number {
  return DateTime.fromISO(date, { zone: 'UTC' }).weekday - 1;
}

export function isNumbered(w: Pick<WorkoutDef, 'numberedDay'>): boolean {
  return w.numberedDay !== null && w.numberedDay !== undefined;
}

/**
 * Whether a workout is listed on a date: its weekday or no weekday (#1709), or for a
 * numbered one the member's selection (#4719), inside its plan's dates.
 */
export function workoutListedOn(w: WorkoutDef, date: string): boolean {
  if (isNumbered(w)) {
    if (!(w.selectedDates ?? []).includes(date)) return false;
  } else if (w.weekday !== null && w.weekday !== workoutWeekdayOf(date)) {
    return false;
  }
  if (w.startDate && date < String(w.startDate).slice(0, 10)) return false;
  if (w.endDate && date > String(w.endDate).slice(0, 10)) return false;
  return true;
}

const plusDays = (date: string, days: number) =>
  DateTime.fromISO(date, { zone: 'UTC' }).plus({ days }).toISODate() as string;

/** The Monday of a date's week: My Training's week selector and the staff dashboard's week. */
export function trainingWeekStart(date: string): string {
  return plusDays(date, -workoutWeekdayOf(date));
}

/**
 * #4762 — whether any of these plans is in force on some day of the date's week, Monday to
 * Sunday. Both bounds are inclusive and null is unbounded. Home draws a section's weekly donut
 * only then; the percentage is the section's own `week`, never counted again.
 */
export function anyPlanInWeek(plans: { from?: string | null; to?: string | null }[], date: string): boolean {
  const monday = trainingWeekStart(date);
  const sunday = plusDays(monday, 6);
  return plans.some((p) => (!p.from || p.from <= sunday) && (!p.to || p.to >= monday));
}

/** A workout's credit on one date, 0..1: the mean of its blocks' credit. */
export type WorkoutCredit = (w: WorkoutDef, date: string) => number;

/**
 * The one reading of the logs: a block's credit on a date is the highest level logged for
 * it, a workout's the mean of its blocks'.
 */
export function workoutCreditFrom(logs: Completed[]): WorkoutCredit {
  const credit = new Map<string, number>();
  for (const l of logs) {
    const key = `${l.blockId}|${String(l.date).slice(0, 10)}`;
    credit.set(key, Math.max(credit.get(key) ?? 0, blockCredit(l.level)));
  }
  return (w, date) => (w.blockIds.length === 0
    ? 0
    : w.blockIds.reduce((s, b) => s + (credit.get(`${b}|${date}`) ?? 0), 0) / w.blockIds.length);
}

/**
 * #4719 — a numbered workout is one slot of its week, worth its best session of that week
 * (Monday to Sunday). Repeating it adds neither a slot nor credit, and one never done is 0.
 */
export function numberedWeekCredit(w: WorkoutDef, weekStart: string, creditOn: WorkoutCredit): number {
  let best = 0;
  for (let i = 0; i < 7; i++) best = Math.max(best, creditOn(w, plusDays(weekStart, i)));
  return best;
}

/**
 * The day a week is counted on: its Sunday, or today for the week in progress. A month or
 * any other window counts the weeks whose day falls inside it, so each week counts once.
 */
function weekAnchor(weekStart: string, today: string): string {
  const sunday = plusDays(weekStart, 6);
  return weekStart <= today && today < sunday ? today : sunday;
}

/**
 * Whether a numbered workout has a slot in a week: its plan starts by that Sunday and has not
 * ended by the week's anchor. A plan replaced mid-week by a new version therefore leaves its
 * slots to the new one instead of doubling them.
 */
export function numberedInWeek(w: WorkoutDef, weekStart: string, today: string): boolean {
  if (!isNumbered(w)) return false;
  if (w.startDate && String(w.startDate).slice(0, 10) > plusDays(weekStart, 6)) return false;
  return !(w.endDate && String(w.endDate).slice(0, 10) < weekAnchor(weekStart, today));
}

/** The numbered slots and their credit over the weeks anchored inside `from … to`. */
export function numberedSlots(
  workouts: WorkoutDef[], from: string, to: string, today: string, creditOn: WorkoutCredit,
): { completed: number; total: number } {
  let completed = 0, total = 0;
  const numbered = workouts.filter(isNumbered);
  if (numbered.length === 0 || from > to) return { completed, total };
  for (let week = trainingWeekStart(from); week <= to; week = plusDays(week, 7)) {
    const anchor = weekAnchor(week, today);
    if (anchor < from || anchor > to) continue;
    for (const w of numbered) {
      if (!numberedInWeek(w, week, today)) continue;
      total++;
      completed += numberedWeekCredit(w, week, creditOn);
    }
  }
  return { completed, total };
}

/**
 * Each scheduled workout counts 1, and contributes the mean of its blocks'
 * credit that date (#3494): a block with no log 0, Partially Done 0.5, Fully
 * Done 1. Several logs of one block on one date never add up: the highest
 * level is what counts, so repeated clicks award nothing more (and
 * `POST /me/workout-block-logs` moves every log of that block and date to the
 * level chosen, so Fully Done → Partially Done lowers it). A workout with
 * every block Fully Done contributes exactly 1, which is the pre-#3494 rule.
 *
 * #4719: with a numbered workout in the selected date's week, `week` is that whole calendar
 * week, Monday to Sunday: every weekday slot of it plus one slot per numbered workout, those
 * still to come included at 0. A plan of weekdays only keeps the rolling week.
 */
export function trainingProgress(
  workouts: WorkoutDef[],
  logs: Completed[],
  today: string,
  _firstDayOfWeek = 1,
  selected: string = today,
): TrainingProgress {
  const workoutCredit = workoutCreditFrom(logs);
  const daily = workouts.filter((w) => !isNumbered(w));
  /** The listed workouts day by day, plus the numbered slots of the weeks counted in the window. */
  const range = (from: string, to: string, listed: WorkoutDef[] = daily, slots = numberedSlots(workouts, from, to, today, workoutCredit)): ProgressCounts => {
    let c = slots.completed, t = slots.total;
    for (let d = DateTime.fromISO(from, { zone: 'UTC' }); d.toISODate()! <= to; d = d.plus({ days: 1 })) {
      const date = d.toISODate()!;
      for (const w of listed) {
        if (!workoutListedOn(w, date)) continue;
        t++;
        c += workoutCredit(w, date);
      }
    }
    return counts(c, t);
  };
  // #1524: the week is a rolling 7 days ending on the selected date; #3401: the
  // month is the selected date's calendar month. Neither counts a day after today.
  const t = DateTime.fromISO(selected, { zone: 'UTC' });
  const end = selected > today ? today : selected;
  const weekStart = trainingWeekStart(selected);
  const hasNumbered = workouts.some((w) => numberedInWeek(w, weekStart, today));
  return {
    // A day counts the numbered workout selected for it, and never the week's other ones.
    day: range(selected, selected, workouts, { completed: 0, total: 0 }),
    week: hasNumbered
      ? range(weekStart, plusDays(weekStart, 6))
      : range(t.minus({ days: ROLLING_WEEK_DAYS - 1 }).toISODate()!, end, daily, { completed: 0, total: 0 }),
    month: range(...calendarMonthRange(selected, today)),
  };
}
