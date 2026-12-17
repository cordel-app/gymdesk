/**
 * #4580 — a gym's Application Modules: Training, Nutrition, Calendar, Bookings,
 * Products and Goals, each switched on or off per gym from Cordel → Gyms →
 * [Gym] → Modules.
 *
 * A module is **not** a second gating mechanism. It is a named set of the
 * feature keys the apps already gate on (`feature_flags`, `requireFeatureEnabled`,
 * the navigation's `featureKey`s, the Members App's `member_web.*` checks): a
 * disabled module reads, for that gym only, as if each of its keys had been
 * switched off in Cordel → Feature Flags. The platform flag map stays the
 * baseline — a module can only take a feature away, never switch a disabled
 * one back on — and keys keep their ancestor cascade, so listing `training`
 * covers every `training.*` key below it.
 *
 * It is a visibility/availability setting and nothing else: switching a module
 * off deletes, closes or pauses no data, and switching it back on shows what
 * was there.
 *
 * Pure (no DB): `infra/featureFlags.ts` reads `gyms.disabled_modules` and asks
 * this module which keys are off; `api/gyms.ts` validates the Cordel input.
 * Mirrored by `apps/admin/src/lib/gymModules.ts` (the list and its order); a
 * test asserts the two lists agree.
 */

export const GYM_MODULES = ['training', 'nutrition', 'calendar', 'bookings', 'products', 'goals'] as const;
export type GymModule = (typeof GYM_MODULES)[number];

export interface GymModuleDefinition {
  /**
   * Hidden in both apps and refused by the API for the gym. A key covers its
   * descendants (`training` covers `training.exercises`).
   */
  keys: readonly string[];
  /**
   * Hidden in both apps, but the API keeps serving them: data another, still
   * enabled, part of the product composes. Only Products has one — the
   * Products catalogue (`financials.products`), whose `GET /products` the
   * Membership Plan and Promotion editors read to compose a plan.
   */
  uiOnlyKeys?: readonly string[];
}

export const GYM_MODULE_DEFINITIONS: Record<GymModule, GymModuleDefinition> = {
  // Admin: the Training group (Exercises, Workout Templates, Training Plan
  // Templates, Assigned Training Plans) and the Member card's Training Plan and
  // Progress tabs. Members App: My Training (`member_web.my_products`, the
  // section #2227 renamed) and its Plan/Progress tabs.
  training: {
    keys: ['training', 'membership.members.training_plan', 'membership.members.progress', 'member_web.my_products'],
  },
  // Admin: Nutrition Library (Foods and Nutrition Goals), Nutrition Plan
  // Templates and Assigned Nutrition Plans, and the Member card's Nutrition
  // tab. Members App: My Nutrition. The `nutrition` group itself stays —
  // Personal Goals live in it and are the Goals module's.
  nutrition: {
    keys: [
      'nutrition.nutrition_library', 'nutrition.nutrition_plan_templates', 'nutrition.nutrition_plans',
      'membership.members.nutrition', 'member_web.my_nutrition',
    ],
  },
  // Admin: the Calendar group (Calendar, Activities, Operating Hours and the
  // calendar's communications) and the API behind it, which also serves every
  // booking. A booking is a place in a calendar event, so with the Calendar off
  // the booking surfaces that read it are hidden too rather than left to fail.
  calendar: {
    keys: ['calendar', 'membership.members.bookings', 'member_web.my_bookings'],
  },
  // Admin: the Member card's Bookings tab. Members App: My Bookings (booking a
  // class, the upcoming and past lists, the Home's next-booking card).
  bookings: {
    keys: ['membership.members.bookings', 'member_web.my_bookings'],
  },
  // Admin: Financials → Products and the Member card's Purchases tab. Members
  // App: the Purchases tab of My Products and the standalone cart. Plans keep
  // composing Products (see `uiOnlyKeys`).
  products: {
    keys: ['membership.members.purchases', 'member_web.my_membership.purchases'],
    uiOnlyKeys: ['financials.products'],
  },
  // Admin: Personal Goals (the catalogue and the assignments) and the Member
  // card's Personal Goals tab. Members App: My Goals.
  goals: {
    keys: ['nutrition.personal_goals', 'membership.members.personal_goals', 'member_web.my_goals'],
  },
};

export function isGymModule(value: unknown): value is GymModule {
  return typeof value === 'string' && (GYM_MODULES as readonly string[]).includes(value);
}

/**
 * The stored `gyms.disabled_modules` value → the disabled modules, in
 * declaration order. NULL, malformed JSON and unknown keys read as "nothing
 * disabled" for that entry, so a value the code no longer knows never hides a
 * section.
 */
export function normalizeDisabledModules(stored: unknown): GymModule[] {
  let value = stored;
  if (typeof value === 'string') {
    try { value = JSON.parse(value); } catch { return []; }
  }
  if (!Array.isArray(value)) return [];
  return GYM_MODULES.filter((m) => value.includes(m));
}

/** Every module resolved to on/off — the shape the Cordel routes answer. */
export function gymModuleStates(stored: unknown): Record<GymModule, boolean> {
  const disabled = normalizeDisabledModules(stored);
  return Object.fromEntries(GYM_MODULES.map((m) => [m, !disabled.includes(m)])) as Record<GymModule, boolean>;
}

/**
 * `PUT /platform/gyms/:id`'s `modules` field: `{ <module>: boolean }`. A module
 * the body does not name keeps its stored state. Returns the new disabled list
 * (declaration order), or an error for anything but booleans on known modules.
 */
export function applyGymModulesInput(
  stored: unknown,
  input: unknown,
): { ok: true; disabled: GymModule[] } | { ok: false; error: string } {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, error: 'modules must be an object of module toggles' };
  }
  const disabled = new Set(normalizeDisabledModules(stored));
  for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
    if (!isGymModule(key)) return { ok: false, error: `Unknown module: ${key}` };
    if (typeof value !== 'boolean') return { ok: false, error: `modules.${key} must be a boolean` };
    if (value) disabled.delete(key); else disabled.add(key);
  }
  return { ok: true, disabled: GYM_MODULES.filter((m) => disabled.has(m)) };
}

/** The value written to `gyms.disabled_modules`: NULL when every module is on. */
export function disabledModulesColumn(disabled: readonly GymModule[]): string | null {
  return disabled.length ? JSON.stringify(disabled) : null;
}

/** The feature keys a gym's disabled modules switch off. `uiOnly` adds the display-only ones. */
export function disabledFeatureKeys(disabled: readonly GymModule[], opts: { uiOnly: boolean }): string[] {
  const keys = new Set<string>();
  for (const m of disabled) {
    for (const k of GYM_MODULE_DEFINITIONS[m].keys) keys.add(k);
    if (opts.uiOnly) for (const k of GYM_MODULE_DEFINITIONS[m].uiOnlyKeys ?? []) keys.add(k);
  }
  return [...keys];
}

/** Whether `key` is, or descends from, one of `offKeys` (the flags' ancestor rule). */
export function isKeyCoveredBy(key: string, offKeys: readonly string[]): boolean {
  return offKeys.some((k) => key === k || key.startsWith(`${k}.`));
}

/**
 * The flag map `GET /feature-flags` answers for a gym: the platform map with
 * every key a disabled module covers set to `false` — the key itself and each
 * known descendant, because some readers (the admin navigation's items and
 * tabs) compare a key exactly rather than through its ancestors.
 */
export function effectiveFlagMap(
  platformFlags: Record<string, boolean>,
  disabled: readonly GymModule[],
): Record<string, boolean> {
  if (!disabled.length) return platformFlags;
  const off = disabledFeatureKeys(disabled, { uiOnly: true });
  const out: Record<string, boolean> = { ...platformFlags };
  for (const k of off) out[k] = false;
  for (const k of Object.keys(platformFlags)) if (isKeyCoveredBy(k, off)) out[k] = false;
  return out;
}
