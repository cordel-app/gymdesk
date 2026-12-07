import type { ListSortSpec } from './listSort';

/**
 * #4040: the sortable columns of Cordel → Base Muscles, read through
 * `parseListSort()`. Name sorts the name the list shows (`display_name`, the
 * request locale's translation falling back to the base English name), so the
 * order matches what the reader sees; Exercises is the derived link count.
 */
export type MuscleSortKey = 'name' | 'exercises' | 'created_at' | 'created_by';

export const MUSCLE_SORT: ListSortSpec<MuscleSortKey> = {
  columns: {
    name: 'display_name',
    exercises: 'exercise_count',
    created_at: 'm.created_at',
    created_by: 'm.created_by',
  },
  defaultKey: 'name',
  tiebreaker: 'm.id',
};
