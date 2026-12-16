/**
 * #3697 stage 4 / #4490: what the Nutrition Library lists (a gym's Foods and
 * Cordel's Base Nutrition Library) sort by, mirroring the API's
 * `NUTRITION_LIBRARY_SORT` and `BASE_NUTRITION_LIBRARY_SORT`
 * (`api/src/domain/nutritionLibrarySort.ts`). Pure, so a test keeps the two in
 * step. Every column of the table sorts: Categories and Nutritional Qualities
 * by the catalogue position of the food's first label.
 */
export type NutritionLibrarySortKey =
  'name' | 'categories' | 'qualities' | 'status' | 'created_by' | 'created_at';

export const NUTRITION_LIBRARY_SORT_KEYS: readonly NutritionLibrarySortKey[] = [
  'name', 'categories', 'qualities', 'status', 'created_by', 'created_at',
];

export const DEFAULT_NUTRITION_LIBRARY_SORT = { key: 'name', direction: 'asc' } as const;
