// #3565 — the Members App's feature toggles, stored in `themes.tokens.membersAppFeatures`.
//
// A toggle is not a visual setting: it inherits from no Admin value and writes
// no CSS variable, so it lives beside `membersApp` rather than inside it. Each
// toggle is **off unless the theme stores `true`** — an absent key, an absent
// map and an explicit `false` all mean off, so every theme written before a
// toggle existed keeps today's behaviour without a backfill.
//
// #3728 — each toggle has its own default, and the default is what an absent
// key means. The three My Products tabs (`showPurchases`, `showPayments`,
// `showProfessionalServices`) default **on**, because the tabs exist today and a
// theme saved before the toggle must keep them; Today's Nutrition Plan stays off
// by default (#3565), and so is the plan overview's Billing Event Simulation
// (#3982). The editor stores only the non-default value (`false` for
// a tab, `true` for the nutrition plan) and removes the key otherwise.
//
// Mirrored in apps/admin/src/lib/membersAppFeatures.ts (the editor) and
// apps/member/src/lib/membersAppFeatures.ts (the reader); a test asserts the
// three key lists agree.

/** The toggles a theme may carry, in the order the editor lists them. */
export const MEMBERS_APP_FEATURE_KEYS = [
  'showTodaysNutritionPlanHome',
  'showPurchases',
  'showPayments',
  'showProfessionalServices',
  'showBillingEventSimulation',
] as const;
export type MembersAppFeatureKey = (typeof MEMBERS_APP_FEATURE_KEYS)[number];

/** #3728 — what an absent key (or an unusable stored value) means, per toggle. */
export const MEMBERS_APP_FEATURE_DEFAULTS: Record<MembersAppFeatureKey, boolean> = {
  showTodaysNutritionPlanHome: false,
  showPurchases: true,
  showPayments: true,
  showProfessionalServices: true,
  showBillingEventSimulation: false,
};

/** Whether a theme's tokens turn a toggle on: the stored boolean, else the toggle's default. */
export function isMembersAppFeatureEnabled(tokens: unknown, key: MembersAppFeatureKey): boolean {
  const features = (tokens as { membersAppFeatures?: unknown } | null | undefined)?.membersAppFeatures;
  const stored = features && typeof features === 'object' ? (features as Record<string, unknown>)[key] : undefined;
  return typeof stored === 'boolean' ? stored : MEMBERS_APP_FEATURE_DEFAULTS[key];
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
