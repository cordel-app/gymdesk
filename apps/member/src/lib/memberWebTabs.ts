// #3731 stage 4 — the Members App's in-page tabs are child feature flags of the
// Member Web section that gates the page, declared here once:
//
//   My Bookings (`member_web.my_bookings`)  → Upcoming · Past
//   My Training (`member_web.my_products`)  → My Training Plan · Progress
//
// My Products' optional tabs are #3728's (`MY_PRODUCTS_TAB_FLAGS` in
// `membersAppFeatures.ts`); its Products tab is the page itself and stays
// governed by `member_web.my_membership`.
//
// Pure: no React, no flag read. The caller hands in the FeatureFlags context's
// own ancestor-aware check (`isFeatureEnabled`), so turning the section off
// hides every tab and turning it on never overrides a tab that is itself off.
// The keys are seeded by migration 518, and the Admin's Feature Flags page names
// them (`apps/admin/src/lib/featureFlagLabels.ts`);
// `api/src/test/member-web-tab-flags.unit.test.ts` keeps the three in step.

export const MY_BOOKINGS_TAB_FLAGS = {
  upcoming: 'member_web.my_bookings.upcoming',
  past: 'member_web.my_bookings.past',
} as const;

/** My Training's tabs, in strip order; My Training Plan stays the default (#1224). */
export const TRAINING_TABS = ['plan', 'progress'] as const;
export type TrainingTab = (typeof TRAINING_TABS)[number];

export const MY_TRAINING_TAB_FLAGS = {
  plan: 'member_web.my_products.plan',
  progress: 'member_web.my_products.progress',
} as const;

/** The tabs a page shows, in strip order: those whose flag (and every ancestor) is on. */
export function visibleFlaggedTabs<T extends string>(
  order: readonly T[],
  flags: Record<T, string>,
  flagOn: (featureKey: string) => boolean,
): T[] {
  return order.filter((tab) => flagOn(flags[tab]));
}

/**
 * The tab a page actually shows: the selected one while it is visible, else the
 * first visible tab, else `null` (every tab is off, so the page renders and
 * requests nothing for them).
 */
export function resolveFlaggedTab<T extends string>(selected: T, visible: readonly T[]): T | null {
  if (visible.includes(selected)) return selected;
  return visible[0] ?? null;
}
