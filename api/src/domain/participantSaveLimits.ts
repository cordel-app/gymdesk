/**
 * #4542 stage 1 — the capacity limits a staff Save of a Professional Services
 * selection is checked against, decided in one place. Pure: the SQL half is
 * `api/src/api/event-participant-save.ts`.
 *
 * Each limit is judged on the count the occurrence would hold **after** the save
 * (`current` = place-holding rows already there + the members being added):
 *   - the Professional Service: its own `max_capacity`, and, for a Family Only
 *     service, its `min_participants` too — "outside the Professional Service
 *     capacity" is below the minimum as well as above the maximum. The count is
 *     the rows that name the service.
 *   - the Space: its `capacity`. The count is every place-holding row of the
 *     occurrence, whatever service it names.
 *   - the event's own limit (its `capacity` override, else its Activity's
 *     `max_capacity`): the third term of `effectiveEventCapacity()`, reported
 *     so a save the booking gate would otherwise refuse as full is asked about too.
 * An unset limit (null, 0) is no limit and never exceeded. Each exceeded limit
 * is its own entry, in the order service → space → event.
 */

export type CapacityLimitKind = 'service' | 'space' | 'event';

export interface CapacityLimitSubject {
  id: number;
  name: string;
  image_url: string | null;
  image_thumbnail_url: string | null;
}

export interface ExceededLimit extends CapacityLimitSubject {
  kind: CapacityLimitKind;
  /** The count after the save. */
  current: number;
  /** The maximum (`current/capacity`, e.g. `6/2`). Null only for a service whose minimum alone is missed. */
  capacity: number | null;
  /** Set for a Family Only service whose minimum is not reached. */
  minimum: number | null;
  reason: 'above_maximum' | 'below_minimum';
}

export interface ParticipantSaveLimitInputs {
  adding: number;
  service: CapacityLimitSubject & {
    maxCapacity: number | null;
    minParticipants: number | null;
    familyOnly: boolean;
    /** Place-holding rows that already name the service on the occurrence. */
    occupied: number;
  };
  space: (CapacityLimitSubject & { capacity: number | null }) | null;
  event: CapacityLimitSubject & { capacity: number | null };
  /** Every place-holding row already on the occurrence. */
  eventOccupied: number;
}

const positive = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n > 0;

const subject = (s: CapacityLimitSubject): CapacityLimitSubject => ({
  id: s.id, name: s.name, image_url: s.image_url ?? null, image_thumbnail_url: s.image_thumbnail_url ?? null,
});

export function exceededParticipantLimits(i: ParticipantSaveLimitInputs): ExceededLimit[] {
  const out: ExceededLimit[] = [];
  const serviceCount = i.service.occupied + i.adding;
  const eventCount = i.eventOccupied + i.adding;
  const svcMax = positive(i.service.maxCapacity) ? i.service.maxCapacity : null;
  const svcMin = i.service.familyOnly && positive(i.service.minParticipants) ? i.service.minParticipants : null;
  if (svcMax !== null && serviceCount > svcMax) {
    out.push({ kind: 'service', ...subject(i.service), current: serviceCount, capacity: svcMax, minimum: svcMin, reason: 'above_maximum' });
  } else if (svcMin !== null && serviceCount < svcMin) {
    out.push({ kind: 'service', ...subject(i.service), current: serviceCount, capacity: svcMax, minimum: svcMin, reason: 'below_minimum' });
  }
  if (i.space && positive(i.space.capacity) && eventCount > i.space.capacity) {
    out.push({ kind: 'space', ...subject(i.space), current: eventCount, capacity: i.space.capacity, minimum: null, reason: 'above_maximum' });
  }
  if (positive(i.event.capacity) && eventCount > i.event.capacity) {
    out.push({ kind: 'event', ...subject(i.event), current: eventCount, capacity: i.event.capacity, minimum: null, reason: 'above_maximum' });
  }
  return out;
}

/** Whether any exceeded limit is a maximum — the one case the booking gate needs `force` for. */
export function exceedsAMaximum(limits: ExceededLimit[]): boolean {
  return limits.some((l) => l.reason === 'above_maximum');
}

export interface ParsedParticipantSave {
  eventId: number;
  serviceId: number;
  memberIds: number[];
  confirmOverCapacity: boolean;
}

/** The most members one Save may add: a family or a group, never a bulk import. */
export const MAX_PARTICIPANTS_PER_SAVE = 50;

const posInt = (v: unknown): number | null => {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  return typeof n === 'number' && Number.isInteger(n) && n > 0 ? n : null;
};

/** Validates the `POST /bookings/batch` body. Anything malformed is a 400; nothing is coerced past a numeric string. */
export function parseParticipantSave(body: any):
  { ok: true; value: ParsedParticipantSave } | { ok: false; error: string } {
  const eventId = posInt(body?.class_session_id);
  if (eventId === null) return { ok: false, error: 'class_session_id must be a positive integer' };
  const serviceId = posInt(body?.professional_service_id);
  if (serviceId === null) return { ok: false, error: 'professional_service_id is required: select the Professional Service first' };
  if (!Array.isArray(body?.member_ids) || body.member_ids.length === 0) {
    return { ok: false, error: 'member_ids must be a non-empty array' };
  }
  if (body.member_ids.length > MAX_PARTICIPANTS_PER_SAVE) {
    return { ok: false, error: `member_ids may name at most ${MAX_PARTICIPANTS_PER_SAVE} members` };
  }
  const memberIds: number[] = [];
  for (const raw of body.member_ids) {
    const id = posInt(raw);
    if (id === null) return { ok: false, error: 'member_ids must contain positive integers' };
    if (memberIds.includes(id)) return { ok: false, error: 'member_ids must not repeat a member' };
    memberIds.push(id);
  }
  const confirm = body?.confirm_over_capacity;
  if (confirm !== undefined && confirm !== null && typeof confirm !== 'boolean') {
    return { ok: false, error: 'confirm_over_capacity must be a boolean' };
  }
  return { ok: true, value: { eventId, serviceId, memberIds, confirmOverCapacity: confirm === true } };
}
