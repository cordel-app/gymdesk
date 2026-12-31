/**
 * #4542 stage 2 — the Admin side of one Save of a Professional Services
 * selection on a Calendar Event (`POST /bookings/batch`, stage 1). Pure: no
 * React, no fetch, no `t()`. The rules themselves (family membership, the
 * capacity limits, the balance) are the API's; this module only decides which
 * selection flow a service takes, builds the request body and reads the API's
 * refusals, so the panel cannot answer one refusal two ways.
 */

/**
 * Which member-selection flow a service takes. A `family_only` service picks
 * attendees from one Family with switches and **Accept**; every other service
 * (`open_group`, the only other Booking Type) keeps **Add Member** with
 * **Save**. There is no stored "Individual" Booking Type: an individual
 * service is an `open_group` one, so it takes the Open flow, never the Family one.
 */
export type ParticipantFlow = 'family' | 'open';

export function participantFlowFor(bookingType: string | null | undefined): ParticipantFlow {
  return bookingType === 'family_only' ? 'family' : 'open';
}

/** One offered Professional Service, as the panel lists it for the first step. */
export interface OfferedService {
  id: number;
  name: string;
  booking_type: string | null;
}

/**
 * The services the first step offers: the occurrence's own effective list (the
 * API's `services`, else `eligible_professional_services`) with each one's
 * Booking Type taken from the gym's catalogue. A service the catalogue does not
 * know keeps `null` and therefore the Open flow.
 */
export function offeredServices(
  session: { services?: { id: number; name: string }[] | null; eligible_professional_services?: { id: number; name: string }[] | null },
  catalogue: { id: number; booking_type?: string | null }[],
): OfferedService[] {
  const source = session.services && session.services.length > 0
    ? session.services
    : (session.eligible_professional_services ?? []);
  const typeOf = new Map(catalogue.map((s) => [Number(s.id), s.booking_type ?? null]));
  const out: OfferedService[] = [];
  for (const s of source) {
    const id = Number(s.id);
    if (!Number.isInteger(id) || id <= 0 || out.some((o) => o.id === id)) continue;
    out.push({ id, name: String(s.name ?? ''), booking_type: typeOf.get(id) ?? null });
  }
  return out;
}

/**
 * #4877 — the service a later booking of the event reuses: the one its
 * place-holding bookings (Members and Trial Guests) already name. `null` while
 * nobody holds a place, and when the bookings name several or one the event no
 * longer offers: staff then choose, and the API decides (#4388).
 */
export function serviceInUse(
  services: OfferedService[], enrolled: { professional_service_id?: number | string | null }[],
): OfferedService | null {
  const ids = new Set(enrolled.flatMap((b) => (b.professional_service_id == null ? [] : Number(b.professional_service_id))));
  if (ids.size !== 1) return null;
  return services.find((s) => ids.has(s.id)) ?? null;
}

export interface ParticipantSaveInput {
  sessionId: number;
  serviceId: number;
  memberIds: number[];
  /** Staff answered **Save** in the capacity modal. */
  confirmOverCapacity?: boolean;
}

export function participantSaveBody(i: ParticipantSaveInput): Record<string, unknown> {
  const body: Record<string, unknown> = {
    class_session_id: i.sessionId,
    professional_service_id: i.serviceId,
    member_ids: [...i.memberIds],
  };
  if (i.confirmOverCapacity) body.confirm_over_capacity = true;
  return body;
}

export interface ExceededLimit {
  kind: 'service' | 'space' | 'event';
  id: number;
  name: string;
  image_url: string | null;
  image_thumbnail_url: string | null;
  current: number;
  capacity: number | null;
  minimum: number | null;
  reason: 'above_maximum' | 'below_minimum';
}

/**
 * `current/capacity` (e.g. `6/2`), the issue's format. A Family Only service
 * missing only its minimum has no maximum, so the minimum it misses stands in.
 */
export function limitCountLabel(l: Pick<ExceededLimit, 'current' | 'capacity' | 'minimum' | 'reason'>): string {
  const bound = l.reason === 'below_minimum' && l.capacity == null ? l.minimum : l.capacity;
  return `${l.current}/${bound ?? '–'}`;
}

/** The image a limit's clickable thumbnail shows, and the one it opens. */
export function limitImages(l: Pick<ExceededLimit, 'image_url' | 'image_thumbnail_url'>): { thumb: string | null; full: string | null } {
  const full = l.image_url || l.image_thumbnail_url || null;
  return { thumb: l.image_thumbnail_url || l.image_url || null, full };
}

/** Refusals that name the member who stopped the save (the save wrote nothing). */
export const MEMBER_REFUSAL_CODES = [
  'professional_service_required', 'no_available_balance', 'participant_not_in_family',
  'already_booked', 'group_requires_places', 'member_not_found',
] as const;

export type ParticipantSaveRefusal =
  /** Outside a capacity: ask Save / Continue editing, one bullet per limit. */
  | { kind: 'capacity'; limits: ExceededLimit[] }
  /** A member stopped the whole save; nothing was booked. */
  | { kind: 'member'; code: string; memberIds: number[]; memberName: string | null; message: string | null }
  | { kind: 'error'; code: string | null; message: string | null };

function toLimit(raw: any): ExceededLimit | null {
  const kind = raw?.kind;
  if (kind !== 'service' && kind !== 'space' && kind !== 'event') return null;
  const current = Number(raw?.current);
  if (!Number.isFinite(current)) return null;
  const num = (v: unknown) => (v == null || !Number.isFinite(Number(v)) ? null : Number(v));
  return {
    kind,
    id: Number(raw?.id),
    name: String(raw?.name ?? ''),
    image_url: raw?.image_url || null,
    image_thumbnail_url: raw?.image_thumbnail_url || null,
    current,
    capacity: num(raw?.capacity),
    minimum: num(raw?.minimum),
    reason: raw?.reason === 'below_minimum' ? 'below_minimum' : 'above_maximum',
  };
}

export function classifyParticipantSaveRefusal(err: any): ParticipantSaveRefusal {
  const code = typeof err?.body?.code === 'string' ? err.body.code : null;
  const message = typeof err?.message === 'string' && err.message ? err.message : null;
  if (code === 'capacity_exceeded') {
    const limits = (Array.isArray(err?.body?.limits) ? err.body.limits : []).map(toLimit).filter(Boolean) as ExceededLimit[];
    if (limits.length > 0) return { kind: 'capacity', limits };
  }
  if (code && (MEMBER_REFUSAL_CODES as readonly string[]).includes(code)) {
    const ids = Array.isArray(err?.body?.member_ids) ? err.body.member_ids.map(Number).filter((n: number) => Number.isInteger(n) && n > 0) : [];
    const memberName = typeof err?.body?.member_name === 'string' && err.body.member_name ? err.body.member_name : null;
    return { kind: 'member', code, memberIds: ids, memberName, message };
  }
  return { kind: 'error', code, message };
}

/** A family member the Family Only step lists, with whether it can still be switched on. */
export interface FamilyCandidate {
  member_id: number;
  name: string;
  image_thumbnail_url: string | null;
  /** Already holds a place (or a queue place) on the event: shown, never selectable. */
  already_booked: boolean;
}

/**
 * The Family Only step's list: every member of the family (owner first, as the
 * API orders it), else just the member staff searched for when they belong to
 * no family. Members already on the event are listed but cannot be selected.
 */
export function familyCandidates(
  searched: { id: number; name: string },
  family: { members?: { member_id: number; name: string; image_thumbnail_url?: string | null }[] } | null | undefined,
  bookedMemberIds: Iterable<number>,
): FamilyCandidate[] {
  const booked = new Set(bookedMemberIds);
  const list = family?.members && family.members.length > 0
    ? family.members.map((m) => ({ member_id: Number(m.member_id), name: m.name, image_thumbnail_url: m.image_thumbnail_url ?? null }))
    : [{ member_id: searched.id, name: searched.name, image_thumbnail_url: null }];
  return list.map((m) => ({ ...m, already_booked: booked.has(m.member_id) }));
}

/**
 * The first member sent is the family's initiator (`booked_by_member_id`, stage
 * 1). It is the member staff searched for when they are selected, so the
 * initiator is the person staff started from; the rest keep the family's order.
 */
export function orderedFamilySelection(selected: Iterable<number>, searchedId: number, candidates: FamilyCandidate[]): number[] {
  const chosen = new Set(selected);
  const ordered = candidates.map((c) => c.member_id).filter((id) => chosen.has(id));
  if (!chosen.has(searchedId)) return ordered;
  return [searchedId, ...ordered.filter((id) => id !== searchedId)];
}

/**
 * Whether a member's wallet row for the service has a unit left to book. The
 * Open step adds only such members: stage 1 refuses a member without one, and a
 * balance is never overridden on this path.
 */
export function holdsAvailableUnit(
  wallet: { professional_service_id: number; available_items?: number | string | null }[] | null | undefined,
  serviceId: number,
): boolean {
  const row = (wallet ?? []).find((w) => Number(w.professional_service_id) === serviceId);
  return !!row && Number(row.available_items ?? 0) > 0;
}
