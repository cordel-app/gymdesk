/**
 * #4257 stage 2 — a Theme's Status as the expanded card's top-right toggle.
 *
 * The three statuses a person may set (`deleted` is the Delete action's, never
 * the toggle's) and which of them a Custom Theme may move to from where it
 * stands. The toggle replaces the `⋮` Activate / Set Draft / Set Inactive items,
 * which offered `draft|inactive → active` and `active → draft|inactive` only, so
 * a Draft cannot be made Inactive (nor the reverse) without activating it first.
 * The API's own refusals (a Gym Default or Center-assigned Theme cannot leave
 * Active) are unchanged and reported as before.
 */
export const THEME_TOGGLE_STATUSES = ['draft', 'active', 'inactive'] as const;
export type ThemeToggleStatus = (typeof THEME_TOGGLE_STATUSES)[number];

/** Whether a Custom Theme in `current` may be moved to `next` from the toggle. */
export function customThemeTransitionAllowed(current: string, next: string): boolean {
  if (current === next) return true;
  if (next === 'active') return current === 'draft' || current === 'inactive';
  return current === 'active' && (next === 'draft' || next === 'inactive');
}

/** The toggle's options for a Custom Theme, each disabled when its move is not offered. */
export function customThemeStatusOptions(
  current: string,
  label: (status: ThemeToggleStatus) => string,
  blockedTitle: string,
): { value: ThemeToggleStatus; label: string; disabled: boolean; title?: string }[] {
  return THEME_TOGGLE_STATUSES.map((s) => {
    const allowed = customThemeTransitionAllowed(current, s);
    return { value: s, label: label(s), disabled: !allowed, title: allowed ? undefined : blockedTitle };
  });
}
