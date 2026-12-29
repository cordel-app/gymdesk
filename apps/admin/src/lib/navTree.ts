import type { NavGroup, NavParent } from '@/config/navigationGroups';
import { navGroupContainsActivePath } from '@/lib/sidebarCollapse';

/**
 * #1819 — how the flat, already permission- and flag-filtered group list becomes
 * the sidebar's first level.
 *
 * JSX-free, like `sidebarCollapse.ts`. Nesting is **presentation only**:
 * `filterNavGroups()` has already decided which groups this role may see with
 * their own `module` and `featureKey`, and this module only arranges what is
 * left. A parent therefore appears exactly when one of its children does, and
 * it grants nothing — hiding a link is never an authorization mechanism.
 */

export type NavEntry =
  | { kind: 'group'; group: NavGroup }
  | { kind: 'parent'; parent: NavParent; children: NavEntry[] };

/**
 * Groups without a `parentId` stay first-level entries in their declared order;
 * each parent is placed where its first visible child was, holding its children
 * in their declared order. A parent may itself be inside another one (#4850:
 * Finance, inside Organization). A `parentId` naming no known parent leaves its
 * entry first-level rather than silently dropped.
 */
export function buildNavEntries(groups: NavGroup[], parents: NavParent[]): NavEntry[] {
  const known = new Map(parents.map((p) => [p.id, p]));
  const entries: NavEntry[] = [];
  const placed = new Map<string, NavEntry[]>();

  /** The list an entry naming `parentId` goes in, placing the parent on first use. */
  function listFor(parentId: string | undefined): NavEntry[] {
    const parent = parentId ? known.get(parentId) : undefined;
    if (!parent) return entries;
    let children = placed.get(parent.id);
    if (!children) {
      children = [];
      placed.set(parent.id, children);
      listFor(parent.parentId).push({ kind: 'parent', parent, children });
    }
    return children;
  }

  for (const group of groups) listFor(group.parentId).push({ kind: 'group', group });
  return entries;
}

/** The parents holding an entry that names `parentId`, outermost first. */
export function navParentChain(parentId: string | undefined, parents: NavParent[]): NavParent[] {
  const parent = parentId ? parents.find((p) => p.id === parentId) : undefined;
  return parent ? [...navParentChain(parent.parentId, parents), parent] : [];
}

/** The key a parent's expanded state is stored under, apart from the groups'. */
export function parentExpandedKey(parentId: string): string {
  return `parent:${parentId}`;
}

/** Is the open page inside any of the parent's groups, at any depth? Items are locale-resolved. */
export function parentContainsActivePath(children: NavEntry[], pathname: string): boolean {
  return children.some((child) => (child.kind === 'parent'
    ? parentContainsActivePath(child.children, pathname)
    : navGroupContainsActivePath(child.group, pathname)));
}

/**
 * The expanded-state keys that must be open for `pathname` to be visible: the
 * group holding the page and every parent around it. The
 * sidebar only ever *adds* these, so a category the user opened stays open
 * while they navigate within it.
 */
export function expandedKeysForPath(
  groups: Pick<NavGroup, 'id' | 'items' | 'parentId'>[],
  parents: NavParent[],
  pathname: string,
): string[] {
  const keys: string[] = [];
  for (const group of groups) {
    if (!navGroupContainsActivePath(group, pathname)) continue;
    keys.push(group.id);
    keys.push(...navParentChain(group.parentId, parents).map((parent) => parentExpandedKey(parent.id)));
  }
  return keys;
}
