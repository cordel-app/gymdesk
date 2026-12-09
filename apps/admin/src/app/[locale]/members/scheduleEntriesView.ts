// #3090 stage 5 — pure rules for the Professional Services Schedule entries list.
// The API (`/members/:memberId/personal-training-slots/entries`) judges everything
// (family membership, the family_only minimum, whether a slot is offered); this
// only lists the slots an entry may take, keys them and builds the request bodies.

export interface EntrySlotIdentity {
  weekday: number;
  start_time: string;
  end_time: string;
  activity_type_id: number;
  professional_service_id: number;
  center_id: number | null;
}

export interface OfferedSlot extends EntrySlotIdentity {
  professional_service_name: string;
  activity_type_name: string;
  center_name: string | null;
}

export interface ScheduleEntry extends OfferedSlot {
  members: { member_id: number; name: string; selection_id: number }[];
}

/** The identity the API keys a slot on, as a string. */
export function entrySlotKey(s: EntrySlotIdentity): string {
  return [s.weekday, s.start_time, s.end_time, s.activity_type_id, s.professional_service_id, s.center_id ?? ''].join('|');
}

/** Only the identity fields, so a body never carries the grid's extra columns. */
export function entryIdentity(s: EntrySlotIdentity): EntrySlotIdentity {
  return {
    weekday: s.weekday, start_time: s.start_time, end_time: s.end_time,
    activity_type_id: s.activity_type_id, professional_service_id: s.professional_service_id,
    center_id: s.center_id ?? null,
  };
}

/**
 * The slots an entry may be set to: every slot the grid offers the card's member,
 * weekday then time. An entry's current slot is kept in the list even when the
 * grid no longer offers it, so the edit form still reads it.
 */
export function entrySlotOptions(days: { slots: OfferedSlot[] }[], current?: OfferedSlot | null): OfferedSlot[] {
  const seen = new Set<string>();
  const out: OfferedSlot[] = [];
  for (const d of days) for (const s of d.slots) {
    const key = entrySlotKey(s);
    if (!seen.has(key)) { seen.add(key); out.push(s); }
  }
  if (current && !seen.has(entrySlotKey(current))) out.push(current);
  return out.sort((a, b) => a.weekday - b.weekday || a.start_time.localeCompare(b.start_time)
    || a.professional_service_name.localeCompare(b.professional_service_name));
}

/** A Professional Service an entry may be for. */
export interface EntryServiceOption {
  professional_service_id: number;
  name: string;
}

/**
 * #3090 stage 7: the Professional Services the entry flow offers before any slot
 * is looked at — the ones the API reports the member holds, plus any a slot of
 * the grid offers (and the edited entry's own), each once, by name. Choosing one
 * is what narrows the slots; `+ Add schedule entry` never waits on it.
 */
export function entryServiceOptions(
  services: { professional_service_id: number; name: string }[],
  days: { slots: OfferedSlot[] }[],
  current?: OfferedSlot | null,
): EntryServiceOption[] {
  const byId = new Map<number, string>();
  for (const s of services) if (!byId.has(s.professional_service_id)) byId.set(s.professional_service_id, s.name);
  for (const d of days) for (const s of d.slots) {
    if (!byId.has(s.professional_service_id)) byId.set(s.professional_service_id, s.professional_service_name);
  }
  if (current && !byId.has(current.professional_service_id)) {
    byId.set(current.professional_service_id, current.professional_service_name);
  }
  return [...byId].map(([professional_service_id, name]) => ({ professional_service_id, name }))
    .sort((a, b) => a.name.localeCompare(b.name) || a.professional_service_id - b.professional_service_id);
}

/**
 * #3090 stage 7: the slots an entry for one Professional Service may take — the
 * grid's eligible slots offering that service (the edited entry's own kept when
 * it is that service). No service chosen yet: none, since eligibility is only
 * judged once the service is known. An empty answer is the flow's cue to say
 * which Activity schedule is missing.
 */
export function entrySlotOptionsForService(
  days: { slots: OfferedSlot[] }[],
  serviceId: number | null,
  current?: OfferedSlot | null,
): OfferedSlot[] {
  if (serviceId === null) return [];
  const own = current && current.professional_service_id === serviceId ? current : null;
  return entrySlotOptions(days, own).filter((s) => s.professional_service_id === serviceId);
}

/** The service a new entry starts with: the only one offered, else none (staff choose). */
export function initialEntryService(options: EntryServiceOption[]): number | null {
  return options.length === 1 ? options[0].professional_service_id : null;
}

/** The slot a draft points at after its service changes: the service's first slot, else none. */
export function firstSlotKeyFor(days: { slots: OfferedSlot[] }[], serviceId: number | null): string {
  const first = entrySlotOptionsForService(days, serviceId)[0];
  return first ? entrySlotKey(first) : '';
}

export interface EntryServiceGroup {
  professional_service_id: number;
  name: string;
  entries: ScheduleEntry[];
}

/**
 * #3090 stage 7: the entries under their parent Professional Service, services by
 * name, each service's entries in the API's order.
 */
export function groupEntriesByService(entries: ScheduleEntry[]): EntryServiceGroup[] {
  const groups = new Map<number, EntryServiceGroup>();
  for (const e of entries) {
    let g = groups.get(e.professional_service_id);
    if (!g) {
      g = { professional_service_id: e.professional_service_id, name: e.professional_service_name, entries: [] };
      groups.set(e.professional_service_id, g);
    }
    g.entries.push(e);
  }
  return [...groups.values()]
    .sort((a, b) => a.name.localeCompare(b.name) || a.professional_service_id - b.professional_service_id);
}

/** The members a new entry starts with: the card's member. */
export function initialEntryMembers(memberId: number): number[] {
  return [memberId];
}

/** Toggling one member of the draft; the list keeps its order and each id once. */
export function toggleEntryMember(selected: number[], memberId: number): number[] {
  return selected.includes(memberId) ? selected.filter((id) => id !== memberId) : [...selected, memberId];
}

export function createEntryBody(slot: EntrySlotIdentity, memberIds: number[]) {
  return { slot: entryIdentity(slot), member_ids: memberIds };
}

export function updateEntryBody(
  previous: EntrySlotIdentity, slot: EntrySlotIdentity, memberIds: number[], confirmShortfall = false,
) {
  return {
    previous_slot: entryIdentity(previous), slot: entryIdentity(slot), member_ids: memberIds,
    ...(confirmShortfall ? { confirm_balance_shortfall: true } : {}),
  };
}

export function deleteEntryBody(slot: EntrySlotIdentity) {
  return { slot: entryIdentity(slot) };
}

/** The locale key (under `members`) for a refusal the API words with a code. */
export function entryErrorKey(code: string | undefined): string | null {
  switch (code) {
    case 'participants_below_minimum': return 'pt_entries_error_minimum';
    case 'slot_not_available': return 'pt_entries_error_slot';
    case 'member_not_in_family': return 'pt_entries_error_family';
    // #4137: no available balance on the slot's service, from any source.
    case 'no_available_balance': return 'pt_entries_error_no_balance';
    default: return null;
  }
}

/** A Professional Service as the wallet reports it (`/professional-services/wallet`). */
export interface ScheduleServiceSource {
  professional_service_id: number;
  name: string;
  image_thumbnail_url?: string | null;
  image_url?: string | null;
  display_description?: string | null;
}

export type ScheduleServiceStatus = 'active' | 'none';

export interface ScheduleServiceRow {
  professional_service_id: number;
  name: string;
  image_thumbnail_url: string | null;
  image_url: string | null;
  entries: ScheduleEntry[];
  /** `active` while the service has at least one schedule entry, else `none`. */
  status: ScheduleServiceStatus;
}

/**
 * #3090 stage 8: the Professional Services Schedule section's rows — one per
 * Professional Service, in the order the Balance section lists them (the
 * wallet's), then any service only a schedule entry names (by name). Each row
 * carries its entries and is `active` when it has one, `none` otherwise.
 */
export function scheduleServiceRows(
  services: ScheduleServiceSource[],
  entries: ScheduleEntry[],
): ScheduleServiceRow[] {
  const groups = new Map(groupEntriesByService(entries).map((g) => [g.professional_service_id, g]));
  const rows: ScheduleServiceRow[] = [];
  const seen = new Set<number>();
  const push = (id: number, name: string, thumb: string | null, image: string | null, list: ScheduleEntry[]) => {
    seen.add(id);
    rows.push({
      professional_service_id: id, name, image_thumbnail_url: thumb, image_url: image,
      entries: list, status: list.length > 0 ? 'active' : 'none',
    });
  };
  for (const s of services) {
    if (seen.has(s.professional_service_id)) continue;
    push(s.professional_service_id, s.name, s.image_thumbnail_url ?? null, s.image_url ?? null,
      groups.get(s.professional_service_id)?.entries ?? []);
  }
  for (const g of groups.values()) {
    if (!seen.has(g.professional_service_id)) push(g.professional_service_id, g.name, null, null, g.entries);
  }
  return rows;
}

/** How many weekly slots a row's summary names before it says `+N`. */
export const SCHEDULE_SUMMARY_LIMIT = 3;

/**
 * #3090 stage 8: the slots a row's one-line summary names — the entries' weekly
 * slots, Monday first then by time, each once (several entries never share a
 * slot), at most `SCHEDULE_SUMMARY_LIMIT`, with how many more there are.
 */
export function scheduleSummarySlots(entries: ScheduleEntry[]): {
  slots: { weekday: number; start_time: string; end_time: string }[];
  more: number;
} {
  const sorted = [...entries].sort((a, b) => a.weekday - b.weekday || a.start_time.localeCompare(b.start_time));
  return {
    slots: sorted.slice(0, SCHEDULE_SUMMARY_LIMIT)
      .map((e) => ({ weekday: e.weekday, start_time: e.start_time, end_time: e.end_time })),
    more: Math.max(0, sorted.length - SCHEDULE_SUMMARY_LIMIT),
  };
}

/* ── #3090 stage 9: + Add Schedule Rule's weekly availability table ────────── */

/** A slot as the grid reports it, with its availability over the window. */
export interface AvailabilitySlot extends OfferedSlot {
  /** The API's `available_count / occurrence_count`, rounded down (100 = every date free). */
  availability_percent?: number;
  available_count?: number;
  occurrence_count?: number;
}

export interface AvailabilityColumn {
  /** ISO weekday, 1=Monday … 7=Sunday (the grid's numbering). */
  weekday: number;
  slots: AvailabilitySlot[];
}

/**
 * The weekly table for one Professional Service: Monday to Sunday, each column
 * the slots the grid offers that service on that weekday, by start then end time.
 * A weekday with nothing offered is still a column (it reads `—`).
 */
export function weeklyAvailabilityColumns(
  days: { weekday: number; slots: AvailabilitySlot[] }[],
  serviceId: number,
): AvailabilityColumn[] {
  const byDay = new Map<number, AvailabilitySlot[]>();
  for (let wd = 1; wd <= 7; wd++) byDay.set(wd, []);
  const seen = new Set<string>();
  for (const d of days) for (const s of d.slots) {
    if (s.professional_service_id !== serviceId) continue;
    const key = entrySlotKey(s);
    if (seen.has(key)) continue;
    seen.add(key);
    byDay.get(s.weekday)?.push(s);
  }
  return [...byDay.entries()].map(([weekday, slots]) => ({
    weekday,
    slots: slots.sort((a, b) => a.start_time.localeCompare(b.start_time) || a.end_time.localeCompare(b.end_time)
      || a.activity_type_name.localeCompare(b.activity_type_name)),
  }));
}

/** The percentage a slot is shown with: the API's, never recomputed here. */
export function slotAvailabilityPercent(slot: AvailabilitySlot): number {
  return typeof slot.availability_percent === 'number' ? slot.availability_percent : 0;
}

/**
 * #3090 stage 10: + Add Schedule Rule shows a slot only while it is free on
 * MORE than this share of its expected dates in the window (exactly 50 % is
 * hidden). The member's own recurring-booking grid is not filtered by it.
 */
export const RULE_SLOT_MIN_AVAILABILITY_PERCENT = 50;

/**
 * Whether the rule table shows a slot: judged on the API's own counts when it
 * reports them (so 101 free of 200 is shown though its rounded-down percentage
 * reads 50), else on its percentage.
 */
export function isRuleSlotShown(slot: AvailabilitySlot): boolean {
  const { available_count: available, occurrence_count: expected } = slot;
  if (typeof available === 'number' && typeof expected === 'number') {
    return expected > 0 && available * 100 > RULE_SLOT_MIN_AVAILABILITY_PERCENT * expected;
  }
  return slotAvailabilityPercent(slot) > RULE_SLOT_MIN_AVAILABILITY_PERCENT;
}

/**
 * The rule table's columns: `weeklyAvailabilityColumns()` with only the slots
 * `isRuleSlotShown()` keeps, and whether the service offered any slot at all
 * before the threshold (so an empty table can say why).
 */
export function ruleAvailabilityColumns(
  days: { weekday: number; slots: AvailabilitySlot[] }[],
  serviceId: number,
): { columns: AvailabilityColumn[]; offered: boolean } {
  const all = weeklyAvailabilityColumns(days, serviceId);
  return {
    columns: all.map((c) => ({ weekday: c.weekday, slots: c.slots.filter(isRuleSlotShown) })),
    offered: all.some((c) => c.slots.length > 0),
  };
}

export type AvailabilityTone = 'high' | 'medium' | 'low';

/** 80–100 % green, 60–79 % yellow, below 60 % gray (the 22:18Z comment). */
export function availabilityTone(percent: number): AvailabilityTone {
  if (percent >= 80) return 'high';
  if (percent >= 60) return 'medium';
  return 'low';
}

/** The `StatusBadge` status each tone wears — existing tones, no new colour. */
export function availabilityBadgeStatus(tone: AvailabilityTone): string {
  return tone === 'high' ? 'active' : tone === 'medium' ? 'pending' : 'inactive';
}

/**
 * What the confirmation lists: the selected slots by weekday (Monday first),
 * each weekday's times in order, and how many classes a week they make.
 */
export function scheduleRuleConfirmation(selected: AvailabilitySlot[]): {
  days: { weekday: number; times: string[] }[];
  perWeek: number;
} {
  const byDay = new Map<number, AvailabilitySlot[]>();
  const seen = new Set<string>();
  for (const s of selected) {
    const key = entrySlotKey(s);
    if (seen.has(key)) continue;
    seen.add(key);
    byDay.set(s.weekday, [...(byDay.get(s.weekday) ?? []), s]);
  }
  const days = [...byDay.entries()].sort(([a], [b]) => a - b).map(([weekday, slots]) => ({
    weekday,
    times: slots.sort((a, b) => a.start_time.localeCompare(b.start_time) || a.end_time.localeCompare(b.end_time))
      .map((s) => `${s.start_time}–${s.end_time}`),
  }));
  return { days, perWeek: seen.size };
}

/** Toggling one slot of the table's selection, keyed by identity. */
export function toggleRuleSlot(selected: string[], slot: EntrySlotIdentity): string[] {
  const key = entrySlotKey(slot);
  return selected.includes(key) ? selected.filter((k) => k !== key) : [...selected, key];
}

/** The body of `POST …/entries` for several slots at once. */
export function createEntriesBody(slots: EntrySlotIdentity[], memberIds: number[], confirmShortfall = false) {
  return {
    slots: slots.map(entryIdentity), member_ids: memberIds,
    ...(confirmShortfall ? { confirm_balance_shortfall: true } : {}),
  };
}

/* ── #3895 stage 4: the save-time balance warning ─────────────────────────── */

/** One member the API says lacks balance for the next seven days' bookings. */
export interface BalanceShortfall {
  member_id: number;
  member_name: string | null;
  professional_service_id: number;
  professional_service_name: string | null;
  needed: number;
  available: number;
  shortfall: number;
}

/**
 * The shortfalls of a `409 balance_shortfall`, recognised by shape (status, code
 * and a usable list), or null for any other failure — which stays an error line.
 * The API decides the shortfall; this only reads it.
 */
export function balanceShortfallsOf(err: unknown): BalanceShortfall[] | null {
  const e = err as { status?: number; body?: { code?: string; shortfalls?: unknown } } | null;
  if (!e || e.status !== 409 || e.body?.code !== 'balance_shortfall') return null;
  const list = e.body.shortfalls;
  if (!Array.isArray(list) || list.length === 0) return null;
  const rows = list.filter((r): r is BalanceShortfall =>
    !!r && typeof r === 'object' && Number.isInteger((r as BalanceShortfall).member_id)
    && typeof (r as BalanceShortfall).shortfall === 'number');
  return rows.length > 0 ? rows : null;
}

/* ── #3090 stage 11 ───────────────────────────────────────────────────────── */

/**
 * The members a new rule starts with: the API's `default_member_ids` for the
 * service (every member of the first plan regularly providing it), kept to the
 * family the selector lists, in its order; the card's member when none is left.
 */
export function initialRuleMembers(
  services: { professional_service_id: number; default_member_ids?: number[] }[],
  serviceId: number,
  people: { member_id: number }[],
  memberId: number,
): number[] {
  const defaults = services.find((s) => s.professional_service_id === serviceId)?.default_member_ids ?? [];
  const picked = people.map((p) => p.member_id).filter((id) => defaults.includes(id));
  return picked.length > 0 ? picked : initialEntryMembers(memberId);
}

/**
 * The rule table's body rows: row `i` holds each weekday column's `i`-th slot
 * (null where that weekday has fewer), so the weekdays head the table and their
 * slots run down below them.
 */
export function weeklyTableRows(columns: AvailabilityColumn[]): (AvailabilitySlot | null)[][] {
  const depth = Math.max(0, ...columns.map((c) => c.slots.length));
  return Array.from({ length: depth }, (_, i) => columns.map((c) => c.slots[i] ?? null));
}

/**
 * #3895 stage 3: a Professional Service's participant requirement, as the
 * personal-training-slots GET reports it.
 */
export interface ParticipantRequirement {
  booking_type?: string | null;
  min_participants?: number | null;
}

/**
 * Whether `+ Add Schedule Rule`'s Search may run: at least one member, and a
 * `family_only` service's minimum. Mirrors the API's `participantRequirementMet()`
 * (`domain/scheduleRuleSearch.ts`), which refuses the search otherwise.
 */
export function ruleSearchEnabled(service: ParticipantRequirement | null | undefined, memberCount: number): boolean {
  if (memberCount <= 0) return false;
  if (!service || service.booking_type !== 'family_only') return true;
  return memberCount >= Math.max(1, Number(service.min_participants ?? 1));
}

/** The body of `POST …/entries/search`. */
export function ruleSearchBody(serviceId: number, memberIds: number[]) {
  return { professional_service_id: serviceId, member_ids: memberIds };
}

/** The search's answer: seven weekday columns (Monday first) of qualifying slots. */
export interface RuleSearchResult {
  days: AvailabilityColumn[];
  /** Whether any slot of the service was offered to every member before the threshold. */
  offered: boolean;
}

/**
 * The seven columns the picker draws, Monday to Sunday, whatever the API sent
 * (a missing weekday is an empty column, which reads `None`).
 */
export function ruleSearchColumns(result: RuleSearchResult | null): AvailabilityColumn[] {
  return Array.from({ length: 7 }, (_, i) => ({
    weekday: i + 1,
    slots: result?.days.find((d) => d.weekday === i + 1)?.slots ?? [],
  }));
}
