/**
 * #3090 stage 5 — the Professional Services Schedule as a list of entries.
 *
 * An entry is one weekly slot identity (`SlotIdentity`: weekday, times, Activity,
 * Professional Service, center) and the family members whose stored weekly
 * pattern (`member_recurring_slots`, one row per member) holds it. There is no
 * entry table: the rows the grid and the nightly rolling window already read are
 * the schedule, so creating, editing and deleting an entry is adding, moving and
 * removing those rows, and booking still goes through `bookSelectedSlots()` →
 * `bookMemberOnSession()` (the owner's direction of 21 Nov: no second engine).
 *
 * Pure: grouping the rows into entries, judging the request body and the
 * `family_only` minimum. The I/O half is `api/member-schedule-entries.ts`.
 */
import { SlotIdentity, parseSlotIdentities, slotIdentityKey } from './personalTrainingSlots';

/** One `member_recurring_slots` row of the family, with the names the list shows. */
export interface ScheduleEntryRow extends SlotIdentity {
  selection_id: number;
  member_id: number;
  member_name: string;
  professional_service_name: string;
  activity_type_name: string;
  center_name: string | null;
}

export interface ScheduleEntry extends SlotIdentity {
  professional_service_name: string;
  activity_type_name: string;
  center_name: string | null;
  members: { member_id: number; name: string; selection_id: number }[];
}

/**
 * One entry per slot identity, its members alphabetical; entries ordered by
 * Professional Service, then weekday (ISO, Monday first), then start time.
 */
export function groupScheduleEntries(rows: ScheduleEntryRow[]): ScheduleEntry[] {
  const byKey = new Map<string, ScheduleEntry>();
  for (const r of rows) {
    const key = slotIdentityKey(r);
    let entry = byKey.get(key);
    if (!entry) {
      entry = {
        weekday: r.weekday,
        start_time: r.start_time,
        end_time: r.end_time,
        activity_type_id: r.activity_type_id,
        professional_service_id: r.professional_service_id,
        center_id: r.center_id,
        professional_service_name: r.professional_service_name,
        activity_type_name: r.activity_type_name,
        center_name: r.center_name,
        members: [],
      };
      byKey.set(key, entry);
    }
    if (!entry.members.some((m) => m.member_id === r.member_id)) {
      entry.members.push({ member_id: r.member_id, name: r.member_name, selection_id: r.selection_id });
    }
  }
  const entries = Array.from(byKey.values());
  for (const e of entries) {
    e.members.sort((a, b) => a.name.localeCompare(b.name) || a.member_id - b.member_id);
  }
  return entries.sort((a, b) =>
    a.professional_service_name.localeCompare(b.professional_service_name)
    || a.professional_service_id - b.professional_service_id
    || a.weekday - b.weekday
    || a.start_time.localeCompare(b.start_time)
    || a.end_time.localeCompare(b.end_time)
    || slotIdentityKey(a).localeCompare(slotIdentityKey(b)));
}

/** One slot identity from a request field, through the grid's own parser. */
export function parseOneSlot(raw: unknown, field: string): { slot: SlotIdentity } | { error: string } {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { error: `${field} must be an object` };
  }
  const parsed = parseSlotIdentities([raw]);
  if ('error' in parsed) return { error: parsed.error.replace('slots[0]', field) };
  return { slot: parsed.slots[0] };
}

/** #3090 stage 9: the most weekly slots one request may add. */
export const MAX_ENTRY_SLOTS = 50;

/**
 * #3090 stage 9: the slots a new entry request carries — `slots` (a non-empty
 * list, each identity once) or the single `slot` of stages 5–8. Naming both, or
 * neither, is a 400.
 */
export function parseEntrySlots(slot: unknown, slots: unknown): { slots: SlotIdentity[] } | { error: string } {
  if (slots === undefined) {
    const one = parseOneSlot(slot, 'slot');
    return 'error' in one ? one : { slots: [one.slot] };
  }
  if (slot !== undefined) return { error: 'Send either slot or slots, not both' };
  if (!Array.isArray(slots) || slots.length === 0 || slots.length > MAX_ENTRY_SLOTS) {
    return { error: `slots must be a non-empty list of at most ${MAX_ENTRY_SLOTS} slots` };
  }
  const parsed = parseSlotIdentities(slots);
  if ('error' in parsed) return { error: parsed.error };
  const seen = new Set<string>();
  const unique: SlotIdentity[] = [];
  for (const s of parsed.slots) {
    const key = slotIdentityKey(s);
    if (!seen.has(key)) { seen.add(key); unique.push(s); }
  }
  return { slots: unique };
}

/**
 * The members an entry is for. Absent means the card's own member; otherwise a
 * non-empty list of positive integers (at most 20, the book-family limit), each
 * once. Family membership is the route's question.
 */
export function parseEntryMemberIds(raw: unknown, cardMemberId: number): { ids: number[] } | { error: string } {
  if (raw === undefined) return { ids: [cardMemberId] };
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 20
      || !raw.every((v) => Number.isInteger(v) && (v as number) > 0)) {
    return { error: 'member_ids must be a non-empty list of member ids' };
  }
  return { ids: Array.from(new Set(raw as number[])) };
}

/**
 * §3: a `family_only` service needs at least `min_participants` members on the
 * entry. Any other service takes any number (each member is booked alone).
 */
export function belowFamilyMinimum(
  service: { booking_type: string | null | undefined; min_participants: number | null | undefined } | null,
  memberCount: number,
): number | null {
  if (!service || service.booking_type !== 'family_only') return null;
  const min = Math.max(1, Number(service.min_participants ?? 1));
  return memberCount < min ? min : null;
}

/**
 * #3090 stage 11: one regular source of a Professional Service the family holds —
 * a plan's Session Benefit line (`plan`, grouped by the assignment's anchor) or a
 * recurring Product line (`product`) — and one member it is for. "Regular" is the
 * Pre-booking rule's renewing kinds (`RENEWING_GRANT_KINDS`), never a second list.
 */
export interface RegularServiceSource {
  professional_service_id: number;
  kind: 'plan' | 'product';
  /** The plan assignment's anchor id, or the recurring line's id. */
  source_id: number;
  member_id: number;
}

/**
 * #3090 stage 11: the family members `+ Add Schedule Rule` ticks by default for
 * each Professional Service — every member of the first regular source providing
 * it: a plan before a Product, the first plan (lowest assignment id) when there
 * are several. A service with no regular source has no entry (the card's member).
 */
export function defaultRuleMemberIds(sources: RegularServiceSource[]): Map<number, number[]> {
  const rank = (s: RegularServiceSource) => (s.kind === 'plan' ? 0 : 1);
  const first = new Map<number, RegularServiceSource>();
  for (const s of sources) {
    const cur = first.get(s.professional_service_id);
    if (!cur || rank(s) < rank(cur) || (rank(s) === rank(cur) && s.source_id < cur.source_id)) {
      first.set(s.professional_service_id, s);
    }
  }
  const out = new Map<number, number[]>();
  for (const [serviceId, chosen] of first) {
    const ids = new Set<number>();
    for (const s of sources) {
      if (s.professional_service_id === serviceId && s.kind === chosen.kind && s.source_id === chosen.source_id) {
        ids.add(s.member_id);
      }
    }
    out.set(serviceId, [...ids].sort((a, b) => a - b));
  }
  return out;
}
