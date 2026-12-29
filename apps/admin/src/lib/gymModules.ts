// #4580 — Cordel → Gyms → [Gym]: the card's tabs and the gym's
// Application Modules, as the Modules tab lists them.
//
// The module list and its order mirror `api/src/domain/gymModules.ts`, which
// owns what each module hides (the feature keys it switches off for the gym);
// `api/src/test/gym-modules.unit.test.ts` fails when the two lists drift. This
// module decides nothing about visibility — the apps read the gym's flag map
// (`GET /feature-flags` with `x-gym-id`), already narrowed by the API.

export const GYM_MODULES = ['training', 'nutrition', 'calendar', 'bookings', 'products', 'goals'] as const;
export type GymModule = (typeof GYM_MODULES)[number];

export type GymModuleStates = Record<GymModule, boolean>;

/** Resolved in the `system_gyms` namespace. */
export function gymModuleLabelKey(module: GymModule): string {
  return `module_${module}`;
}

/** The API answers every module; an absent or malformed value reads as on. */
export function gymModuleForm(modules: Partial<Record<string, unknown>> | null | undefined): GymModuleStates {
  return Object.fromEntries(GYM_MODULES.map((m) => [m, modules?.[m] !== false])) as GymModuleStates;
}

/** The card's tabs, in strip order; labels in the `system_gyms` namespace. */
export const GYM_CARD_TABS = [
  { id: 'general', labelKey: 'tab_general' },
  { id: 'tax', labelKey: 'tab_tax' },
  { id: 'web', labelKey: 'tab_web' },
  { id: 'modules', labelKey: 'tab_modules' },
  // #4828 stage 5: the key of the gym's supplier IBANs.
  { id: 'security', labelKey: 'tab_security' },
] as const;
export type GymCardTab = (typeof GYM_CARD_TABS)[number]['id'];

export function isGymCardTab(value: unknown): value is GymCardTab {
  return GYM_CARD_TABS.some((t) => t.id === value);
}
