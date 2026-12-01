import type { ListSortSpec } from './listSort';

/**
 * #3697 stage 4: the sortable columns of the Nutrition Library lists (a gym's
 * Foods and Cordel's Base Nutrition Library) and of Cordel's Base Meals, keyed
 * by the column the header sorts, read through `parseListSort()`.
 *
 * Each expression is a column or SELECT alias of the list's own query, never
 * request input.
 */

export type NutritionLibrarySortKey = 'name';

/**
 * Both Nutrition Library lists. Name is the localized `display_name` the row
 * shows, so the list is in the order the reader sees. Categories and
 * Nutritional Qualities are lists of translated labels with no single value to
 * order by, and Status is the same for every row of a view (a list shows
 * either the live foods or the deleted ones), so neither sorts.
 */
export const NUTRITION_LIBRARY_SORT: ListSortSpec<NutritionLibrarySortKey> = {
  columns: { name: 'display_name' },
  defaultKey: 'name',
  tiebreaker: 'nli.id',
};

export type BaseMealSortKey = 'position' | 'name' | 'description' | 'created_at' | 'created_by' | 'status';

/**
 * Cordel → Base Meals. The default stays the catalogue's own meal order
 * (`position`, which no header shows), so the list opens as before; a header
 * click sorts by that column. Name and Description are the localized values
 * the row shows; Created At is the DATETIME.
 */
export const BASE_MEAL_SORT: ListSortSpec<BaseMealSortKey> = {
  columns: {
    position: 'm.position',
    name: 'display_name',
    description: 'display_description',
    created_at: 'm.created_at',
    created_by: 'm.created_by',
    status: 'm.status',
  },
  defaultKey: 'position',
  tiebreaker: 'm.id',
};
