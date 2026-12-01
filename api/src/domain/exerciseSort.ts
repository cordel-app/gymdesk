import type { ListSortSpec } from './listSort';

/**
 * #3697 stage 5: the sortable columns of the two Exercise lists (a gym's own
 * Exercises and Cordel's Base Exercises), keyed by the column the header sorts,
 * read through `parseListSort()`.
 *
 * Name and Description order by what the row shows: the localized
 * `display_name` the SELECT projects (#967), and the Short Description the row
 * prints before the long one (#1747), each falling back to the base value as
 * the row does — so a list read in Catalan is in Catalan order. Created At is
 * the DATETIME, so it sorts chronologically. `source` is the gym list's
 * System sourced / Custom split (a copy of a System exercise carries
 * `cloned_from_id`, which the catalogue view reports for both provenance
 * columns), offered on the gym list only — every Base row is a System
 * exercise. Primary Muscles is a list of labels with no single value to order
 * by, so it does not sort. Each expression is a SELECT alias or an `e` column,
 * never request input.
 */
const COMMON = {
  name: 'display_name',
  description: 'COALESCE(display_short_description, display_description, e.description)',
  created_at: 'e.created_at',
  created_by: 'e.created_by',
  status: 'e.status',
} as const;

export type BaseExerciseSortKey = keyof typeof COMMON;
export type ExerciseSortKey = BaseExerciseSortKey | 'source';

export const EXERCISE_SORT: ListSortSpec<ExerciseSortKey> = {
  columns: { ...COMMON, source: '(e.cloned_from_id IS NOT NULL)' },
  defaultKey: 'name',
  tiebreaker: 'e.id',
};

export const BASE_EXERCISE_SORT: ListSortSpec<BaseExerciseSortKey> = {
  columns: COMMON,
  defaultKey: 'name',
  tiebreaker: 'e.id',
};
