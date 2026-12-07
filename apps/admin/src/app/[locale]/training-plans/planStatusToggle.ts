/**
 * #4022 — the Assigned Training Plan's three-state Status toggle (Draft · Active ·
 * Completed), drawn top-right on the expanded card in place of the read-only Status
 * field and the `⋮ → Activate` / `⋮ → Complete` items.
 *
 * It decides no business rule of its own: the lifecycle is one-way (#3477, #2573), so
 * the only moves it offers are the two that already existed — Draft → Active through
 * the activation route (with its supersede confirmation) and Active → Completed
 * through the complete route (with its end-date dialog). Every other option is shown
 * disabled. An Expired plan matches no option, so nothing is selected.
 */
export const PLAN_STATUS_TOGGLE_VALUES = ['draft', 'active', 'completed'] as const;
export type PlanStatusToggleValue = typeof PLAN_STATUS_TOGGLE_VALUES[number];

/** What choosing `next` on a plan in `current` does: one of the existing flows, or nothing. */
export type PlanStatusTransition = 'activate' | 'complete';

export function planStatusTransition(current: string, next: string): PlanStatusTransition | null {
  if (current === 'draft' && next === 'active') return 'activate';
  if (current === 'active' && next === 'completed') return 'complete';
  return null;
}
