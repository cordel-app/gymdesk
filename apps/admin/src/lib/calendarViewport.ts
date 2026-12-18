/**
 * #4608 stage 2 — the time window the Calendar's Day and Week grids open on.
 *
 * The window covers the gym's business hours for the displayed day(s) — the
 * earliest weekly opening to the latest weekly closing of the weekdays on
 * screen — widened to take in every timed event on those days (an event out
 * of hours is never clipped), with a one-hour buffer before the earlier edge
 * and after the later one, snapped to the half-hour slot grid and kept
 * inside the day. The grid itself still runs 00:00–24:00: the window only
 * decides where it scrolls to and how tall a slot may be so the window fits
 * the visible height (`fitSlotHeight`), so staff can still scroll outside it.
 *
 * Pure: no React, no FullCalendar. Days and events are instants in the
 * grid's own encoding (the Admin grid's wall time is UTC-encoded, the
 * Members App's is the browser's), so every input is plain milliseconds and
 * the caller supplies each day's weekday. A gym with no weekly schedule and
 * no timed event on screen has no window (`null`): the grid keeps
 * FullCalendar's own defaults. Holiday exceptions do not move the window —
 * the weekly schedule is the gym's "usual business hours".
 *
 * Mirrored in `apps/member/src/lib/calendarViewport.ts`.
 */

export const VIEWPORT_BUFFER_MINUTES = 60;
/** FullCalendar's default `slotDuration`, which neither grid overrides. */
export const SLOT_MINUTES = 30;
/** A fitted slot never gets shorter than this; a window that would need less scrolls instead. */
export const MIN_FIT_SLOT_PX = 16;

const DAY_MINUTES = 24 * 60;
const MINUTE_MS = 60_000;

export interface WeeklyShift {
  weekday: number; // 0=Sun..6=Sat
  start_time: string;
  end_time: string;
}

/** One displayed day: its weekday and its [start, end) in the grid's encoding. */
export interface GridDay {
  weekday: number;
  start: number;
  end: number;
}

/** A timed event's [start, end) in the grid's encoding. */
export interface TimedSpan {
  start: number;
  end: number;
}

/** Minutes after the day's midnight, `endMinutes` exclusive. */
export interface TimeWindow {
  startMinutes: number;
  endMinutes: number;
}

function minutesOf(hhmm: string | null | undefined): number | null {
  const m = /^(\d{1,2}):(\d{2})/.exec(hhmm ?? '');
  if (!m) return null;
  const minutes = Number(m[1]) * 60 + Number(m[2]);
  return minutes >= 0 && minutes <= DAY_MINUTES ? minutes : null;
}

function widen(acc: TimeWindow | null, start: number, end: number): TimeWindow {
  return acc
    ? { startMinutes: Math.min(acc.startMinutes, start), endMinutes: Math.max(acc.endMinutes, end) }
    : { startMinutes: start, endMinutes: end };
}

/** The earliest opening and latest closing of the given weekdays' shifts, unpadded. */
export function businessWindow(weekly: WeeklyShift[], weekdays: Iterable<number>): TimeWindow | null {
  const days = new Set(weekdays);
  let acc: TimeWindow | null = null;
  for (const s of weekly) {
    if (!days.has(s.weekday)) continue;
    const start = minutesOf(s.start_time);
    let end = minutesOf(s.end_time);
    if (start === null || end === null) continue;
    // A shift that closes at midnight is stored as 00:00.
    if (end <= start) end = DAY_MINUTES;
    acc = widen(acc, start, end);
  }
  return acc;
}

/** The part of each displayed day that timed events occupy, unpadded. */
export function eventsWindow(days: GridDay[], events: TimedSpan[]): TimeWindow | null {
  let acc: TimeWindow | null = null;
  for (const ev of events) {
    if (!(ev.end > ev.start)) continue;
    for (const d of days) {
      const from = Math.max(ev.start, d.start);
      const to = Math.min(ev.end, d.end);
      if (to <= from) continue;
      acc = widen(acc, (from - d.start) / MINUTE_MS, (to - d.start) / MINUTE_MS);
    }
  }
  return acc;
}

/** The window the grid opens on, or `null` when there is nothing to fit. */
export function timeGridViewport(weekly: WeeklyShift[], days: GridDay[], events: TimedSpan[]): TimeWindow | null {
  const hours = businessWindow(weekly, days.map((d) => d.weekday));
  const busy = eventsWindow(days, events);
  const raw = hours && busy
    ? widen(hours, busy.startMinutes, busy.endMinutes)
    : hours ?? busy;
  if (!raw) return null;
  const start = Math.floor((raw.startMinutes - VIEWPORT_BUFFER_MINUTES) / SLOT_MINUTES) * SLOT_MINUTES;
  const end = Math.ceil((raw.endMinutes + VIEWPORT_BUFFER_MINUTES) / SLOT_MINUTES) * SLOT_MINUTES;
  return { startMinutes: Math.max(0, start), endMinutes: Math.min(DAY_MINUTES, end) };
}

/** The slot height (px) at which the window fills a scroller this tall, never below `MIN_FIT_SLOT_PX`. */
export function fitSlotHeight(scrollerHeightPx: number, window: TimeWindow): number {
  const slots = Math.max(1, (window.endMinutes - window.startMinutes) / SLOT_MINUTES);
  return Math.max(MIN_FIT_SLOT_PX, Math.floor((scrollerHeightPx / slots) * 100) / 100);
}

/** A FullCalendar duration string (`HH:MM:00`) for minutes after midnight. */
export function durationOf(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00`;
}
