/**
 * #977 — a calendar event's **execution status**: what happened to the event
 * itself, as distinct from what happened with its members. One axis, four
 * values:
 *
 *   • `scheduled` — the event has not finished, or it finished and the hourly
 *     cleanup job has not decided it yet;
 *   • `not_used`  — it finished with no `booked`/`pre_booked` booking;
 *   • `completed` — it finished with at least one, or a person confirmed it
 *     took place (`Completed · 0 attendees` stays expressible);
 *   • `cancelled` — a person cancelled it.
 *
 * #4498: the status is **stored** in `calendar_events.status` and this module
 * only reports it. The `calendar_event_cleanup` job
 * (`api/src/api/calendar-event-cleanup.ts`, rules in
 * `domain/calendarEventCleanup.ts`) is the one writer of `not_used` and of the
 * automatic `completed`; no read derives either from the clock or the booking
 * count any more.
 *
 * `null` means "this event has no execution status": a `draft` manual event
 * (migration 134's event-only status) was never put on the calendar, so it
 * neither ran nor went unused, and the caller keeps showing `draft`.
 *
 * Deliberately not `computeCalendarEventStatus()` (`api/src/api/me.ts`, #503
 * stage 5), which answers the *member*-facing lifecycle and never answers
 * `not_used`: an unused slot is an Admin operational concept (§15).
 */

export const EVENT_EXECUTION_STATUSES = ['scheduled', 'not_used', 'completed', 'cancelled'] as const;

export type EventExecutionStatus = (typeof EVENT_EXECUTION_STATUSES)[number];

export interface EventExecutionInput {
  /** `calendar_events.status` as stored: draft | scheduled | not_used | completed | cancelled. */
  status: string | null | undefined;
}

/** The stored execution status of one event, or `null` when it has none (a draft, or an unknown value). */
export function eventExecutionStatus(event: EventExecutionInput): EventExecutionStatus | null {
  return (EVENT_EXECUTION_STATUSES as readonly string[]).includes(event.status ?? '')
    ? (event.status as EventExecutionStatus)
    : null;
}

/**
 * Adds `execution_status` to a read's rows. Every admin-facing read of
 * `calendar_events` goes through this, so the field is reported in one shape.
 */
export function withEventExecutionStatus<T extends EventExecutionInput>(
  rows: T[],
): (T & { execution_status: EventExecutionStatus | null })[] {
  return rows.map((row) => ({ ...row, execution_status: eventExecutionStatus(row) }));
}
