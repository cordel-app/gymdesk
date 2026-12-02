/**
 * #3742 — where an Activity, or a Calendar Event, takes place: at a physical
 * Center (the behaviour every row had before) or Online.
 *
 * One rule for both: an Online row holds no Space. A request that names a
 * Space on an Online row is a 400 rather than a silent drop, and a row that
 * becomes Online has its Space cleared by the same write. The Center is not
 * touched — an Online event is still scoped to a Center for the Calendar.
 *
 * Pure; the routers (`activity-types.ts`, `calendar-events.ts`) and the
 * schedule engine apply it. Mirrored for the Admin form in
 * `apps/admin/src/lib/eventLocation.ts`.
 */
export const EVENT_LOCATION_TYPES = ['physical', 'online'] as const;
export type EventLocationType = (typeof EVENT_LOCATION_TYPES)[number];

export const DEFAULT_EVENT_LOCATION_TYPE: EventLocationType = 'physical';

export function isEventLocationType(v: unknown): v is EventLocationType {
  return typeof v === 'string' && (EVENT_LOCATION_TYPES as readonly string[]).includes(v);
}

/** Absent keeps what is stored; anything outside the set is a 400, never coerced. */
export function parseEventLocationTypeInput(
  raw: unknown,
): { kind: 'absent' } | { kind: 'value'; value: EventLocationType } | { kind: 'error'; error: string } {
  if (raw === undefined) return { kind: 'absent' };
  if (isEventLocationType(raw)) return { kind: 'value', value: raw };
  return { kind: 'error', error: `location_type must be one of: ${EVENT_LOCATION_TYPES.join(', ')}` };
}

/** A stored value narrowed to the set; anything else reads as physical. */
export function toEventLocationType(v: unknown): EventLocationType {
  return isEventLocationType(v) ? v : DEFAULT_EVENT_LOCATION_TYPE;
}

export interface EventLocationDecision {
  /** The location the row ends up with. */
  locationType: EventLocationType;
  /** Write `NULL` into the row's Space in the same statement. */
  clearSpace: boolean;
}

/**
 * Decide a write's location and what it does to the Space.
 *
 * `submitted` is the request's own value (absent keeps `current`), `current`
 * the row's stored value (`null` on create, where `fallback` — the Activity's
 * for an event — decides), and `spaceSubmitted`/`spaceValue` the request's
 * Space field. An Online result with a non-empty Space in the request is an
 * error; any other Online result clears the Space.
 */
export function decideEventLocation(input: {
  submitted: unknown;
  current: unknown;
  fallback?: unknown;
  spaceSubmitted: boolean;
  spaceValue: unknown;
}): EventLocationDecision | { error: string } {
  const parsed = parseEventLocationTypeInput(input.submitted);
  if (parsed.kind === 'error') return { error: parsed.error };
  const locationType = parsed.kind === 'value'
    ? parsed.value
    : toEventLocationType(input.current ?? input.fallback);
  if (locationType !== 'online') return { locationType, clearSpace: false };
  const hasSpace = input.spaceSubmitted && input.spaceValue != null && input.spaceValue !== '';
  if (hasSpace) return { error: 'An online event cannot have a Space' };
  return { locationType, clearSpace: true };
}
