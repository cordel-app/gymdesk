import type { ListSortSpec } from './listSort';

/**
 * #3697 stage 3: the sortable columns of the Nutrition Plan lists — a gym's
 * own Nutrition Plan Templates, Cordel's Base ones and the Assigned Nutrition
 * Plans — keyed by the column the header sorts, read through `parseListSort()`.
 *
 * Each expression is a column of the list's own query or a SELECT alias, never
 * request input, and orders by the value's own type: `num_days` (the template's
 * Days, 0..7) and `day_count` are integers, the dates are DATE/DATETIME.
 * Template names are not translated, so Name is the stored name.
 */

const TEMPLATE_COMMON = {
  name: 'npt.name',
  description: 'npt.description',
  days: 'npt.num_days',
  created_at: 'npt.created_at',
  created_by: 'npt.created_by',
  status: 'npt.status',
} as const;

export type BaseNutritionPlanTemplateSortKey = keyof typeof TEMPLATE_COMMON;
export type NutritionPlanTemplateSortKey = BaseNutritionPlanTemplateSortKey | 'source';

/**
 * The gym list. `source` is the derived System/Custom split the row shows
 * (the SELECT's `source` alias: a copy of a System template reads `system`),
 * so Custom sorts before System ascending.
 */
export const NUTRITION_PLAN_TEMPLATE_SORT: ListSortSpec<NutritionPlanTemplateSortKey> = {
  columns: { ...TEMPLATE_COMMON, source: 'source' },
  defaultKey: 'name',
  tiebreaker: 'npt.id',
};

/** Cordel's Base list: every row is a System template, so Source does not sort. */
export const BASE_NUTRITION_PLAN_TEMPLATE_SORT: ListSortSpec<BaseNutritionPlanTemplateSortKey> = {
  columns: TEMPLATE_COMMON,
  defaultKey: 'name',
  tiebreaker: 'npt.id',
};

export type AssignedNutritionPlanSortKey =
  | 'name' | 'member' | 'days' | 'start_date' | 'end_date' | 'created_at' | 'created_by' | 'status';

/**
 * Assigned Nutrition Plans. The default stays the list's newest-first order.
 * An open-ended plan (no end date) sorts as the latest end date, after every
 * dated one ascending, since it has not ended.
 */
export const ASSIGNED_NUTRITION_PLAN_SORT: ListSortSpec<AssignedNutritionPlanSortKey> = {
  columns: {
    name: 'mnp.name',
    member: 'm.name',
    days: 'day_count',
    start_date: 'mnp.start_date',
    end_date: "COALESCE(mnp.end_date, '9999-12-31')",
    created_at: 'mnp.created_at',
    created_by: 'mnp.created_by',
    status: 'mnp.status',
  },
  defaultKey: 'created_at',
  defaultDirection: 'desc',
  tiebreaker: 'mnp.id',
};
