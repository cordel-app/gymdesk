// #3565 — the Members App's feature toggles, read from the gym's theme tokens
// (`tokens.membersAppFeatures`). A toggle is off unless the theme stores `true`,
// so a theme saved before the toggle existed shows nothing new.
//
// Mirrors apps/admin/src/lib/membersAppFeatures.ts and
// api/src/domain/membersAppFeatures.ts; a test asserts the three key lists agree.

export const MEMBERS_APP_FEATURE_KEYS = ['showTodaysNutritionPlanHome'] as const;
export type MembersAppFeatureKey = (typeof MEMBERS_APP_FEATURE_KEYS)[number];

export function isMembersAppFeatureEnabled(tokens: unknown, key: MembersAppFeatureKey): boolean {
  const features = (tokens as { membersAppFeatures?: unknown } | null | undefined)?.membersAppFeatures;
  if (!features || typeof features !== 'object') return false;
  return (features as Record<string, unknown>)[key] === true;
}

/** Whether the home page renders its Today's Nutrition Plan section. */
export function showsTodaysNutritionPlanHome(tokens: unknown): boolean {
  return isMembersAppFeatureEnabled(tokens, 'showTodaysNutritionPlanHome');
}
