/**
 * #3832 — mirror of `api/src/domain/memberLocation.ts` for the Members page:
 * a Member is created at a physical Center or Online, in the event location's
 * vocabulary (`lib/eventLocation.ts`). An Online Member holds no Default
 * Center, so the form clears and disables that field; the API decides.
 */
import { toEventLocationType, type EventLocationType } from '@/lib/eventLocation';

export type MemberLocationType = EventLocationType;

export function isOnlineMember(row: { location_type?: string | null } | null | undefined): boolean {
  return toEventLocationType(row?.location_type) === 'online';
}

/** The Default Center the create form keeps for a location: none when Online. */
export function defaultCenterForLocation(location: MemberLocationType, centerId: number | null): number | null {
  return location === 'online' ? null : centerId;
}

/**
 * The location and centers part of `POST /members`. Online sends no center;
 * physical sends the Default Center only where the gym offers a choice (a
 * single-center gym is assigned its center by the API).
 */
export function memberCreationLocationBody(
  location: MemberLocationType, showCenters: boolean, defaultCenterId: number | null,
): Record<string, unknown> {
  if (location === 'online') return { location_type: 'online' };
  return showCenters ? { location_type: 'physical', default_center_id: defaultCenterId } : { location_type: 'physical' };
}

/** #4710 — whether a form must have a Default Center: what marks its label and what refuses the save. */
export function defaultCenterRequired(location: MemberLocationType, showCenters: boolean): boolean {
  return location === 'physical' && showCenters;
}

/** Whether a form must refuse to submit for want of a Default Center. */
export function missingDefaultCenter(
  location: MemberLocationType, showCenters: boolean, defaultCenterId: number | null,
): boolean {
  return defaultCenterRequired(location, showCenters) && defaultCenterId == null;
}
