import type { ListSortSpec } from './listSort';

/**
 * #3697 stage 4 / #4490: the sortable columns of the Nutrition Library lists (a
 * gym's Foods and Cordel's Base Nutrition Library) and of Cordel's Base Meals, keyed
 * by the column the header sorts, read through `parseListSort()`.
 *
 * Each expression is a column or SELECT alias of the list's own query, never
 * request input.
 */

export type NutritionLibrarySortKey =
  'name' | 'categories' | 'qualities' | 'status' | 'created_by' | 'created_at';

/**
 * The SQL a food's Categories or Nutritional Qualities column orders by: the
 * catalogue position (the id, which is the order the filter and the chips list
 * them in) of the food's first label, so foods sharing a first category sort
 * together. Translated labels live in the admin's locale files, so there is no
 * localized value to order by on this side; a food with no quality sorts
 * first ascending (NULL).
 */
function firstLabelSql(junction: string, column: string): string {
  return `(SELECT MIN(j.${column}) FROM ${junction} j WHERE j.item_id = nli.id)`;
}

function nutritionLibrarySort(
  categories: string,
  qualities: string,
  createdBy: string,
): ListSortSpec<NutritionLibrarySortKey> {
  return {
    columns: {
      name: 'display_name',
      categories: firstLabelSql(categories, 'category_id'),
      qualities: firstLabelSql(qualities, 'quality_id'),
      status: 'status',
      created_by: createdBy,
      created_at: 'nli.created_at',
    },
    defaultKey: 'name',
    tiebreaker: 'nli.id',
  };
}

/**
 * #4490: every column of both Nutrition Library lists sorts. Name is the
 * localized `display_name` the row shows, so the list is in the order the
 * reader sees; Status is the row's `status` (a SELECT alias on both routes);
 * Created At is the DATETIME. A gym's list orders Created By by the value it
 * shows — NULL for a System food, whose platform actor is masked — so the order
 * never reveals what the masking hides.
 */
export const NUTRITION_LIBRARY_SORT: ListSortSpec<NutritionLibrarySortKey> = nutritionLibrarySort(
  'nutrition_library_item_category_catalogue',
  'nutrition_library_item_quality_catalogue',
  'CASE WHEN nli.gym_id IS NULL THEN NULL ELSE nli.created_by END',
);

/** Cordel's Base Nutrition Library: the same columns over the Base tables. */
export const BASE_NUTRITION_LIBRARY_SORT: ListSortSpec<NutritionLibrarySortKey> = nutritionLibrarySort(
  'base_nutrition_library_item_categories',
  'base_nutrition_library_item_qualities',
  'nli.created_by',
);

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
