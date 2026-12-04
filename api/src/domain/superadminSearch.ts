/**
 * #3932 stage 5: the Name filter of Cordel → Users. The superadmin list is
 * read from Clerk and filtered in memory (Clerk has no metadata filter), so
 * the search is decided here rather than in the page: a case-insensitive
 * match of every term against the user's name and email. A person's name is
 * not translated, so the stored name serves every language.
 */
export interface SuperadminSearchRow {
  email: string | null;
  first_name: string | null;
  last_name: string | null;
}

export function parseSuperadminQuery(raw: unknown): string {
  return typeof raw === 'string' ? raw.trim().toLowerCase() : '';
}

export function matchesSuperadminQuery(row: SuperadminSearchRow, query: string): boolean {
  if (!query) return true;
  const haystack = [row.first_name, row.last_name, row.email]
    .filter((v): v is string => typeof v === 'string' && v.length > 0)
    .join(' ')
    .toLowerCase();
  return query.split(/\s+/).every((term) => haystack.includes(term));
}
