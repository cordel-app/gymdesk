// #3565 — the Members App's feature toggles. Since #4053 they are the gym's
// (`gyms.members_app_features`, served by `/me/gyms` as `members_app_features`,
// every key resolved), never a theme's: switching or editing the gym's theme
// does not change them. An absent key still means the toggle's default (#3728):
// Today's Nutrition Plan and the Billing Event Simulation off, the three My
// Products tabs on.
//
// Mirrors apps/admin/src/lib/membersAppFeatures.ts and
// api/src/domain/membersAppFeatures.ts; a test asserts the three key lists agree.

export const MEMBERS_APP_FEATURE_KEYS = [
  'showTodaysNutritionPlanHome',
  'showPurchases',
  'showPayments',
  'showProfessionalServices',
  'showBillingEventSimulation',
] as const;
export type MembersAppFeatureKey = (typeof MEMBERS_APP_FEATURE_KEYS)[number];

export const MEMBERS_APP_FEATURE_DEFAULTS: Record<MembersAppFeatureKey, boolean> = {
  showTodaysNutritionPlanHome: false,
  showPurchases: true,
  showPayments: true,
  showProfessionalServices: true,
  showBillingEventSimulation: false,
};

/** The gym's feature map (as `/me/gyms` reports it), or `null` before it loads. */
export type MembersAppFeatures = Partial<Record<MembersAppFeatureKey, boolean>> | null | undefined;

export function isMembersAppFeatureEnabled(features: MembersAppFeatures, key: MembersAppFeatureKey): boolean {
  const stored = features && typeof features === 'object' ? (features as Record<string, unknown>)[key] : undefined;
  return typeof stored === 'boolean' ? stored : MEMBERS_APP_FEATURE_DEFAULTS[key];
}

/**
 * #3728 — the global Member Web flag beside each My Products tab toggle. A tab
 * is available only when both are on; flags inherit from their ancestors, so
 * switching `member_web.my_membership` off already hides the whole page.
 */
export const MY_PRODUCTS_TAB_FLAGS = {
  services: 'member_web.my_membership.professional_services',
  payments: 'member_web.my_membership.payments',
  purchases: 'member_web.my_membership.purchases',
} as const;

const MY_PRODUCTS_TAB_TOGGLES = {
  services: 'showProfessionalServices',
  payments: 'showPayments',
  purchases: 'showPurchases',
} as const;

export type MyProductsSection = keyof typeof MY_PRODUCTS_TAB_FLAGS;
export type MyProductsSections = Record<MyProductsSection, boolean>;

/**
 * Which optional My Products sections are available: the gym's toggle
 * **and** the global flag. `flagEnabled` is the FeatureFlags context's own
 * ancestor-aware check, so this module stays pure.
 */
export function myProductsSections(features: MembersAppFeatures, flagEnabled: (key: string) => boolean): MyProductsSections {
  const section = (s: MyProductsSection) => isMembersAppFeatureEnabled(features, MY_PRODUCTS_TAB_TOGGLES[s]) && flagEnabled(MY_PRODUCTS_TAB_FLAGS[s]);
  return { services: section('services'), payments: section('payments'), purchases: section('purchases') };
}

/** Whether the home page renders its Today's Nutrition Plan section. */
export function showsTodaysNutritionPlanHome(features: MembersAppFeatures): boolean {
  return isMembersAppFeatureEnabled(features, 'showTodaysNutritionPlanHome');
}

/**
 * #3982 — whether the Add Plan overview shows its Billing Event Simulation.
 * Off unless the gym stores `true`; it hides the section and changes no
 * figure (the Initial Payment and the engine's projection are untouched).
 */
export function showsBillingEventSimulation(features: MembersAppFeatures): boolean {
  return isMembersAppFeatureEnabled(features, 'showBillingEventSimulation');
}
