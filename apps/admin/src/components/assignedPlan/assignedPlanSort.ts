/**
 * #4258 — how the Member card's Active Plans and Past Plans lists sort.
 *
 * Both lists are the Member's own assignments, read whole by
 * `GET /user-memberships/member/:id/configuration` (no pagination, no filter),
 * so the order a header asks for is applied to the rows the page already holds.
 * This module is the one place that decides it: which columns sort, what a
 * column compares and where an empty value goes. The header behaviour (a click
 * starts a column ascending, a second click reverses it, the triangle) is the
 * shared `lib/listSort.ts` one.
 *
 * Three of its answers are the rule rather than the implementation:
 *
 *  * **A date is compared as a calendar day, never as a string.** `starts_at` /
 *    `ends_at` arrive as ISO dates or datetimes; the first ten characters are
 *    validated as `YYYY-MM-DD` and compared as numbers, so a malformed value is
 *    treated as empty rather than sorted lexically.
 *  * **An empty value goes last, in both directions.** A plan with no End Date
 *    (open-ended, or cancelled before it started) is not "later" or "earlier"
 *    than a dated one, so it never interleaves with the chronological order of
 *    the dated rows: they sort among themselves, and every empty row follows.
 *    The same holds for a missing plan name, relationship or status.
 *  * **The End Date read is the one the row shows** (`displayedEndsAt()`), so a
 *    plan whose reactivation is in the cart sorts as the open-ended plan it
 *    reads as.
 *
 * Ties keep a stable order: the newer assignment (higher id) first.
 */
import type { ListSort } from '@/lib/listSort';
import { displayedEndsAt } from './assignedPlanProfile';

/** The columns of the member-scoped list that sort. The actions column never does. */
export const ASSIGNED_PLAN_SORT_KEYS = ['plan', 'relationship', 'starts_at', 'ends_at', 'status'] as const;
export type AssignedPlanSortKey = (typeof ASSIGNED_PLAN_SORT_KEYS)[number];

/** `none` keeps the order the API answered with (Active Plans, until a header is clicked). */
export type AssignedPlanSort = ListSort<AssignedPlanSortKey | 'none'>;

/** Active Plans: the API's own order until a header is clicked. */
export const ACTIVE_PLANS_DEFAULT_SORT: AssignedPlanSort = { key: 'none', direction: 'asc' };
/** Past Plans: the most recently ended first (#4258 §3). */
export const PAST_PLANS_DEFAULT_SORT: AssignedPlanSort = { key: 'ends_at', direction: 'desc' };

export interface SortableAssignedPlanRow {
  id: number;
  plan_name: string | null;
  starts_at: string | null;
  ends_at: string | null;
  lifecycle_status: string;
  assignment_relationship?: 'primary' | 'linked';
}

/** The labels the rows show, so text columns sort by what is read on screen. */
export interface AssignedPlanSortLabels {
  relationship: (value: 'primary' | 'linked') => string;
  status: (lifecycleStatus: string) => string;
}

/** A calendar day as a number (YYYYMMDD), or null when the value is not a date. */
export function calendarDayValue(value: string | null | undefined): number | null {
  if (!value) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  if (!m) return null;
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  return Number(m[1]) * 10000 + month * 100 + day;
}

function sortValue(
  row: SortableAssignedPlanRow, key: AssignedPlanSortKey, labels: AssignedPlanSortLabels,
): string | number | null {
  switch (key) {
    case 'plan': return row.plan_name?.trim() || null;
    case 'relationship': return row.assignment_relationship ? labels.relationship(row.assignment_relationship) : null;
    case 'starts_at': return calendarDayValue(row.starts_at);
    case 'ends_at': return calendarDayValue(displayedEndsAt(row));
    case 'status': return row.lifecycle_status ? labels.status(row.lifecycle_status) : null;
  }
}

/**
 * The rows in the order `sort` asks for. Returns a new array; `none` returns the
 * rows as given.
 */
export function sortAssignedPlans<T extends SortableAssignedPlanRow>(
  rows: readonly T[], sort: AssignedPlanSort, labels: AssignedPlanSortLabels, locale?: string,
): T[] {
  if (sort.key === 'none') return [...rows];
  const key = sort.key;
  const sign = sort.direction === 'asc' ? 1 : -1;
  const collator = new Intl.Collator(locale, { sensitivity: 'base', numeric: true });
  const keyed = rows.map((row) => ({ row, value: sortValue(row, key, labels) }));
  keyed.sort((a, b) => {
    if (a.value === null || b.value === null) {
      if (a.value === null && b.value === null) return b.row.id - a.row.id;
      return a.value === null ? 1 : -1;
    }
    const cmp = typeof a.value === 'number' && typeof b.value === 'number'
      ? a.value - b.value
      : collator.compare(String(a.value), String(b.value));
    return cmp !== 0 ? sign * cmp : b.row.id - a.row.id;
  });
  return keyed.map((k) => k.row);
}
