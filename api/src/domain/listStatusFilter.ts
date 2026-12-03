/**
 * #3868 — the `?status=` filter of the Assigned Training Plans and Assigned
 * Nutrition Plans lists. It takes one status or a comma-separated combination
 * (`active,draft`, the Admin's default *Active + Draft*), each value validated
 * against the list's own accepted set. Absent or empty means no filter.
 */
export type StatusListFilter = { statuses: string[] | null } | { error: string };

export function parseStatusListFilter(raw: unknown, allowed: readonly string[]): StatusListFilter {
  if (raw === undefined || raw === null || raw === '') return { statuses: null };
  if (typeof raw !== 'string') return { error: `status must be one of: ${allowed.join(', ')}` };
  const values = raw.split(',').map((v) => v.trim()).filter((v) => v !== '');
  if (values.length === 0 || values.some((v) => !allowed.includes(v))) {
    return { error: `status must be one or more of: ${allowed.join(', ')}` };
  }
  return { statuses: Array.from(new Set(values)) };
}

/** The SQL condition for a parsed filter: `<column> IN (?, …)`. */
export function statusListSql(column: string, statuses: string[]): string {
  return `${column} IN (${statuses.map(() => '?').join(', ')})`;
}
