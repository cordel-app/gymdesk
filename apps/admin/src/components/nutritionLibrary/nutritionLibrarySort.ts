/**
 * #3697 stage 4: what the Nutrition Library lists (a gym's Foods and Cordel's
 * Base Nutrition Library) sort by, mirroring the API's `NUTRITION_LIBRARY_SORT`
 * (`api/src/domain/nutritionLibrarySort.ts`). Pure, so a test keeps the two in
 * step. Name is the one column with a single value to order by: Categories and
 * Nutritional Qualities are label lists, and Status is the same for every row of
 * a view (live foods or deleted ones).
 */
export type NutritionLibrarySortKey = 'name';

export const NUTRITION_LIBRARY_SORT_KEYS: readonly NutritionLibrarySortKey[] = ['name'];

export const DEFAULT_NUTRITION_LIBRARY_SORT = { key: 'name', direction: 'asc' } as const;
