/**
 * #3731 — whether a feature flag lets a page render, read the way the API's
 * `isFeatureEnabled()` (`api/src/infra/featureFlags.ts`) reads it: the key and
 * every ancestor key (split on '.') must not be off, and a key with no row is
 * enabled. So turning a section off blocks all its tabs, and turning a section
 * on never overrides a tab that is itself off.
 *
 * Pure — no React, no context — so the rule is asserted directly.
 */
export function isFeatureFlagOn(flags: Record<string, boolean>, featureKey: string): boolean {
  const parts = featureKey.split('.');
  for (let i = 1; i <= parts.length; i++) {
    if (flags[parts.slice(0, i).join('.')] === false) return false;
  }
  return true;
}

/**
 * #3731 stage 3 — the in-page tabs (a tab strip drawn by the page itself, not
 * a route) this user may see, in strip order: each tab is shown while its flag
 * and every ancestor are on (`isFeatureFlagOn()`). `allFlagsOn` is a
 * superadmin acting as themselves, who sees every tab (#439).
 */
export function visibleFlaggedTabs<T extends { featureKey: string }>(
  tabs: readonly T[],
  flags: Record<string, boolean>,
  allFlagsOn: boolean,
): T[] {
  return tabs.filter((tab) => allFlagsOn || isFeatureFlagOn(flags, tab.featureKey));
}

/**
 * #3731 stage 3 — the tab a page actually shows: the selected one while it is
 * visible, else the first visible tab, else `null` (every tab is off, so the
 * page renders none of them and requests nothing for them).
 */
export function resolveFlaggedTab<Id extends string>(
  selected: Id,
  visible: readonly { id: Id }[],
): Id | null {
  if (visible.some((tab) => tab.id === selected)) return selected;
  return visible[0]?.id ?? null;
}
