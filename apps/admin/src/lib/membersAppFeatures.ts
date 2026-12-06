// #3565 — the Members App's feature toggles, as the Theme editor sees them.
//
// Stored in `tokens.membersAppFeatures`, beside (never inside) the visual
// overrides in `tokens.membersApp`: a toggle inherits from no Admin setting and
// writes no CSS variable. #3728: each toggle has its own default, and an absent
// key means it — Today's Nutrition Plan is off by default, the three My Products
// tabs are on — so a theme with no stored value keeps today's behaviour. The
// editor stores only a non-default value and removes the key (and the map once
// it is empty) when the toggle goes back to its default.
//
// A My Products tab toggle also names the global Member Web flag beside it
// (`flagKey`): with that flag off, Cordel has disabled the section for every
// gym, and the editor shows the toggle disabled with *Disabled by system
// administrator* rather than removing it.
//
// Mirrored by api/src/domain/membersAppFeatures.ts (validation) and
// apps/member/src/lib/membersAppFeatures.ts (the reader); a test asserts the
// three key lists and defaults agree.
import type { ThemeTokens } from '@/lib/themeTokens';

export type MembersAppFeatureKey =
  | 'showTodaysNutritionPlanHome'
  | 'showPurchases'
  | 'showPayments'
  | 'showProfessionalServices'
  | 'showBillingEventSimulation';

export interface MembersAppFeature {
  key: MembersAppFeatureKey;
  /** Resolved in the page's theme namespace (`gym_themes` or `themes`). */
  labelKey: string;
  /** What an absent key means. */
  defaultOn: boolean;
  /** The global Member Web flag that must also be on, or `null`. */
  flagKey: string | null;
}

/** The toggles the FEATURES subsection lists, in order. */
export const MEMBERS_APP_FEATURES: MembersAppFeature[] = [
  { key: 'showTodaysNutritionPlanHome', labelKey: 'members_feature_show_todays_nutrition_plan_home', defaultOn: false, flagKey: null },
  { key: 'showPurchases', labelKey: 'members_feature_show_purchases', defaultOn: true, flagKey: 'member_web.my_membership.purchases' },
  { key: 'showPayments', labelKey: 'members_feature_show_payments', defaultOn: true, flagKey: 'member_web.my_membership.payments' },
  { key: 'showProfessionalServices', labelKey: 'members_feature_show_professional_services', defaultOn: true, flagKey: 'member_web.my_membership.professional_services' },
  { key: 'showBillingEventSimulation', labelKey: 'members_feature_show_billing_event_simulation', defaultOn: false, flagKey: null },
];

export const MEMBERS_APP_FEATURE_KEYS = MEMBERS_APP_FEATURES.map((f) => f.key);

function featureDefault(key: MembersAppFeatureKey): boolean {
  return MEMBERS_APP_FEATURES.find((f) => f.key === key)?.defaultOn ?? false;
}

export function isMembersAppFeatureEnabled(tokens: ThemeTokens, key: MembersAppFeatureKey): boolean {
  const stored = tokens.membersAppFeatures?.[key];
  return typeof stored === 'boolean' ? stored : featureDefault(key);
}

export function withMembersAppFeature(tokens: ThemeTokens, key: MembersAppFeatureKey, on: boolean): ThemeTokens {
  const next: Record<string, boolean> = { ...(tokens.membersAppFeatures ?? {}) };
  if (on === featureDefault(key)) delete next[key];
  else next[key] = on;
  const { membersAppFeatures: _drop, ...rest } = tokens;
  return Object.keys(next).length > 0 ? { ...rest, membersAppFeatures: next } : rest;
}

/**
 * Whether Cordel has switched the toggle's section off for every gym. `flags`
 * is the platform's flag map (`GET /feature-flags`); a key with no row, and any
 * disabled ancestor, follow the API's own `isFeatureEnabled()` rule.
 */
export function isFeatureDisabledGlobally(feature: MembersAppFeature, flags: Record<string, boolean>): boolean {
  if (!feature.flagKey) return false;
  const parts = feature.flagKey.split('.');
  for (let i = 1; i <= parts.length; i++) {
    const ancestor = parts.slice(0, i).join('.');
    if (ancestor in flags && !flags[ancestor]) return true;
  }
  return false;
}
