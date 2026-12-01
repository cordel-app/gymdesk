/**
 * #3697: a list's sort as its page keeps it — the Billing Events pattern
 * (#3638) made shared, so every list whose headers sort behaves the same way.
 *
 * The API sorts (`api/src/domain/listSort.ts` reads `sort` + `order`); this
 * module only decides what a header click does and what the active header
 * shows. It compares no rows, so a sorted page is the server's order across
 * every page and every filter.
 */
export type SortDirection = 'asc' | 'desc';

export interface ListSort<K extends string> {
  key: K;
  direction: SortDirection;
}

/** A header click: the same column reverses, another column starts ascending. */
export function nextSort<K extends string>(current: ListSort<K>, key: K): ListSort<K> {
  if (current.key === key) return { key, direction: current.direction === 'asc' ? 'desc' : 'asc' };
  return { key, direction: 'asc' };
}

/** The triangle beside the active header; nothing beside the others. */
export function sortIndicator<K extends string>(current: ListSort<K>, key: K): '▲' | '▼' | null {
  if (current.key !== key) return null;
  return current.direction === 'asc' ? '▲' : '▼';
}

/** `aria-sort` for a header cell. */
export function ariaSort<K extends string>(current: ListSort<K>, key: K): 'ascending' | 'descending' | undefined {
  if (current.key !== key) return undefined;
  return current.direction === 'asc' ? 'ascending' : 'descending';
}

/** The two query parameters a list route reads. */
export function appendListSortParams<K extends string>(p: URLSearchParams, sort: ListSort<K>): void {
  p.set('sort', sort.key);
  p.set('order', sort.direction);
}
