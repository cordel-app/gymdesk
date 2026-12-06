// #3565 — the Members App's feature toggles, read from the gym's theme tokens
// (`tokens.membersAppFeatures`). An absent key means the toggle's default
// (#3728): Today's Nutrition Plan off, the three My Products tabs on, so a theme
// saved before a toggle existed keeps what it showed.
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

export function isMembersAppFeatureEnabled(tokens: unknown, key: MembersAppFeatureKey): boolean {
  const features = (tokens as { membersAppFeatures?: unknown } | null | undefined)?.membersAppFeatures;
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
 * Which optional My Products sections are available: the gym's theme toggle
 * **and** the global flag. `flagEnabled` is the FeatureFlags context's own
 * ancestor-aware check, so this module stays pure.
 */
export function myProductsSections(tokens: unknown, flagEnabled: (key: string) => boolean): MyProductsSections {
  const section = (s: MyProductsSection) => isMembersAppFeatureEnabled(tokens, MY_PRODUCTS_TAB_TOGGLES[s]) && flagEnabled(MY_PRODUCTS_TAB_FLAGS[s]);
  return { services: section('services'), payments: section('payments'), purchases: section('purchases') };
}

/** Whether the home page renders its Today's Nutrition Plan section. */
export function showsTodaysNutritionPlanHome(tokens: unknown): boolean {
  return isMembersAppFeatureEnabled(tokens, 'showTodaysNutritionPlanHome');
}

/**
 * #3982 — whether the Add Plan overview shows its Billing Event Simulation.
 * Off unless the theme stores `true`; it hides the section and changes no
 * figure (the Initial Payment and the engine's projection are untouched).
 */
export function showsBillingEventSimulation(tokens: unknown): boolean {
  return isMembersAppFeatureEnabled(tokens, 'showBillingEventSimulation');
}
