/**
 * #3742 — where an Activity, or a Calendar Event, takes place: at a physical
 * Center (the behaviour every row had before) or Online.
 *
 * One rule for both: an Online row holds no physical location — no Space and,
 * since stage 2, no Center either ("An Online Activity or Calendar Event
 * cannot retain or be assigned a physical Center or Space"). A request that
 * names a Space or a Center on an Online row is a 400 rather than a silent
 * drop, and a row that becomes Online has both cleared by the same write. An
 * Online event therefore belongs to no Center: it is listed under every Center
 * filter, and the booking gate checks no physical Center for it (the existing
 * rule for an event tied to no Center).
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
  /** Write `NULL` into the row's Center in the same statement (stage 2). */
  clearCenter: boolean;
}

/**
 * Decide a write's location and what it does to the Space.
 *
 * `submitted` is the request's own value (absent keeps `current`), `current`
 * the row's stored value (`null` on create, where `fallback` — the Activity's
 * for an event — decides), and `spaceSubmitted`/`spaceValue` /
 * `centerSubmitted`/`centerValue` the request's Space and Center fields. An
 * Online result with a non-empty Space or Center in the request is an error;
 * any other Online result clears both.
 */
export function decideEventLocation(input: {
  submitted: unknown;
  current: unknown;
  fallback?: unknown;
  spaceSubmitted: boolean;
  spaceValue: unknown;
  centerSubmitted?: boolean;
  centerValue?: unknown;
}): EventLocationDecision | { error: string } {
  const parsed = parseEventLocationTypeInput(input.submitted);
  if (parsed.kind === 'error') return { error: parsed.error };
  const locationType = parsed.kind === 'value'
    ? parsed.value
    : toEventLocationType(input.current ?? input.fallback);
  if (locationType !== 'online') return { locationType, clearSpace: false, clearCenter: false };
  const named = (submitted: boolean | undefined, value: unknown) =>
    !!submitted && value != null && value !== '';
  if (named(input.spaceSubmitted, input.spaceValue)) return { error: 'An online event cannot have a Space' };
  if (named(input.centerSubmitted, input.centerValue)) return { error: 'An online event cannot have a Center' };
  return { locationType, clearSpace: true, clearCenter: true };
}
