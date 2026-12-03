// #3888: the Plans list's name search. A Membership Plan has one stored name
// (there is no translation table for plans), written in whatever language the
// gym typed it, so searching "in any language" is matching that name whatever
// the UI language is: the request locale plays no part. The match is a
// substring, case- and accent-insensitive through the column's collation, with
// the LIKE wildcards in the search text escaped so `%` or `_` match literally.

/** The trimmed search text, or `null` when there is nothing to search for. */
export function parsePlanNameSearch(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const q = raw.trim();
  return q === '' ? null : q;
}

/** A `LIKE ... ESCAPE '\\'` pattern that finds `q` anywhere in a name. */
export function planNameLikePattern(q: string): string {
  return `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

/** The WHERE fragment for the plans list (`mp` = membership_plans). */
export const PLAN_NAME_SEARCH_SQL = "mp.name LIKE ? ESCAPE '\\\\'";
