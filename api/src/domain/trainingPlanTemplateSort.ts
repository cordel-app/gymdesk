import type { ListSortSpec } from './listSort';
import { TEMPLATE_DAY_COUNT_SQL } from './trainingPlanTemplateDays';

/**
 * #3697: the sortable columns of the two Training Plan Template lists (a gym's
 * own and Cordel's Base one), keyed by the column the header sorts. `days` is
 * the count read from the workouts (#4728) and `created_at` a DATETIME, so both
 * order by value. `source` is the
 * derived System/Custom split (`templateSource()`: a copy of a System template
 * has `cloned_from_id`), offered on the gym list only — every Base row is a
 * System template, so sorting by it there would only pretend to do something.
 */
const COMMON = {
  name: 'tpt.name',
  description: 'tpt.description',
  days: TEMPLATE_DAY_COUNT_SQL,
  created_at: 'tpt.created_at',
  created_by: 'tpt.created_by',
  status: 'tpt.status',
} as const;

export type BaseTrainingPlanTemplateSortKey = keyof typeof COMMON;
export type TrainingPlanTemplateSortKey = BaseTrainingPlanTemplateSortKey | 'source';

export const TRAINING_PLAN_TEMPLATE_SORT: ListSortSpec<TrainingPlanTemplateSortKey> = {
  columns: { ...COMMON, source: '(tpt.cloned_from_id IS NOT NULL)' },
  defaultKey: 'name',
  tiebreaker: 'tpt.id',
};

export const BASE_TRAINING_PLAN_TEMPLATE_SORT: ListSortSpec<BaseTrainingPlanTemplateSortKey> = {
  columns: COMMON,
  defaultKey: 'name',
  tiebreaker: 'tpt.id',
};
