/**
 * #4095 — whether a Calendar event is **Full**, the one place both the event
 * box and the detail panels ask.
 *
 * `full` is a derived *badge* status, never a stored one: `calendar_events.status`
 * keeps its lifecycle values and the API's `execution_status` (#977) is read as
 * is. The badge shows `full` only over `scheduled`, so it can never hide
 * `Not used`, `Completed` or `Cancelled`.
 *
 *   • An event offering Professional Services is booked per service (#1984): a
 *     booking counts toward the one service it names, `booked` and `pre_booked`
 *     alike (the API's `occupied`). Such an event is full when **any offered
 *     service is at its own capacity** (#4494) — the services are mutually
 *     exclusive on an occurrence (#4388), so the one in use having no place
 *     left leaves none for the others — or when the event's own ceiling is
 *     reached. A service with room that is only blocked by another one is not
 *     itself full, and the services are never summed into one shared capacity.
 *     The Members App's `occupancy_status` follows the same rule, decided in the
 *     API by `isAnyServiceFull()` (`api/src/domain/serviceCapacity.ts`).
 *   • Any other event compares its `booked` rows (`booked_count`) with its
 *     effective capacity (`effective_capacity`, else its own `capacity`). An
 *     event with no positive capacity is never full.
 *
 * Every figure is the API's; nothing here counts bookings. Releasing a place
 * changes the counts the API reports, so the next read answers `scheduled`
 * again with no state of its own.
 *
 * Pure — no JSX, no `t()`; asserted in `apps/admin/src/test/calendar-event-fullness.test.ts`.
 */

export interface ServiceOccupancy {
  capacity?: number | string | null;
  occupied?: number | string | null;
}

export interface CalendarEventFullnessSource {
  execution_status?: string | null;
  status?: string | null;
  booked_count?: number | string | null;
  effective_capacity?: number | string | null;
  capacity?: number | string | null;
  services?: ServiceOccupancy[] | null;
}

const positive = (v: unknown): number | null => {
  const n = Number(v);
  return v != null && v !== '' && Number.isFinite(n) && n > 0 ? n : null;
};

const count = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : 0;
};

/** The event's lifecycle/execution status as the API reports it (never `full`). */
export function calendarEventExecutionStatus(e: CalendarEventFullnessSource | null | undefined): string {
  return e?.execution_status ?? e?.status ?? '';
}

/** Whether every bookable place of the event is taken; see the module comment. */
export function isCalendarEventFull(e: CalendarEventFullnessSource | null | undefined): boolean {
  if (!e || calendarEventExecutionStatus(e) !== 'scheduled') return false;

  const eventCapacity = positive(e.effective_capacity) ?? positive(e.capacity);
  const eventFull = eventCapacity != null && count(e.booked_count) >= eventCapacity;

  const services = Array.isArray(e.services) ? e.services : [];
  if (services.length > 0) {
    const anyServiceFull = services.some((s) => {
      const cap = positive(s?.capacity);
      return cap != null && count(s?.occupied) >= cap;
    });
    return anyServiceFull || eventFull;
  }
  return eventFull;
}

/** The badge an event wears: `full` over `scheduled` when it is full, else its execution status. */
export function calendarEventBadgeStatus(e: CalendarEventFullnessSource | null | undefined): string {
  return isCalendarEventFull(e) ? 'full' : calendarEventExecutionStatus(e);
}

/** `occupied/capacity` of one offered service, or `null` when it reports no capacity. */
export function serviceOccupancyLabel(s: ServiceOccupancy | null | undefined): string | null {
  const cap = positive(s?.capacity);
  return cap == null ? null : `${count(s?.occupied)}/${cap}`;
}
