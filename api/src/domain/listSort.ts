/**
 * #3697: how a list route reads the sort a clicked header asks for.
 *
 * One parser for every list whose headers sort (the Billing Events pattern,
 * #3638): `sort` names a public key, `order` (or the older `dir`) its direction.
 * The route declares which keys exist and the SQL each one orders by, so a
 * request can never interpolate a column of its own choosing; an unknown key
 * falls back to the route's default rather than answering a 400, exactly as the
 * lists already behaved. A row id is always the last ORDER BY term, so two rows
 * with the same value keep one order across pages.
 */
export type ListSortDirection = 'asc' | 'desc';

export interface ListSortSpec<K extends string> {
  /** Public key → the SQL expression it orders by. Never request input. */
  columns: Readonly<Record<K, string>>;
  defaultKey: K;
  defaultDirection?: ListSortDirection;
  /** The id column that breaks ties, e.g. `tpt.id`. */
  tiebreaker: string;
}

export interface ParsedListSort<K extends string> {
  key: K;
  direction: ListSortDirection;
  /** The whole ORDER BY clause body, safe to interpolate. */
  orderBy: string;
}

function readDirection(query: Record<string, unknown>): ListSortDirection | null {
  const raw = typeof query.order === 'string' ? query.order : typeof query.dir === 'string' ? query.dir : null;
  if (raw === 'asc' || raw === 'desc') return raw;
  return null;
}

export function parseListSort<K extends string>(
  query: Record<string, unknown>,
  spec: ListSortSpec<K>,
): ParsedListSort<K> {
  const rawKey = typeof query.sort === 'string' ? query.sort : null;
  const key = rawKey !== null && Object.prototype.hasOwnProperty.call(spec.columns, rawKey)
    ? rawKey as K : spec.defaultKey;
  const direction = readDirection(query) ?? spec.defaultDirection ?? 'asc';
  const dir = direction === 'desc' ? 'DESC' : 'ASC';
  return { key, direction, orderBy: `${spec.columns[key]} ${dir}, ${spec.tiebreaker} ${dir}` };
}
