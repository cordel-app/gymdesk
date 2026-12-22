/**
 * #2182 — what the Member card's tab badges say. Pure: the API
 * (`GET /members/:id/tab-counts`) decides the counts, this only decides whether
 * and how one is drawn. Zero, absent or unusable means no badge, never `0`.
 */
export const MAX_BADGE_COUNT = 99;

export function tabBadgeText(count: unknown): string | null {
  const n = typeof count === 'number' ? count : Number.NaN;
  if (!Number.isFinite(n) || n <= 0) return null;
  const whole = Math.floor(n);
  return whole > MAX_BADGE_COUNT ? `${MAX_BADGE_COUNT}+` : String(whole);
}

/**
 * #4682 — which open Member cards to ask the badge counts for, and the key that
 * says when to ask again (a card opens or its tab changes). Without a gym the
 * API can only answer 401, so nothing is asked and the key is empty; the key
 * then changes when the gym arrives, which is what sends the request. The gym's
 * id is not part of the key: switching gym does not re-ask for the cards of the
 * previous one.
 */
export function tabCountsRequest(
  activeGymId: string | null,
  expandedMemberIds: Iterable<number>,
  memberTabs: Readonly<Record<number, string | undefined>>,
): { memberIds: number[]; key: string } {
  const memberIds = activeGymId ? [...expandedMemberIds] : [];
  return { memberIds, key: memberIds.map((id) => `${id}:${memberTabs[id] ?? ''}`).join(',') };
}
