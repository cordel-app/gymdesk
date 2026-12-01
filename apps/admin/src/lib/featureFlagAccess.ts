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
