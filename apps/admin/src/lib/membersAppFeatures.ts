// #3565 — the Members App's feature toggles, as the Theme editor sees them.
//
// Stored in `tokens.membersAppFeatures`, beside (never inside) the visual
// overrides in `tokens.membersApp`: a toggle inherits from no Admin setting and
// writes no CSS variable. A toggle is off unless the theme stores `true`, so a
// theme with no stored value — every theme written before the toggle — keeps
// today's behaviour. Turning one off removes its key (and the map once it is
// empty) rather than storing `false`, the way `membersApp` drops a restored
// override.
//
// Mirrored by api/src/domain/membersAppFeatures.ts (validation) and
// apps/member/src/lib/membersAppFeatures.ts (the reader); a test asserts the
// three key lists agree.
import type { ThemeTokens } from '@/lib/themeTokens';

export type MembersAppFeatureKey = 'showTodaysNutritionPlanHome';

export interface MembersAppFeature {
  key: MembersAppFeatureKey;
  /** Resolved in the page's theme namespace (`gym_themes` or `themes`). */
  labelKey: string;
}

/** The toggles the FEATURES subsection lists, in order. */
export const MEMBERS_APP_FEATURES: MembersAppFeature[] = [
  { key: 'showTodaysNutritionPlanHome', labelKey: 'members_feature_show_todays_nutrition_plan_home' },
];

export const MEMBERS_APP_FEATURE_KEYS = MEMBERS_APP_FEATURES.map((f) => f.key);

export function isMembersAppFeatureEnabled(tokens: ThemeTokens, key: MembersAppFeatureKey): boolean {
  return tokens.membersAppFeatures?.[key] === true;
}

export function withMembersAppFeature(tokens: ThemeTokens, key: MembersAppFeatureKey, on: boolean): ThemeTokens {
  const next: Record<string, boolean> = { ...(tokens.membersAppFeatures ?? {}) };
  if (on) next[key] = true;
  else delete next[key];
  const { membersAppFeatures: _drop, ...rest } = tokens;
  return Object.keys(next).length > 0 ? { ...rest, membersAppFeatures: next } : rest;
}
