// #1370 stage 2 — the decisions behind My Training's week navigation and
// progress rings. Pure: no React, no `t()`, no network. Dates are plain
// `YYYY-MM-DD` strings; the gym's "today" comes from the API, never from here.

/** Days from Monday (0) to Sunday (6), the order the selector shows. */
export const WEEK_OFFSETS = [0, 1, 2, 3, 4, 5, 6] as const;

const MS_DAY = 86_400_000;

function toUtc(date: string): number {
  const [y, m, d] = date.split('-').map(Number);
  return Date.UTC(y, m - 1, d);
}
function fromUtc(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

export function addDays(date: string, days: number): string {
  return fromUtc(toUtc(date) + days * MS_DAY);
}

/** 0=Sunday … 6=Saturday, the numbering `workouts.scheduled_weekday` uses. */
export function weekdayOf(date: string): number {
  return new Date(toUtc(date)).getUTCDay();
}

/** Position in the Monday-first selector: Monday 0 … Sunday 6. */
export function mondayIndex(date: string): number {
  return (weekdayOf(date) + 6) % 7;
}

export function weekStart(date: string): string {
  return addDays(date, -mondayIndex(date));
}

/** The seven dates of the week containing `date`, Monday first. */
export function weekDates(date: string): string[] {
  const start = weekStart(date);
  return WEEK_OFFSETS.map((i) => addDays(start, i));
}

/** Moving a week keeps the weekday: Tuesday stays Tuesday. */
export function shiftWeek(date: string, weeks: number): string {
  return addDays(date, weeks * 7);
}

/**
 * My Training's week step (#1816): one week either way, landing on today when
 * that week is the current one and on the week's first day otherwise.
 */
export function stepWeek(date: string, weeks: number, today: string): string {
  const next = shiftWeek(date, weeks);
  return weekStart(next) === weekStart(today) ? today : weekStart(next);
}

/**
 * Week navigation that never leaves the current week for a later one. Landing in
 * the current week from the past selects at most today, so the selected day is
 * never a day that has not happened. A step that would pass it returns `date`.
 */
export function shiftWeekWithin(date: string, weeks: number, today: string): string {
  const next = shiftWeek(date, weeks);
  const currentWeek = weekStart(today);
  const nextWeek = weekStart(next);
  if (nextWeek > currentWeek) return date;
  if (nextWeek === currentWeek && next > today) return today;
  return next;
}

/** Whether a later week than the one containing `date` may be shown. */
export function canShowNextWeek(date: string, today: string): boolean {
  return weekStart(date) < weekStart(today);
}

export function isFutureDate(date: string, today: string): boolean {
  return date > today;
}

/** Swipe left (finger moves left) goes to the next week, right to the previous. */
export type SwipeResult = -1 | 0 | 1;

const SWIPE_MIN_PX = 50;
const SWIPE_DOMINANCE = 1.5;

/**
 * A week change needs a mostly-horizontal gesture of a minimum length, so an
 * ordinary vertical scroll (or a diagonal drag) never navigates.
 */
export function swipeWeekDelta(dx: number, dy: number): SwipeResult {
  if (Math.abs(dx) < SWIPE_MIN_PX) return 0;
  if (Math.abs(dx) < Math.abs(dy) * SWIPE_DOMINANCE) return 0;
  return dx < 0 ? 1 : -1;
}

export interface ProgressCounts { completed: number; total: number; percent: number }
export interface TrainingProgress { day: ProgressCounts; week: ProgressCounts; month: ProgressCounts; today?: string }

export const EMPTY_PROGRESS: TrainingProgress = {
  day: { completed: 0, total: 0, percent: 0 },
  week: { completed: 0, total: 0, percent: 0 },
  month: { completed: 0, total: 0, percent: 0 },
};

/** The device's date, only used until the API has told us the gym's today. */
export function deviceToday(now: Date = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * #3331 — which day My Nutrition's first summary card reports. Today reads
 * *Today*; any other day reads its DD/MM date. `weekday` (a day of the current
 * week) and `date` (another week) differ only in where the page takes the
 * figures from; today's figures are the summary's.
 */
export type DayCardLabel = 'today' | 'weekday' | 'date';
export function dayCardLabel(selectedDate: string, today: string): DayCardLabel {
  if (selectedDate === today) return 'today';
  return weekStart(selectedDate) === weekStart(today) ? 'weekday' : 'date';
}

/**
 * #3331 / #3401 — the month My Nutrition's and My Training's third summary card
 * reports: the selected date's calendar month as `MM/YYYY`, and whether it is
 * today's month (the page then reads *This Month (MM/YYYY)*).
 */
export function monthCardLabel(selectedDate: string, today: string): { current: boolean; mmyyyy: string } {
  return {
    current: selectedDate.slice(0, 7) === today.slice(0, 7),
    mmyyyy: `${selectedDate.slice(5, 7)}/${selectedDate.slice(0, 4)}`,
  };
}

/**
 * The day a My Training link asks for (#4431): `?date=YYYY-MM-DD`, a real
 * calendar date, else `null` — and `null` means today, as the page always did.
 *
 * A link opens the member's **own** training for that day (each member sees
 * their plan), so the date is the only thing a link carries: no plan or workout
 * id. `2026-02-30` and `2026-13-01` are refused rather than rolled over, since a
 * link that silently opens another day is worse than one that opens today.
 */
export function parseTrainingDateParam(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return null;
  const [y, m, d] = trimmed.split('-').map(Number);
  const utc = new Date(Date.UTC(y, m - 1, d));
  if (utc.getUTCFullYear() !== y || utc.getUTCMonth() !== m - 1 || utc.getUTCDate() !== d) return null;
  return trimmed;
}
