/**
 * #4023 — the Assigned Nutrition Plan's Status toggle, drawn top-right on the expanded
 * card in place of the `⋮ → Activate` / `⋮ → Complete` items.
 *
 * It decides no business rule of its own: the lifecycle is one-way (#3474, #2201), so a
 * plan is offered only its own status and the one move that already existed from it —
 * Draft → Active through the activation route (with its confirmation) and Active →
 * Completed through the complete route (the existing *Mark as completed* confirmation).
 * A Completed plan is offered Completed alone; any other status gets no toggle.
 */
export type NutritionPlanStatusTransition = 'activate' | 'complete';

/** The options the toggle shows for a plan in `current`, in display order. */
export function nutritionPlanStatusOptions(current: string): readonly string[] {
  if (current === 'draft') return ['draft', 'active'];
  if (current === 'active') return ['active', 'completed'];
  if (current === 'completed') return ['completed'];
  return [];
}

/** What choosing `next` on a plan in `current` does: one of the existing flows, or nothing. */
export function nutritionPlanStatusTransition(current: string, next: string): NutritionPlanStatusTransition | null {
  if (current === 'draft' && next === 'active') return 'activate';
  if (current === 'active' && next === 'completed') return 'complete';
  return null;
}
