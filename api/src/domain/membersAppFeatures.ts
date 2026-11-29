// #3565 — the Members App's feature toggles, stored in `themes.tokens.membersAppFeatures`.
//
// A toggle is not a visual setting: it inherits from no Admin value and writes
// no CSS variable, so it lives beside `membersApp` rather than inside it. Each
// toggle is **off unless the theme stores `true`** — an absent key, an absent
// map and an explicit `false` all mean off, so every theme written before a
// toggle existed keeps today's behaviour without a backfill.
//
// Mirrored in apps/admin/src/lib/membersAppFeatures.ts (the editor) and
// apps/member/src/lib/membersAppFeatures.ts (the reader); a test asserts the
// three key lists agree.

/** The toggles a theme may carry, in the order the editor lists them. */
export const MEMBERS_APP_FEATURE_KEYS = ['showTodaysNutritionPlanHome'] as const;
export type MembersAppFeatureKey = (typeof MEMBERS_APP_FEATURE_KEYS)[number];

/** Whether a theme's tokens turn a toggle on. Anything but a stored `true` is off. */
export function isMembersAppFeatureEnabled(tokens: unknown, key: MembersAppFeatureKey): boolean {
  const features = (tokens as { membersAppFeatures?: unknown } | null | undefined)?.membersAppFeatures;
  if (!features || typeof features !== 'object') return false;
  return (features as Record<string, unknown>)[key] === true;
}

/** `null` when the map is absent or well-formed; otherwise the 400 message. */
export function validateMembersAppFeatures(features: unknown): string | null {
  if (features === undefined || features === null) return null;
  if (typeof features !== 'object' || Array.isArray(features)) {
    return 'membersAppFeatures must be an object of feature toggles';
  }
  for (const [key, value] of Object.entries(features as Record<string, unknown>)) {
    if (!(MEMBERS_APP_FEATURE_KEYS as readonly string[]).includes(key)) {
      return `membersAppFeatures.${key} is not a Members App feature`;
    }
    if (value !== null && typeof value !== 'boolean') {
      return `membersAppFeatures.${key} must be a boolean`;
    }
  }
  return null;
}
