// #3951 stage 1 — the one rule for an event time received from a client.
//
// An event is one instant, stored and exchanged in UTC. What a client sends is either
//   - a date-time with an offset (`…Z`, `…+01:00`): that instant, as written; or
//   - a date-time with no offset (`2026-12-10T13:00`, what a `datetime-local` input gives):
//     the wall-clock time of the gym, in the gym's configured IANA zone. It is converted to
//     UTC with the zone's own rules for that date, so daylight saving is the zone's business
//     and never a fixed offset — and never the API host's time zone, which is what an
//     offset-less `new Date(value)` silently used.
//
// A local time that does not exist (the hour skipped when clocks go forward) or that happens
// twice (the hour repeated when they go back) cannot name one instant, so it is refused with a
// code a form can explain. Send the value with an offset to name either instant deliberately.
//
// An all-day event is a calendar date, not an instant: it keeps the date-only meaning it is
// stored with today (00:00 … 23:59:59 of the date, kept as written), which `allDay` selects.
//
// Pure — no DB, no HTTP.

import { DateTime } from 'luxon';

export type EventTimeErrorCode = 'invalid_datetime' | 'nonexistent_local_time' | 'ambiguous_local_time';

export type EventInstantResult =
  | { ok: true; instant: Date }
  | { ok: false; code: EventTimeErrorCode };

const HAS_OFFSET = /(?:Z|[+-]\d{2}(?::?\d{2})?)$/i;
const LOCAL = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?)?$/;

/** The instant a client's value names, read in `timeZone` when the value carries no offset. */
export function resolveEventInstant(value: unknown, timeZone: string): EventInstantResult {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? { ok: false, code: 'invalid_datetime' } : { ok: true, instant: value };
  }
  if (typeof value !== 'string') return { ok: false, code: 'invalid_datetime' };
  const text = value.trim();

  // A time part with an offset is an instant already.
  if (/[T ]\d{2}:\d{2}/.test(text) && HAS_OFFSET.test(text)) {
    const dt = DateTime.fromISO(text.replace(' ', 'T'), { setZone: true });
    return dt.isValid ? { ok: true, instant: dt.toJSDate() } : { ok: false, code: 'invalid_datetime' };
  }

  const m = LOCAL.exec(text);
  if (!m) return { ok: false, code: 'invalid_datetime' };
  const wall = {
    year: Number(m[1]), month: Number(m[2]), day: Number(m[3]),
    hour: Number(m[4] ?? 0), minute: Number(m[5] ?? 0), second: Number(m[6] ?? 0),
    millisecond: m[7] ? Number(m[7].padEnd(3, '0')) : 0,
  };
  // The wall time as if it were UTC: validates the fields (no 31 February, no 25:00).
  const asUtc = DateTime.fromObject(wall, { zone: 'utc' });
  if (!asUtc.isValid) return { ok: false, code: 'invalid_datetime' };

  // Every UTC offset the zone uses around that date; each gives one candidate instant, kept
  // only when the zone really shows this wall time at it. None: the time was skipped. Two: it
  // was repeated.
  const offsets = new Set<number>();
  for (const days of [-1, 0, 1]) {
    const probe = asUtc.plus({ days }).setZone(timeZone);
    if (!probe.isValid) return { ok: false, code: 'invalid_datetime' };
    offsets.add(probe.offset);
  }
  const instants: number[] = [];
  for (const offset of offsets) {
    const candidate = asUtc.minus({ minutes: offset });
    const shown = candidate.setZone(timeZone);
    if (shown.year === wall.year && shown.month === wall.month && shown.day === wall.day
      && shown.hour === wall.hour && shown.minute === wall.minute && shown.second === wall.second) {
      instants.push(candidate.toMillis());
    }
  }
  const distinct = [...new Set(instants)];
  if (distinct.length === 0) return { ok: false, code: 'nonexistent_local_time' };
  if (distinct.length > 1) return { ok: false, code: 'ambiguous_local_time' };
  return { ok: true, instant: new Date(distinct[0]) };
}

/** What each refusal says; the `code` travels beside it so a form can word its own. */
export const EVENT_TIME_ERROR_MESSAGES: Record<EventTimeErrorCode, string> = {
  invalid_datetime: 'must be a valid date and time',
  nonexistent_local_time: "does not exist in the gym's time zone on that date (the clocks go forward). Choose another time.",
  ambiguous_local_time: "happens twice in the gym's time zone on that date (the clocks go back). Choose another time.",
};

export interface ResolvedEventTimes {
  startsAt?: Date;
  endsAt?: Date;
}

export type EventTimesResult =
  | ({ ok: true } & ResolvedEventTimes)
  | { ok: false; field: 'starts_at' | 'ends_at'; code: EventTimeErrorCode; error: string };

/**
 * The `starts_at` / `ends_at` of a create or an edit. A field the request does not mention is
 * left `undefined` (an edit is a partial write). `allDay` keeps the event date-only: its values
 * are read as written, in no zone.
 */
export function resolveEventTimes(
  input: { starts_at?: unknown; ends_at?: unknown },
  timeZone: string,
  opts: { allDay?: boolean } = {},
): EventTimesResult {
  const zone = opts.allDay ? 'utc' : timeZone;
  const out: ResolvedEventTimes = {};
  for (const [field, key] of [['starts_at', 'startsAt'], ['ends_at', 'endsAt']] as const) {
    const value = input[field];
    if (value === undefined || value === null || value === '') continue;
    const resolved = resolveEventInstant(value, zone);
    if (!resolved.ok) {
      return { ok: false, field, code: resolved.code, error: `${field} ${EVENT_TIME_ERROR_MESSAGES[resolved.code]}` };
    }
    out[key] = resolved.instant;
  }
  return { ok: true, ...out };
}
