/**
 * #3562: the Admin half of Send Mass Communication — the selection's request shape,
 * the confirmation's scope bullets and the send key. Decides no audience: the API
 * resolves (and re-resolves at send time) who the selection reaches.
 *
 * #3619: the picker's choices are mutually exclusive where they overlap. All members
 * disables every other choice; All centers and Specific centers uncheck each other;
 * Online combines with either center choice. `specific_centers` is the picker's own
 * flag and never reaches the API, which receives `center_ids` only while it is checked.
 */
export interface MassScopeSelection {
  all_members: boolean;
  all_centers: boolean;
  specific_centers: boolean;
  online: boolean;
  center_ids: number[];
}

/** What the API is sent: the selection with every disabled choice dropped. */
export interface MassScopes {
  all_members: boolean;
  all_centers: boolean;
  online: boolean;
  center_ids: number[];
}

export const EMPTY_MASS_SELECTION: MassScopeSelection = {
  all_members: false, all_centers: false, specific_centers: false, online: false, center_ids: [],
};

export function toggleAllMembers(s: MassScopeSelection): MassScopeSelection {
  return { ...s, all_members: !s.all_members };
}

/** Checking All centers unchecks Specific centers and clears its centers. */
export function toggleAllCenters(s: MassScopeSelection): MassScopeSelection {
  return s.all_centers
    ? { ...s, all_centers: false }
    : { ...s, all_centers: true, specific_centers: false, center_ids: [] };
}

/** Checking Specific centers unchecks All centers; unchecking it clears its centers. */
export function toggleSpecificCenters(s: MassScopeSelection): MassScopeSelection {
  return s.specific_centers
    ? { ...s, specific_centers: false, center_ids: [] }
    : { ...s, specific_centers: true, all_centers: false };
}

export function toggleOnline(s: MassScopeSelection): MassScopeSelection {
  return { ...s, online: !s.online };
}

export function toggleCenter(s: MassScopeSelection, id: number): MassScopeSelection {
  const ids = s.center_ids.includes(id) ? s.center_ids.filter((c) => c !== id) : [...s.center_ids, id];
  return { ...s, center_ids: ids.sort((a, b) => a - b) };
}

/** Which controls are disabled: every one under All members, a center unless Specific centers is checked. */
export function disabledControls(s: MassScopeSelection): { others: boolean; centers: boolean } {
  return { others: s.all_members, centers: s.all_members || !s.specific_centers };
}

export function toRequestScopes(s: MassScopeSelection): MassScopes {
  if (s.all_members) return { all_members: true, all_centers: false, online: false, center_ids: [] };
  return {
    all_members: false,
    all_centers: s.all_centers,
    online: s.online,
    center_ids: s.specific_centers ? [...s.center_ids].sort((a, b) => a - b) : [],
  };
}

/** Specific centers checked with no center chosen: the selection cannot be sent. */
export function missingSpecificCenter(s: MassScopeSelection): boolean {
  return !s.all_members && s.specific_centers && s.center_ids.length === 0;
}

export function hasAnyScope(s: MassScopeSelection): boolean {
  const r = toRequestScopes(s);
  return r.all_members || r.all_centers || r.online || r.center_ids.length > 0;
}

/** A stable key for the selection, so a count answered for an older one is never shown as current. */
export function selectionKey(s: MassScopeSelection): string {
  const r = toRequestScopes(s);
  return JSON.stringify([r.all_members, r.all_centers, r.online, r.center_ids]);
}

export type ScopeBullet = { key: 'all_members' | 'all_centers' | 'online' } | { key: 'center'; name: string };

/** The confirmation's bullets, one per selected scope, in the modal's own order. */
export function scopeBullets(s: MassScopeSelection, centers: { id: number; name: string }[]): ScopeBullet[] {
  const r = toRequestScopes(s);
  const out: ScopeBullet[] = [];
  if (r.all_members) out.push({ key: 'all_members' });
  if (r.all_centers) out.push({ key: 'all_centers' });
  if (r.online) out.push({ key: 'online' });
  for (const c of centers) if (r.center_ids.includes(c.id)) out.push({ key: 'center', name: c.name });
  return out;
}

/** One key per compose, reused by every retry of that send so the API writes it once. */
export function newSendKey(): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (c?.randomUUID) return c.randomUUID().replace(/-/g, '');
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;
}

/** Sending needs a scope, a known and current non-zero count, and a subject and message. */
export function canSend(args: {
  selection: MassScopeSelection; count: number | null; countFor: string | null; title: string; message: string;
}): boolean {
  return hasAnyScope(args.selection)
    && !missingSpecificCenter(args.selection)
    && args.count != null && args.count > 0
    && args.countFor === selectionKey(args.selection)
    && args.title.trim() !== '' && args.message.trim() !== '';
}
