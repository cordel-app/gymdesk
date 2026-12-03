import { belowFamilyMinimum } from './scheduleEntries';
import { slotIdentityKey, type SlotDate, type WeeklySlot, type WeeklySlotDay } from './personalTrainingSlots';

/**
 * #3895 stage 3 — the Search of `+ Add Schedule Rule`: which weekly slots of one
 * Professional Service a group of family members could take together. Pure: the
 * route (`member-schedule-entries.ts`) projects each member through
 * `loadProjection()` and hands the days here.
 *
 * A slot qualifies when every selected member is offered it (the projection's
 * own eligibility, per member) and MORE than half of its expected dates in the
 * window are free for the whole group: every member can book the date
 * (`available`) and the service has a free place for each of them
 * (`SlotDate.free_places`, null = unlimited). Exactly 50 % does not qualify —
 * the threshold `+ Add Schedule Rule` has used since #3090 stage 10.
 */
export const RULE_SEARCH_MIN_FREE_PERCENT = 50;

/**
 * Whether the selected members satisfy the service's participant requirement:
 * at least one member, and a `family_only` service's minimum
 * (`belowFamilyMinimum()`, the rule the Save already applies). The Admin's
 * Search button mirrors it; the route answers 400 when it fails.
 */
export function participantRequirementMet(
  service: { booking_type: string | null | undefined; min_participants: number | null | undefined } | null,
  memberCount: number,
): boolean {
  return memberCount > 0 && belowFamilyMinimum(service, memberCount) === null;
}

export interface RuleSearchSlot extends Omit<WeeklySlot, 'selected' | 'dates'> {
  /** Dates free for the whole group, over `occurrence_count`. */
  available_count: number;
}

export interface RuleSearchResult {
  /** Seven days, Monday (1) to Sunday (7); a day with no qualifying slot is empty. */
  days: { weekday: number; slots: RuleSearchSlot[] }[];
  /** Whether any slot of the service was offered to every member before the threshold. */
  offered: boolean;
}

function freeForGroup(dates: SlotDate[], memberCount: number): boolean {
  if (dates.some((d) => d.status !== 'available')) return false;
  return dates.every((d) => d.free_places == null || d.free_places >= memberCount);
}

/**
 * Intersects the members' projections for `serviceId` and keeps the slots free
 * for the group on more than half of their expected dates. `memberDays` holds one
 * projection per selected member, in any order.
 */
export function searchRuleSlots(memberDays: WeeklySlotDay[][], serviceId: number): RuleSearchResult {
  const memberCount = memberDays.length;
  const perMember = memberDays.map((days) => {
    const byKey = new Map<string, WeeklySlot>();
    for (const day of days) {
      for (const slot of day.slots) {
        if (Number(slot.professional_service_id) === serviceId) byKey.set(slotIdentityKey(slot), slot);
      }
    }
    return byKey;
  });

  const result: RuleSearchResult = {
    days: Array.from({ length: 7 }, (_, i) => ({ weekday: i + 1, slots: [] })),
    offered: false,
  };
  if (memberCount === 0) return result;

  for (const [key, slot] of perMember[0]) {
    const all = perMember.map((m) => m.get(key));
    if (all.some((s) => s === undefined)) continue;
    result.offered = true;
    const expected = slot.dates.length;
    let free = 0;
    for (let i = 0; i < expected; i++) {
      const date = slot.dates[i].date;
      const sameDate = all.map((s) => s!.dates.find((d) => d.date === date)).filter((d): d is SlotDate => d !== undefined);
      if (sameDate.length === memberCount && freeForGroup(sameDate, memberCount)) free += 1;
    }
    if (expected === 0 || free * 100 <= RULE_SEARCH_MIN_FREE_PERCENT * expected) continue;
    const { dates: _dates, selected: _selected, ...identity } = slot;
    result.days[slot.weekday - 1].slots.push({
      ...identity,
      occurrence_count: expected,
      available_count: free,
      fully_available: free === expected,
      availability_percent: Math.floor((free * 100) / expected),
    });
  }
  for (const day of result.days) {
    day.slots.sort((a, b) => a.start_time.localeCompare(b.start_time) || a.end_time.localeCompare(b.end_time)
      || a.activity_type_name.localeCompare(b.activity_type_name) || (a.center_name ?? '').localeCompare(b.center_name ?? ''));
  }
  return result;
}
