// #3565 — the Members App's feature toggles, as Settings → Gym Settings edits them.
//
// #4053: the toggles are the gym's (`gyms.members_app_features`), no longer a
// theme's tokens — the Theme editor does not list them, and switching or
// editing a theme does not change them. #3728: each toggle has its own default,
// and an absent key means it — Today's Nutrition Plan and the Billing Event
// Simulation are off by default, the three My Products tabs on. The API stores
// only a non-default value (`PUT /system/gym-settings/members-app-features`
// sends `null` for a toggle going back to its default).
//
// A My Products tab toggle also names the global Member Web flag beside it
// (`flagKey`): with that flag off, Cordel has disabled the section for every
// gym, and the editor shows the toggle disabled with *Disabled by system
// administrator* rather than removing it.
//
// Mirrored by api/src/domain/membersAppFeatures.ts (validation) and
// apps/member/src/lib/membersAppFeatures.ts (the reader); a test asserts the
// three key lists and defaults agree.

export type MembersAppFeatureKey =
  | 'showTodaysNutritionPlanHome'
  | 'showPurchases'
  | 'showPayments'
  | 'showProfessionalServices'
  | 'showBillingEventSimulation';

export interface MembersAppFeature {
  key: MembersAppFeatureKey;
  /** Resolved in the `gym_settings` namespace. */
  labelKey: string;
  /** What an absent key means. */
  defaultOn: boolean;
  /** The global Member Web flag that must also be on, or `null`. */
  flagKey: string | null;
}

/** The toggles the Members App section lists, in order. */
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

/** The gym's stored map: only the toggles that differ from their default. */
export type MembersAppFeatureMap = Partial<Record<MembersAppFeatureKey, boolean>>;

export function isMembersAppFeatureEnabled(features: MembersAppFeatureMap | null | undefined, key: MembersAppFeatureKey): boolean {
  const stored = features?.[key];
  return typeof stored === 'boolean' ? stored : featureDefault(key);
}

/** Every toggle resolved to on/off: the Edit form's starting values. */
export function membersAppFeatureForm(features: MembersAppFeatureMap | null | undefined): Record<MembersAppFeatureKey, boolean> {
  const out = {} as Record<MembersAppFeatureKey, boolean>;
  for (const f of MEMBERS_APP_FEATURES) out[f.key] = isMembersAppFeatureEnabled(features, f.key);
  return out;
}

/**
 * The `PUT /system/gym-settings/members-app-features` body for the form: every
 * toggle named, `null` for one at its default (the API then stores it as absent).
 */
export function membersAppFeaturesPayload(form: Record<MembersAppFeatureKey, boolean>): { members_app_features: Record<string, boolean | null> } {
  const out: Record<string, boolean | null> = {};
  for (const f of MEMBERS_APP_FEATURES) out[f.key] = form[f.key] === f.defaultOn ? null : form[f.key];
  return { members_app_features: out };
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
