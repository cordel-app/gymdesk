import { appendListSortParams, type ListSort } from '@/lib/listSort';
import { exerciseFilterQuery, type ExerciseFilterState } from '@/lib/exerciseFilters';

/**
 * #3697 stage 5: the columns the two Exercise lists (a gym's own and Cordel's
 * Base Exercises) sort by, mirroring the API's `domain/exerciseSort.ts`. Pure,
 * so a test keeps the two in step.
 *
 * The gym list's `type` column (System sourced / Custom) sorts as `source`,
 * and on the gym list only — every Base row is a System exercise. Primary
 * Muscles is a list of labels with no single value to order by.
 */
export type ExerciseSortKey = 'name' | 'description' | 'created_at' | 'created_by' | 'source' | 'status';

export const DEFAULT_EXERCISE_SORT: ListSort<ExerciseSortKey> = { key: 'name', direction: 'asc' };

const COLUMN_SORT_KEYS: Record<'gym' | 'base', Readonly<Record<string, ExerciseSortKey>>> = {
  gym: {
    name: 'name', description: 'description', created_at: 'created_at',
    created_by: 'created_by', type: 'source', status: 'status',
  },
  base: {
    name: 'name', description: 'description', created_at: 'created_at',
    created_by: 'created_by', status: 'status',
  },
};

/** Which sort key a list column offers in a given list, or null. */
export function exerciseColumnSortKey(columnKey: string, list: 'gym' | 'base'): ExerciseSortKey | null {
  return COLUMN_SORT_KEYS[list][columnKey] ?? null;
}

/** The sort keys a list offers, in column order (the card view's label row). */
export function exerciseSortKeys(list: 'gym' | 'base'): ExerciseSortKey[] {
  return Object.values(COLUMN_SORT_KEYS[list]);
}

/** The list request's query: the toolbar's filters plus the clicked header. */
export function exerciseListQuery(filter: ExerciseFilterState, sort: ListSort<ExerciseSortKey>): string {
  const params = new URLSearchParams(exerciseFilterQuery(filter).replace(/^\?/, ''));
  appendListSortParams(params, sort);
  return `?${params.toString()}`;
}
