import { navigationGroups, navigationParents } from '@/config/navigationGroups';
import { navParentChain } from '@/lib/navTree';

/**
 * #1070 §1 — what a feature flag is **called** on the Feature Flags page.
 *
 * The names are deliberately not this module's. The navigation already declares
 * a label for every section it gates, beside the `featureKey` it gates it by
 * (`config/navigationGroups.ts`), so a flag reads exactly what the sidebar reads
 * and a section renamed there lands here with it — which is why `nutrition`
 * answers *Nutrition & Goals* without this file naming it, #948 §1 having
 * renamed the group and left the key alone. The rename is display-only by
 * construction: nothing here writes a `feature_flags` row, and the page keeps
 * printing the key itself beside the label.
 *
 * A key the navigation does not gate keeps the short key the page showed before
 * — the `member_web.*` flags, which gate the Members App rather than this one,
 * and any root with no group — because inventing copy for it would be a second
 * place deciding a section's name.
 *
 * The **first** declaration of a key wins: two navigation items may share one
 * key (Personal Goals and Assigned Personal Goals both gate on
 * `nutrition.personal_goals`), and a flag is one row, so it takes the name of
 * the section the sidebar lists first rather than a joined pair.
 */
const LABEL_KEYS: Map<string, string> = (() => {
  const map = new Map<string, string>();
  // #1819: a parent that names a flag (Organization → `organization`) labels it
  // before the group it gates (General), so the flag keeps the name of the
  // entry the sidebar lists it under rather than its first category.
  for (const parent of navigationParents) {
    if (parent.featureKey && !map.has(parent.featureKey)) map.set(parent.featureKey, parent.labelKey);
  }
  for (const group of navigationGroups) {
    if (group.featureKey && !map.has(group.featureKey)) map.set(group.featureKey, group.labelKey);
    for (const item of group.items) {
      if (item.featureKey && !map.has(item.featureKey)) map.set(item.featureKey, item.labelKey);
      // #3731: a page's tabs are flags too, named as the tab strip names them. The card's come
      // first: Assigned Staff is a tab of both the Member card and the page, behind one flag (#4840).
      for (const tab of [...(item.cardTabs ?? []), ...(item.tabs ?? [])]) {
        if (!map.has(tab.featureKey)) map.set(tab.featureKey, tab.labelKey);
      }
    }
  }
  return map;
})();

/**
 * The Members App's in-page tabs, each a child flag of the Member Web section
 * that gates its page, in the order their strips draw them: #3728's three My
 * Products sections and #3731 stage 4's My Training and My Bookings tabs. The
 * Members App declares them (`apps/member/src/lib/memberWebTabs.ts`,
 * `membersAppFeatures.ts`) and this app cannot import it, so
 * `api/src/test/member-web-tab-flags.unit.test.ts` keeps the two lists and the
 * seeding migrations in step. Named `feature_flags.flag_<key with dots as _>`.
 */
export const MEMBER_WEB_TAB_FLAGS = [
  'member_web.my_products.plan',
  'member_web.my_products.progress',
  'member_web.my_bookings.upcoming',
  'member_web.my_bookings.past',
  'member_web.my_membership.professional_services',
  'member_web.my_membership.payments',
  'member_web.my_membership.purchases',
] as const;
const MEMBER_WEB_TAB_FLAG_SET = new Set<string>(MEMBER_WEB_TAB_FLAGS);
/** Above every navigation position, so a tab flag never interleaves with one. */
const MEMBER_WEB_TAB_ORDER_BASE = 1_000_000;

/** The locale key a feature flag's display name resolves through, or `null`. */
export function featureFlagLabelKey(featureKey: string): string | null {
  // #2227: a Members App flag named after the section it gates.
  if (featureKey === 'member_web.my_products') return 'feature_flags.flag_member_web_my_products';
  // #3728 / #3731 stage 4: the Members App's tabs, nested under the flag that gates their page.
  if (MEMBER_WEB_TAB_FLAG_SET.has(featureKey)) return `feature_flags.flag_${featureKey.replace(/\./g, '_')}`;
  return LABEL_KEYS.get(featureKey) ?? null;
}

/** The last segment of a dot-separated feature key — the page's own fallback. */
export function featureKeyShortName(featureKey: string): string {
  const parts = featureKey.split('.');
  return parts[parts.length - 1];
}

/**
 * #1819 — where a root flag sits in the sidebar's hierarchy, so the Feature
 * Flags page lists the roots in navigation order and names the parent entries
 * that hold them, outermost first (Organization, then Finance, #4850). Flag identifiers and their values are
 * untouched: this is ordering and a heading, never a stored grouping.
 *
 * A root the navigation does not gate (the `member_web.*` flags, anything new)
 * has no position and sorts after the navigation's, alphabetically — the order
 * the page used before the hierarchy.
 */
export function featureFlagNavPosition(root: string): { order: number; parentLabelKeys: string[] } {
  const index = navigationGroups.findIndex((g) => g.featureKey === root);
  if (index < 0) return { order: Number.MAX_SAFE_INTEGER, parentLabelKeys: [] };
  const chain = navParentChain(navigationGroups[index].parentId, navigationParents);
  return { order: index, parentLabelKeys: chain.map((parent) => parent.labelKey) };
}

/**
 * #4850 — the headings to print above a root, given the parents of the root
 * before it: only the ones that root was not already under, each at its depth.
 */
export function featureFlagHeadings(
  previous: string[],
  current: string[],
): { labelKey: string; depth: number }[] {
  const firstNew = current.findIndex((labelKey, depth) => previous[depth] !== labelKey);
  if (firstNew < 0) return [];
  return current.slice(firstNew).map((labelKey, i) => ({ labelKey, depth: firstNew + i }));
}

/**
 * #4828 — the keys of the sections declared before their page exists
 * (`NavItem.planned`), and of a group holding nothing else. The Feature Flags page
 * marks them, so a flag that shows nothing yet does not read as a broken one.
 */
const PLANNED_KEYS: Set<string> = new Set(
  navigationGroups.flatMap((group) => [
    ...(group.featureKey && group.items.every((item) => item.planned) ? [group.featureKey] : []),
    ...group.items.flatMap((item) => (item.planned && item.featureKey ? [item.featureKey] : [])),
  ]),
);

export function isPlannedFeatureFlag(featureKey: string): boolean {
  return PLANNED_KEYS.has(featureKey);
}

/**
 * #2155 — the position of a flag among its siblings: the order the sidebar
 * lists the item that gates it. The first item declaring a key wins (as in
 * `featureFlagLabelKey`), so two items sharing one flag yield one position.
 * A key no item gates has no position and sorts after the gated ones,
 * alphabetically. Ordering only — nothing is renamed, re-keyed or moved
 * between parents.
 */
const ITEM_ORDER: Map<string, number> = (() => {
  const map = new Map<string, number>();
  let index = 0;
  for (const group of navigationGroups) {
    for (const item of group.items) {
      if (item.featureKey && !map.has(item.featureKey)) map.set(item.featureKey, index);
      index += 1;
      // #3731: tab flags follow the strip's order.
      for (const tab of [...(item.cardTabs ?? []), ...(item.tabs ?? [])]) {
        if (!map.has(tab.featureKey)) map.set(tab.featureKey, index);
        index += 1;
      }
    }
  }
  return map;
})();

export function featureFlagItemOrder(featureKey: string): number {
  // #3731 stage 4: a Members App tab flag follows its strip's order.
  const tabIndex = (MEMBER_WEB_TAB_FLAGS as readonly string[]).indexOf(featureKey);
  if (tabIndex >= 0) return MEMBER_WEB_TAB_ORDER_BASE + tabIndex;
  return ITEM_ORDER.get(featureKey) ?? Number.MAX_SAFE_INTEGER;
}

/** Comparator for sibling flags: sidebar order first, then the key. */
export function compareFeatureFlagSiblings(a: string, b: string): number {
  return featureFlagItemOrder(a) - featureFlagItemOrder(b) || a.localeCompare(b);
}
