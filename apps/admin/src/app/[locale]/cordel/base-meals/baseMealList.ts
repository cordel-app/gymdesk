/**
 * #3697 stage 4: the columns Cordel's Base Meals list sorts by, mirroring the
 * API's `BASE_MEAL_SORT` (`api/src/domain/nutritionLibrarySort.ts`). The list
 * opens in the catalogue's own meal order (`position`, which no header shows),
 * as before; a header click sorts by that column.
 */
export type BaseMealSortKey = 'position' | 'name' | 'description' | 'created_at' | 'created_by' | 'status';

export const DEFAULT_BASE_MEAL_SORT = { key: 'position', direction: 'asc' } as const;

const SORTABLE: readonly string[] = ['name', 'description', 'created_at', 'created_by', 'status'];

/** Which sort key a list column offers, or null (the actions). */
export function baseMealColumnSortKey(columnKey: string): BaseMealSortKey | null {
  return SORTABLE.includes(columnKey) ? columnKey as BaseMealSortKey : null;
}
