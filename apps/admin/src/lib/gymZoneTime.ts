// #3951 stage 2 — the Admin Calendar shows the gym's local time whatever the browser's zone.
//
// FullCalendar places an event by the fields of the `Date` it is given, in the browser's zone
// unless a named-zone plugin is installed (this app ships none). So the grid runs in its `UTC`
// mode and is fed **wall dates**: a `Date` whose UTC fields are the gym's local date and time.
// Everything FullCalendar hands back (a selection, a dropped event, a clicked day) is a wall
// date too. This module is the one place the two are converted:
//
//   instant  → gym wall   `gymWallIso()` / `toWallDate()`     (what the grid and the forms show)
//   wall     → form/API   `wallIso()` / `wallInputValue()`    (an offset-less gym-local time,
//                          which the API resolves to its UTC instant, #3951 stage 1)
//
// An all-day event is a date, not an instant: it is never converted (`allDayDate()`).
//
// Pure — no React. Uses `Intl` only, so it follows the IANA rules of the event's own date.

const pad = (n: number, width = 2) => String(n).padStart(width, '0');

export interface WallParts { year: number; month: number; day: number; hour: number; minute: number; second: number }

function partsIn(instant: Date, timeZone: string): WallParts {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone, hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  });
  const out: Record<string, number> = {};
  for (const p of fmt.formatToParts(instant)) if (p.type !== 'literal') out[p.type] = Number(p.value);
  return { year: out.year, month: out.month, day: out.day, hour: out.hour % 24, minute: out.minute, second: out.second };
}

/** The gym-local date and time of an instant, or `null` for an unusable value or zone. */
export function gymWallParts(instant: Date | string | null | undefined, timeZone: string): WallParts | null {
  if (instant == null) return null;
  const d = instant instanceof Date ? instant : new Date(instant);
  if (Number.isNaN(d.getTime())) return null;
  try { return partsIn(d, timeZone); } catch { return null; }
}

const isoOf = (p: WallParts) => `${pad(p.year, 4)}-${pad(p.month)}-${pad(p.day)}T${pad(p.hour)}:${pad(p.minute)}:${pad(p.second)}`;

/** `YYYY-MM-DDTHH:mm:ss` in the gym's zone, with no offset: what the grid is fed and the API is sent. */
export function gymWallIso(instant: Date | string | null | undefined, timeZone: string): string {
  const p = gymWallParts(instant, timeZone);
  return p ? isoOf(p) : '';
}

/** A wall date: a `Date` whose UTC fields are the gym's local date and time of `instant`. */
export function toWallDate(instant: Date | string, timeZone: string): Date {
  const iso = gymWallIso(instant, timeZone);
  return iso ? new Date(`${iso}Z`) : new Date(NaN);
}

/** `YYYY-MM-DDTHH:mm:ss` read off a wall date's UTC fields (what FullCalendar hands back). */
export function wallIso(wall: Date): string {
  return isoOf({
    year: wall.getUTCFullYear(), month: wall.getUTCMonth() + 1, day: wall.getUTCDate(),
    hour: wall.getUTCHours(), minute: wall.getUTCMinutes(), second: wall.getUTCSeconds(),
  });
}

/** The value of a `datetime-local` (or, for an all-day event, a `date`) input for a wall date. */
export function wallInputValue(wall: Date, dateOnly = false): string {
  return wallIso(wall).slice(0, dateOnly ? 10 : 16);
}

/** The value of a `datetime-local` input for an instant, in the gym's zone. */
export function gymInputValue(instant: Date | string | null | undefined, timeZone: string): string {
  return gymWallIso(instant, timeZone).slice(0, 16);
}

/** An all-day event's date as stored (`YYYY-MM-DD`), never moved through a zone. */
export function allDayDate(value: Date | string | null | undefined): string {
  if (value == null) return '';
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? '' : value.toISOString().slice(0, 10);
  const text = String(value);
  if (/^\d{4}-\d{2}-\d{2}/.test(text) && !/[zZ]|[+-]\d{2}:?\d{2}$/.test(text)) return text.slice(0, 10);
  const d = new Date(text);
  return Number.isNaN(d.getTime()) ? text.slice(0, 10) : d.toISOString().slice(0, 10);
}

/**
 * The instant a gym wall time names, for a **range boundary** only (which events to fetch). At a
 * daylight-saving change it answers one of the candidates rather than refusing: what staff type
 * is sent to the API as a wall time and judged there, never converted here.
 */
export function wallToInstant(wall: Date, timeZone: string): Date {
  const target = wall.getTime();
  let guess = target;
  for (let i = 0; i < 2; i++) {
    const shown = toWallDate(new Date(guess), timeZone).getTime();
    if (Number.isNaN(shown)) return new Date(target);
    guess += target - shown;
  }
  return new Date(guess);
}

/**
 * The same date and time as a browser-local `Date`, for helpers written with local getters
 * (weekday, holiday expansion): they then read the gym's day, not the browser's.
 */
export function wallToLocalDate(wall: Date): Date {
  return new Date(
    wall.getUTCFullYear(), wall.getUTCMonth(), wall.getUTCDate(),
    wall.getUTCHours(), wall.getUTCMinutes(), wall.getUTCSeconds(),
  );
}

/**
 * #4185 — whether the gym-local date of `startsAt` is today or earlier, both dates read in the
 * gym's zone (never a UTC day boundary). An unusable instant or zone answers `false`.
 */
export function hasEventDateArrived(
  startsAt: Date | string | null | undefined, timeZone: string, now: Date = new Date(),
): boolean {
  const eventDay = gymWallIso(startsAt, timeZone).slice(0, 10);
  const today = gymWallIso(now, timeZone).slice(0, 10);
  return eventDay !== '' && today !== '' && eventDay <= today;
}
