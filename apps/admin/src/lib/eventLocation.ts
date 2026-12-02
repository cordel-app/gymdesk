/**
 * #3742 — mirror of `api/src/domain/eventLocation.ts` for the Admin forms:
 * an Activity or Calendar Event is held at a physical Center or Online, and an
 * Online one holds no Space and (stage 2) no Center. The API decides; this
 * only keeps a form from sending a Space or Center it would refuse.
 */
export const EVENT_LOCATION_TYPES = ['physical', 'online'] as const;
export type EventLocationType = (typeof EVENT_LOCATION_TYPES)[number];

/** A stored value narrowed to the set; anything else (an older row) is physical. */
export function toEventLocationType(v: unknown): EventLocationType {
  return v === 'online' ? 'online' : 'physical';
}

/** The `common` locale key a location reads under. */
export function eventLocationLabelKey(v: unknown): 'location_online' | 'location_physical' {
  return toEventLocationType(v) === 'online' ? 'location_online' : 'location_physical';
}

/** The Space a form keeps for a location: none when Online. */
export function spaceForLocation(location: EventLocationType, space: string): string {
  return location === 'online' ? '' : space;
}

/** The Center a form keeps for a location: none when Online (stage 2). */
export function centerForLocation(location: EventLocationType, center: string): string {
  return location === 'online' ? '' : center;
}
