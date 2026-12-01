import type { ListSortSpec } from './listSort';

/**
 * #3697 stage 2: the sortable columns of the two Workout Template lists (a
 * gym's own and Cordel's Base one), keyed by the column the header sorts.
 *
 * Name and Description order by what the row shows — the localized
 * `display_name` / `display_description` the SELECT projects (#3604), the base
 * value where no translation exists — so a list read in Catalan is in Catalan
 * order. `blocks` is the live block count (`blocks_count`, derived on read,
 * #3335) and `created_at` a DATETIME, so both order by value. `source` is the
 * derived System/Custom split (a copy of a System template has
 * `cloned_from_id`), offered on the gym list only — every Base row is a System
 * template. Each expression is a SELECT alias or a `wt` column, never input.
 */
const COMMON = {
  name: 'display_name',
  description: 'display_description',
  blocks: 'blocks_count',
  created_at: 'wt.created_at',
  created_by: 'wt.created_by',
  status: 'wt.status',
} as const;

export type BaseWorkoutTemplateSortKey = keyof typeof COMMON;
export type WorkoutTemplateSortKey = BaseWorkoutTemplateSortKey | 'source';

export const WORKOUT_TEMPLATE_SORT: ListSortSpec<WorkoutTemplateSortKey> = {
  columns: { ...COMMON, source: '(wt.cloned_from_id IS NOT NULL)' },
  defaultKey: 'name',
  tiebreaker: 'wt.id',
};

export const BASE_WORKOUT_TEMPLATE_SORT: ListSortSpec<BaseWorkoutTemplateSortKey> = {
  columns: COMMON,
  defaultKey: 'name',
  tiebreaker: 'wt.id',
};
