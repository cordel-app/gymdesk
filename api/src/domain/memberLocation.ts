/**
 * #3832 — where a Member is held: at a physical Center (every Member before
 * this ticket) or Online, in the event location's own vocabulary
 * (`domain/eventLocation.ts`, #3742) so the product has one Online choice.
 *
 * An Online Member holds no `member_centers` row and no Default Center: the
 * sole-active-center fallback (`soleActiveCenterId()`) never applies to them,
 * so a plan in `member_default_center` mode grants them nothing, exactly as it
 * does any Member without a default. The location is chosen when the Member is
 * created and is not changed afterwards (#3744's rule for a Membership Plan's
 * location): `PUT /members/:id/centers` refuses an Online Member.
 *
 * Pure; `members.ts` and `member-centers.ts` apply it. Mirrored for the Admin
 * form in `apps/admin/src/app/[locale]/members/memberLocation.ts`.
 */
import {
  DEFAULT_EVENT_LOCATION_TYPE,
  EVENT_LOCATION_TYPES,
  isEventLocationType,
  type EventLocationType,
} from './eventLocation';

export type MemberLocationType = EventLocationType;
export const MEMBER_LOCATION_TYPES = EVENT_LOCATION_TYPES;

export function toMemberLocationType(v: unknown): MemberLocationType {
  return isEventLocationType(v) ? v : DEFAULT_EVENT_LOCATION_TYPE;
}

export function isOnlineMember(row: { location_type?: unknown } | null | undefined): boolean {
  return toMemberLocationType(row?.location_type) === 'online';
}

/**
 * The creation request's location. Absent is physical; an unknown value is a
 * 400, never a coercion; Online with any center named is a 400 rather than a
 * silent drop, because the request asked for two contradictory things.
 */
export function parseMemberCreationLocation(body: {
  location_type?: unknown;
  center_ids?: unknown;
  default_center_id?: unknown;
}): { value: MemberLocationType } | { error: string } {
  const raw = body.location_type;
  if (raw === undefined || raw === null || raw === '') return { value: DEFAULT_EVENT_LOCATION_TYPE };
  if (!isEventLocationType(raw)) {
    return { error: `location_type must be one of: ${MEMBER_LOCATION_TYPES.join(', ')}` };
  }
  if (raw === 'online') {
    const namesCenters = (Array.isArray(body.center_ids) && body.center_ids.length > 0)
      || (body.default_center_id !== undefined && body.default_center_id !== null && body.default_center_id !== '');
    if (namesCenters) return { error: 'An online member cannot have a default center' };
  }
  return { value: raw };
}

export const ONLINE_MEMBER_CENTERS_LOCKED = 'member_location_online_locked';
