/**
 * #4069: the expanded Activity card reads its schedule rules and eligible
 * Professional Services from two per-activity caches that `load()` clears.
 * These pure rules decide what a card shows while a cache entry is missing and
 * which expanded cards must fetch their details again after a reload, so a
 * missing entry never reads as an empty collection.
 */

/** A cached collection: still being fetched, known to be empty, or holding rows. */
export type DetailCollectionState = 'loading' | 'empty' | 'filled';

/**
 * The state of one activity's cached collection. A missing entry is
 * `loading`: only a server response may say the collection is empty.
 */
export function detailCollectionState<T>(cache: ReadonlyMap<number, readonly T[]>, id: number): DetailCollectionState {
  const entry = cache.get(id);
  if (entry === undefined) return 'loading';
  return entry.length === 0 ? 'empty' : 'filled';
}

/**
 * The expanded activities whose details must be fetched again after the list
 * reloaded and cleared the caches: every expanded one still in the list.
 */
export function detailIdsToRefetch(expanded: Iterable<number>, rows: readonly { id: number }[]): number[] {
  const listed = new Set(rows.map((r) => r.id));
  return [...expanded].filter((id) => listed.has(id));
}
