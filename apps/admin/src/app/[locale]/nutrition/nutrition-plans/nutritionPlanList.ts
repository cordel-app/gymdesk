/**
 * #3697 stage 3: the columns the Assigned Nutrition Plans list sorts by,
 * mirroring the API's `ASSIGNED_NUTRITION_PLAN_SORT`
 * (`api/src/domain/nutritionPlanSort.ts`). Pure, so the test asserts the
 * mapping against the API's spec. The list opens newest first, as before.
 */
export type AssignedNutritionPlanSortKey =
  | 'name' | 'member' | 'days' | 'start_date' | 'end_date' | 'created_at' | 'created_by' | 'status';

export const DEFAULT_ASSIGNED_NUTRITION_PLAN_SORT = { key: 'created_at', direction: 'desc' } as const;

const SORTABLE: readonly string[] = [
  'name', 'member', 'days', 'start_date', 'end_date', 'created_at', 'created_by', 'status',
];

/** Which sort key a list column offers, or null (the chevron and actions). */
export function assignedNutritionPlanColumnSortKey(columnKey: string): AssignedNutritionPlanSortKey | null {
  return SORTABLE.includes(columnKey) ? columnKey as AssignedNutritionPlanSortKey : null;
}
