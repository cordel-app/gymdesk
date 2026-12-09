/**
 * #4152 — an Activity's **Buffer Time** and **Total Reserved Time**.
 *
 * Buffer Time (`activity_types.buffer_minutes`, migration 555) is the interval
 * reserved *after* each session of the Activity. It is not part of the class:
 * an occurrence's `ends_at` stays `starts_at + Duration`, which is what every
 * member-facing surface shows, while everything that asks how long a session
 * *occupies* the schedule (slot generation, the custom-event conflict check,
 * the schedule-rule overlap warning) adds the buffer after `ends_at`.
 *
 * Total Reserved Time is Duration + Buffer Time. It is derived wherever it is
 * needed and never stored, so the two inputs can never disagree with it.
 *
 * This module is the one place a request's Buffer Time is judged and the one
 * SQL spelling of an occurrence's reserved end.
 */

/** Upper bound for a Buffer Time: one day, so a typo cannot reserve a week. */
export const MAX_BUFFER_MINUTES = 1440;

/**
 * Judge `buffer_minutes` from a request body. Absent keeps what is stored
 * (`undefined`); a non-negative whole number (or its string form) sets it;
 * anything else — a negative, a fraction, a blank, `null` — is a 400 rather
 * than a coercion. Buffer Time has a default of 0 and no "unset" state, so
 * clearing it is writing 0.
 */
export function parseBufferMinutesInput(
  body: Record<string, unknown>,
): { value: number | undefined } | { error: string } {
  if (!('buffer_minutes' in body) || body.buffer_minutes === undefined) return { value: undefined };
  const raw = body.buffer_minutes;
  const n = typeof raw === 'number' ? raw
    : typeof raw === 'string' && /^\d+$/.test(raw.trim()) ? Number(raw.trim())
    : NaN;
  if (!Number.isInteger(n) || n < 0 || n > MAX_BUFFER_MINUTES) {
    return { error: `buffer_minutes must be a whole number of minutes between 0 and ${MAX_BUFFER_MINUTES}` };
  }
  return { value: n };
}

/** A stored or reported buffer as a non-negative integer (NULL, legacy or junk → 0). */
export function toBufferMinutes(value: unknown): number {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : 0;
}

/**
 * Total Reserved Time: Duration + Buffer Time, or `null` when the Activity has
 * no usable Duration (a legacy row), since a sum over a missing duration would
 * report only the buffer.
 */
export function totalReservedMinutes(durationMinutes: unknown, bufferMinutes: unknown): number | null {
  const d = Number(durationMinutes);
  if (durationMinutes == null || !Number.isFinite(d) || d <= 0) return null;
  return d + toBufferMinutes(bufferMinutes);
}

/**
 * SQL for the end of the interval an occurrence reserves: its `ends_at` plus
 * its Activity's Buffer Time. `activityAlias` must be a LEFT JOIN onto
 * `activity_types`, so an event with no Activity (a custom calendar entry)
 * reserves exactly `ends_at`.
 */
export function reservedEndSql(eventAlias: string, activityAlias: string): string {
  return `DATE_ADD(${eventAlias}.ends_at, INTERVAL COALESCE(${activityAlias}.buffer_minutes, 0) MINUTE)`;
}

/** The reserved end of an interval held in the application: `endsAt` + buffer. */
export function reservedEnd(endsAt: Date, bufferMinutes: unknown): Date {
  return new Date(endsAt.getTime() + toBufferMinutes(bufferMinutes) * 60_000);
}
