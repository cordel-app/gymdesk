/**
 * #4608: who may book a Calendar Event, as the one label the Admin Calendar
 * shows for it — **Public**, **Private** or **Requires Professional Services**,
 * the three Booking Access options an Activity is configured with
 * (`activity_types.booking_type_*`) and a standalone event's own Event type
 * (#2559). Decided here, once, so no screen re-derives it from the raw columns.
 *
 *   - A standalone (manually created) event's own `event_type` decides, as it
 *     does for privacy (`isPrivateOccurrence()`). A legacy one with no type is
 *     judged by its own service list (#4496): with services it requires one,
 *     without it is Public.
 *   - An Activity occurrence is **Private** by `isPrivateOccurrence()` (#2686);
 *     otherwise **Public** when its Activity is a Public Event (booking passes
 *     unconditionally, `resolveActivityTypeEligibility()`); otherwise it
 *     **requires** one of its effective Eligible Professional Services (#980
 *     stage 3: its own list when it overrides the Activity's) — and a list that
 *     ends up empty is open to anyone, so **Public** (#973's "Q3 open").
 */
import { isPrivateOccurrence, type OccurrencePrivacyInput } from './privateEventVisibility';
import { CALENDAR_EVENT_TYPES, type CalendarEventType } from './calendarEventType';

export type EventAccessMode = CalendarEventType;

export interface EventAccessInput extends OccurrencePrivacyInput {
  /** How many live services the occurrence's effective Eligible Professional Services list holds. */
  effectiveServiceCount: number;
}

export function eventAccessMode(input: EventAccessInput): EventAccessMode {
  if (input.eventType != null && (CALENDAR_EVENT_TYPES as readonly string[]).includes(input.eventType)) {
    return input.eventType as EventAccessMode;
  }
  if (input.activityTypeId == null) {
    return input.effectiveServiceCount > 0 ? 'professional_services' : 'public';
  }
  if (isPrivateOccurrence(input)) return 'private';
  if (input.publicEvent !== false) return 'public';
  return input.effectiveServiceCount > 0 ? 'professional_services' : 'public';
}
