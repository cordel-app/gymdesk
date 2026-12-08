// #3565 — the Members App's feature toggles.
//
// A toggle is not a visual setting: it inherits from no Admin value and writes
// no CSS variable. #3728 — each toggle has its own default, and the default is
// what an absent key means: the three My Products tabs (`showPurchases`,
// `showPayments`, `showProfessionalServices`) default **on**, Today's Nutrition
// Plan (#3565) and the plan overview's Billing Event Simulation (#3982) **off**.
// Only a non-default value is ever stored.
//
// #4053 — the toggles are the **gym's**, not a theme's: they are stored in
// `gyms.members_app_features` (migration 550, backfilled from the gym's own
// theme), edited from Settings → Gym Settings (`PUT
// /system/gym-settings/members-app-features`) and served to the Members App by
// `/me/gyms`. A theme's `tokens.membersAppFeatures` is no longer read or offered;
// `validateMembersAppFeatures()` still accepts it on a theme write so a theme
// saved before #4053 can be saved again unchanged.
//
// Mirrored in apps/admin/src/lib/membersAppFeatures.ts (the editor) and
// apps/member/src/lib/membersAppFeatures.ts (the reader); a test asserts the
// three key lists agree.

/** The toggles a gym may store, in the order the editor lists them. */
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

/** Whether a stored feature map turns a toggle on: the stored boolean, else the toggle's default. */
export function isMembersAppFeatureEnabled(features: unknown, key: MembersAppFeatureKey): boolean {
  const stored = features && typeof features === 'object' ? (features as Record<string, unknown>)[key] : undefined;
  return typeof stored === 'boolean' ? stored : MEMBERS_APP_FEATURE_DEFAULTS[key];
}

/**
 * #4053 — the stored map as the API reports it: only known keys holding a
 * boolean that differs from the toggle's default. A JSON string (mysql2 may
 * hand a JSON column back as one) is parsed; anything unusable is `{}`.
 */
export function normalizeMembersAppFeatures(stored: unknown): Partial<Record<MembersAppFeatureKey, boolean>> {
  let value = stored;
  if (typeof value === 'string') {
    try { value = JSON.parse(value); } catch { return {}; }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const out: Partial<Record<MembersAppFeatureKey, boolean>> = {};
  for (const key of MEMBERS_APP_FEATURE_KEYS) {
    const v = (value as Record<string, unknown>)[key];
    if (typeof v === 'boolean' && v !== MEMBERS_APP_FEATURE_DEFAULTS[key]) out[key] = v;
  }
  return out;
}

/** Every toggle resolved to on/off (what the Members App reads). */
export function resolvedMembersAppFeatures(stored: unknown): Record<MembersAppFeatureKey, boolean> {
  const map = normalizeMembersAppFeatures(stored);
  const out = {} as Record<MembersAppFeatureKey, boolean>;
  for (const key of MEMBERS_APP_FEATURE_KEYS) out[key] = isMembersAppFeatureEnabled(map, key);
  return out;
}

/**
 * #4053 — the one judgement of a `PUT /system/gym-settings/members-app-features`
 * body (`{ members_app_features: { <key>: boolean | null } }`). A key the body
 * does not mention keeps what is stored; `null` (or the toggle's default)
 * removes it; an unknown key or a non-boolean is a 400, never a coercion.
 * Returns the map to store, already normalized.
 */
export function applyMembersAppFeaturesInput(
  current: unknown,
  body: unknown,
): { ok: true; value: Partial<Record<MembersAppFeatureKey, boolean>> } | { ok: false; error: string } {
  const input = (body as { members_app_features?: unknown } | null | undefined)?.members_app_features;
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, error: 'members_app_features must be an object of feature toggles' };
  }
  const error = validateMembersAppFeatures(input);
  if (error) return { ok: false, error };
  const next: Partial<Record<MembersAppFeatureKey, boolean>> = { ...normalizeMembersAppFeatures(current) };
  // Walk the declared keys, never the body's: every property name written below
  // comes from MEMBERS_APP_FEATURE_KEYS (validation above already refused any other).
  const given = input as Record<string, unknown>;
  for (const key of MEMBERS_APP_FEATURE_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(given, key)) continue;
    const value = given[key];
    if (value === null || value === MEMBERS_APP_FEATURE_DEFAULTS[key]) delete next[key];
    else if (typeof value === 'boolean') next[key] = value;
  }
  return { ok: true, value: normalizeMembersAppFeatures(next) };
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
