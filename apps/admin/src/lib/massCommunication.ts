/**
 * #3562: the Admin half of Send Mass Communication — the selection's request shape,
 * the confirmation's scope bullets and the send key. Decides no audience: the API
 * resolves (and re-resolves at send time) who the selection reaches.
 */
export interface MassScopeSelection {
  all_members: boolean;
  all_centers: boolean;
  online: boolean;
  center_ids: number[];
}

export const EMPTY_MASS_SELECTION: MassScopeSelection = { all_members: false, all_centers: false, online: false, center_ids: [] };

export function hasAnyScope(s: MassScopeSelection): boolean {
  return s.all_members || s.all_centers || s.online || s.center_ids.length > 0;
}

export function toggleCenter(s: MassScopeSelection, id: number): MassScopeSelection {
  const ids = s.center_ids.includes(id) ? s.center_ids.filter((c) => c !== id) : [...s.center_ids, id];
  return { ...s, center_ids: ids.sort((a, b) => a - b) };
}

/** A stable key for the selection, so a count answered for an older one is never shown as current. */
export function selectionKey(s: MassScopeSelection): string {
  return JSON.stringify([s.all_members, s.all_centers, s.online, [...s.center_ids].sort((a, b) => a - b)]);
}

export type ScopeBullet = { key: 'all_members' | 'all_centers' | 'online' } | { key: 'center'; name: string };

/** The confirmation's bullets, one per selected scope, in the modal's own order. */
export function scopeBullets(s: MassScopeSelection, centers: { id: number; name: string }[]): ScopeBullet[] {
  const out: ScopeBullet[] = [];
  if (s.all_members) out.push({ key: 'all_members' });
  if (s.all_centers) out.push({ key: 'all_centers' });
  if (s.online) out.push({ key: 'online' });
  for (const c of centers) if (s.center_ids.includes(c.id)) out.push({ key: 'center', name: c.name });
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
    && args.count != null && args.count > 0
    && args.countFor === selectionKey(args.selection)
    && args.title.trim() !== '' && args.message.trim() !== '';
}
