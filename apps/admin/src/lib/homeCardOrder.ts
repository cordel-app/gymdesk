/**
 * #4279 — the order of Home's rearrangeable cards. Pure: which cards exist,
 * their default order, how a stored order is read back and how a drag over the
 * visible cards becomes the stored order again. The page persists it per user
 * and gym in `localStorage` (a per-viewer convenience: no API, no column), so
 * a missing or unreadable value is simply the default order.
 */

export const HOME_CARD_KEYS = [
  'tasks',
  'pending_payments',
  'unpaid_mandatory',
  'classes',
  'merchandise',
  'latest_members',
] as const;

export type HomeCardKey = (typeof HOME_CARD_KEYS)[number];

/**
 * The default order: the attention cards first, then Today's classes,
 * Merchandise and Latest members, so on the three-column desktop grid
 * Merchandise sits between the other two rather than on a row of its own.
 */
export const DEFAULT_HOME_CARD_ORDER: readonly HomeCardKey[] = HOME_CARD_KEYS;

export function isHomeCardKey(v: unknown): v is HomeCardKey {
  return typeof v === 'string' && (HOME_CARD_KEYS as readonly string[]).includes(v);
}

/** The numeric id `SortableItems` drags a card by (its index in `HOME_CARD_KEYS`). */
export function homeCardId(key: HomeCardKey): number {
  return HOME_CARD_KEYS.indexOf(key);
}

export function homeCardKeyOf(id: number): HomeCardKey | null {
  return HOME_CARD_KEYS[id] ?? null;
}

/**
 * A stored value read back as a complete order: unknown or repeated entries
 * are dropped, and a card the stored value does not name (a card added later)
 * keeps its default place relative to the cards before it.
 */
export function resolveHomeCardOrder(stored: unknown): HomeCardKey[] {
  const known: HomeCardKey[] = [];
  if (Array.isArray(stored)) {
    for (const v of stored) if (isHomeCardKey(v) && !known.includes(v)) known.push(v);
  }
  const order = [...known];
  DEFAULT_HOME_CARD_ORDER.forEach((key, i) => {
    if (order.includes(key)) return;
    // After the nearest earlier default card already placed, else at the start.
    const prev = DEFAULT_HOME_CARD_ORDER.slice(0, i).reverse().find((k) => order.includes(k));
    order.splice(prev ? order.indexOf(prev) + 1 : 0, 0, key);
  });
  return order;
}

/**
 * The full order after the visible cards were reordered: the visible cards take
 * the slots they held, in their new sequence, and a hidden card (one this role
 * cannot see) keeps its own slot.
 */
export function applyVisibleOrder(full: readonly HomeCardKey[], visibleNew: readonly HomeCardKey[]): HomeCardKey[] {
  const queue = [...visibleNew];
  return full.map((key) => (visibleNew.includes(key) ? (queue.shift() as HomeCardKey) : key));
}

/** The `localStorage` key: one order per signed-in user and gym. */
export function homeCardOrderStorageKey(userId: string, gymId: string | number): string {
  return `gd-home-card-order:${userId}:${gymId}`;
}

export function readHomeCardOrder(storageKey: string): HomeCardKey[] {
  try {
    const raw = window.localStorage.getItem(storageKey);
    return resolveHomeCardOrder(raw ? JSON.parse(raw) : null);
  } catch {
    return resolveHomeCardOrder(null);
  }
}

export function writeHomeCardOrder(storageKey: string, order: readonly HomeCardKey[]): void {
  try {
    window.localStorage.setItem(storageKey, JSON.stringify(order));
  } catch {
    /* storage unavailable: the order lasts for this page only */
  }
}
