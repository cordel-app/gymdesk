import { isFeatureFlagOn } from '@/lib/featureFlagAccess';
import { AppModule, RoleSet, canAccessModule } from './permissions';
import type { NavIconName } from '@/components/icons/navIconNames';
import { MEMBER_TABS } from '@/app/[locale]/members/memberTabs';
import { LIBRARY_TABS } from '@/components/goalLibrary/goalProfile';
import { TAX_COMPLIANCE_FEATURE_KEY, TAX_COMPLIANCE_TABS } from '@/app/[locale]/tax-compliance/taxComplianceView';

export interface NavItem {
  href: string;
  labelKey: string;
  /** Stable dot-separated feature key — if flags[featureKey] is false, item is hidden. */
  featureKey?: string;
  requiredRole?: 'superadmin';
  /**
   * #4828: the section is declared (its flag, name and place) but has no page yet.
   * The Feature Flags page lists it; the sidebar never does, for any role, so
   * nothing links to a route that does not exist. Dropped when its page ships.
   */
  planned?: boolean;
  children?: NavItem[];
  /** Draw a divider line above this item (visual grouping within a nav group). */
  separatorAbove?: boolean;
  /**
   * #1749: other pages that live inside this item (a tab of its page), so the
   * item and its group read as active there without a second sidebar entry.
   */
  alsoActiveFor?: string[];
  /**
   * #3731: the tabs this item's page shows, in strip order. Each tab carries
   * its own child feature flag (a key under the item's section), so the Feature
   * Flags page lists it, the strip hides it and its route refuses to render it
   * when the flag (or an ancestor) is off. Declared here, beside the item, so a
   * tab cannot exist without a flag (`nav-tab-flags.test.ts`).
   */
  tabs?: NavTab[];
  /**
   * #3731 stage 2: tabs drawn inside the page's expanded card rather than as
   * routes (the Member card). Each is a child flag of the item's own key, named
   * and ordered on the Feature Flags page from here; the page itself decides
   * visibility from its own declaration (`memberTabs.ts`), which this list is.
   */
  cardTabs?: NavCardTab[];
}

/** #3731 stage 2: one tab of an item's card — no route, its own flag. */
export interface NavCardTab {
  featureKey: string;
  /** Fully qualified locale key (namespace included). */
  labelKey: string;
}

/** #3731: one tab of a navigation item's page — its own route and its own flag. */
export interface NavTab {
  id: string;
  href: string;
  labelKey: string;
  featureKey: string;
  /** A tab whose page needs another module than its section's (Activities: ORGANIZATION). */
  module?: AppModule;
  /** #4840: shown only while the gym limits its trainers and nutritionists to their own Members. */
  onlyWhenMembersLimited?: boolean;
}

export interface NavGroup {
  id: string;
  labelKey: string;
  /**
   * #884: the icon shown beside this first-level entry, drawn by `NAV_ICONS`.
   * Required, so a group added later cannot reach the sidebar without one.
   */
  icon: NavIconName;
  /** Stable dot-separated feature key — if flags[featureKey] is false, entire group is hidden. */
  featureKey?: string;
  /** Module-based access gate: show when the user's role canAccessModule(module). */
  module?: AppModule;
  /** Explicit role gate — only used for superadmin-only groups. */
  requiredRole?: 'superadmin';
  /**
   * #1020: draw a divider above this first-level section, heavier than the
   * hairline `NavItem.separatorAbove` draws inside a section. It is declared
   * here, with the rest of the navigation, so the sidebar never branches on a
   * group's id or label to decide how it looks (#884's rule for the icons).
   * The first visible section never draws one — a leading rule separates a
   * section from nothing.
   */
  separatorAbove?: boolean;
  /**
   * #1453: the group is a single page. Its header links straight to
   * `items[0].href` — no chevron, no submenu — so it needs exactly one item.
   */
  directLink?: boolean;
  /**
   * #1819: the id of the `navigationParents` entry this group is listed under.
   * Nesting is presentation only — the group keeps its own `module` and
   * `featureKey`, so `filterNavGroups` and every permission/flag check read
   * exactly what they read before the Organization entry existed.
   */
  parentId?: string;
  /**
   * #1819: a hairline above this group inside its parent (the Settings
   * category is set apart at the bottom of Organization). Not
   * `separatorAbove`, which is the heavier first-level rule only Cordel draws.
   */
  nestedSeparatorAbove?: boolean;
  items: NavItem[];
}

/**
 * #1819: a sidebar entry that only holds other groups. It is not a page, gates
 * nothing and appears exactly when one of its children does. First-level, or
 * inside another parent when it names one (`parentId`, #4850).
 * `featureKey` is **not** used to hide it: it names the existing `organization`
 * flag for the Feature Flags page's labels (the flag that gates the General
 * category), so the key and its identifier stay untouched.
 */
export interface NavParent {
  id: string;
  labelKey: string;
  icon: NavIconName;
  featureKey?: string;
  /** #4850: the parent this one is listed under (Finance, inside Organization). */
  parentId?: string;
}

export const navigationParents: NavParent[] = [
  { id: 'organization', labelKey: 'nav.groups.organization', icon: 'building', featureKey: 'organization' },
  // #4828: Finance names no flag of its own; each group under it has one.
  { id: 'finance', labelKey: 'nav.groups.finance', icon: 'banknote', parentId: 'organization' },
];

export const navigationGroups: NavGroup[] = [
  // #1367: Home is the first entry of the sidebar. It belongs to no module — any
  // staff role may open it; the page and its endpoint show only the sections the
  // role's modules allow.
  {
    id: 'home',
    labelKey: 'nav.groups.home',
    icon: 'home',
    directLink: true,
    items: [
      {
        href: '/{{locale}}/home',
        labelKey: 'nav.home',
      },
    ],
  },
  {
    id: 'membership',
    labelKey: 'nav.groups.membership',
    icon: 'users',
    featureKey: 'membership',
    module: 'MEMBERS',
    // #1454: Members is a single page in the main menu; the Membership
    // dashboard is gone.
    directLink: true,
    items: [
      {
        href: '/{{locale}}/members',
        labelKey: 'nav.members',
        featureKey: 'membership.members',
        // #3731 stage 2: every Member card tab is a child flag of the item.
        alsoActiveFor: ['/{{locale}}/members/assigned-staff'],
        // #4840: the page's own tabs; a card tab is inside an expanded Member.
        tabs: [
          { id: 'members', href: '/{{locale}}/members', labelKey: 'nav.members', featureKey: 'membership.members' },
          { id: 'assigned_staff', href: '/{{locale}}/members/assigned-staff', labelKey: 'nav.assigned_staff', featureKey: 'membership.members.assigned_staff', onlyWhenMembersLimited: true },
        ],
        cardTabs: MEMBER_TABS.map((tab) => ({ featureKey: tab.featureKey, labelKey: `members.${tab.labelKey}` })),
      },
    ],
  },
  {
    id: 'calendar',
    labelKey: 'nav.groups.calendar',
    icon: 'calendar',
    featureKey: 'calendar',
    module: 'CALENDAR',
    // #1770: Calendar is a single page in the main menu; Activities and
    // Operating Hours are tabs of it (CalendarSectionTabs).
    directLink: true,
    items: [
      {
        href: '/{{locale}}/calendar',
        labelKey: 'nav.calendar',
        featureKey: 'calendar.calendar',
        // #1749: Activities is a tab of the Calendar page, not a sidebar entry.
        alsoActiveFor: ['/{{locale}}/activity-types', '/{{locale}}/calendar/operating-hours'],
        // #3731: each tab is a child flag of the Calendar section.
        tabs: [
          { id: 'calendar', href: '/{{locale}}/calendar', labelKey: 'nav.calendar', featureKey: 'calendar.calendar' },
          { id: 'activities', href: '/{{locale}}/activity-types', labelKey: 'nav.activity_types', featureKey: 'calendar.activities', module: 'ORGANIZATION' },
          { id: 'operating_hours', href: '/{{locale}}/calendar/operating-hours', labelKey: 'nav.operating_hours', featureKey: 'calendar.operating_hours' },
        ],
      },
    ],
  },
  {
    id: 'general',
    labelKey: 'nav.groups.general',
    icon: 'building',
    featureKey: 'organization',
    module: 'ORGANIZATION',
    parentId: 'organization',
    items: [
      {
        href: '/{{locale}}/organization',
        labelKey: 'nav.dashboard',
      },
      {
        href: '/{{locale}}/staff',
        labelKey: 'nav.staff',
        featureKey: 'organization.staff',
        alsoActiveFor: ['/{{locale}}/staff/assigned-members'],
        // #4840: the second one names Members, so it also needs their module.
        tabs: [
          { id: 'staff', href: '/{{locale}}/staff', labelKey: 'nav.staff', featureKey: 'organization.staff' },
          { id: 'assigned_members', href: '/{{locale}}/staff/assigned-members', labelKey: 'nav.assigned_members', featureKey: 'organization.staff.assigned_members', module: 'MEMBERS', onlyWhenMembersLimited: true },
        ],
      },
      {
        href: '/{{locale}}/centers',
        labelKey: 'nav.centers',
        featureKey: 'organization.centers',
      },
      {
        href: '/{{locale}}/spaces',
        labelKey: 'nav.spaces',
        featureKey: 'organization.spaces',
      },
      {
        href: '/{{locale}}/professional-services',
        labelKey: 'nav.professional_services',
        featureKey: 'organization.professional_services',
      },
    ],
  },
  {
    id: 'training',
    labelKey: 'nav.groups.training',
    icon: 'dumbbell',
    featureKey: 'training',
    module: 'TRAINING',
    parentId: 'organization',
    items: [
      {
        href: '/{{locale}}/training',
        labelKey: 'nav.dashboard',
      },
      {
        href: '/{{locale}}/exercises',
        labelKey: 'nav.exercises',
        featureKey: 'training.exercises',
      },
      {
        href: '/{{locale}}/workout-templates',
        labelKey: 'nav.workout_templates',
        featureKey: 'training.workout_templates',
      },
      {
        href: '/{{locale}}/training-plan-templates',
        labelKey: 'nav.training_plan_templates',
        featureKey: 'training.training_plan_templates',
      },
      {
        href: '/{{locale}}/training-plans',
        labelKey: 'nav.training_plans',
        featureKey: 'training.training_plans',
        separatorAbove: true,
      },
    ],
  },
  {
    // #948 §1: the group reads **Nutrition & Goals**. It is a navigation label and
    // nothing else — the id, the module, the feature keys and every existing
    // item's href are deliberately unchanged (§2), and Personal Goals shares the
    // group for navigation only: there is no business relationship between the two
    // domains (§8).
    id: 'nutrition',
    labelKey: 'nav.groups.nutrition',
    icon: 'apple',
    featureKey: 'nutrition',
    module: 'NUTRITION',
    parentId: 'organization',
    items: [
      {
        href: '/{{locale}}/nutrition',
        labelKey: 'nav.dashboard',
      },
      {
        href: '/{{locale}}/nutrition/nutrition-library',
        labelKey: 'nav.nutrition_library',
        featureKey: 'nutrition.nutrition_library',
        // #3731 stage 3: Foods and Nutrition Goals are child flags of the item.
        cardTabs: LIBRARY_TABS.map((tab) => ({ featureKey: tab.featureKey, labelKey: `goal_library.${tab.labelKey}` })),
      },
      {
        href: '/{{locale}}/nutrition/nutrition-plan-templates',
        labelKey: 'nav.nutrition_plan_templates',
        featureKey: 'nutrition.nutrition_plan_templates',
      },
      {
        href: '/{{locale}}/nutrition/nutrition-plans',
        labelKey: 'nav.nutrition_plans',
        // #4672: no divider above it — the Personal Goals rule below is the
        // one divider around Assigned Nutrition Plans.
        featureKey: 'nutrition.nutrition_plans',
      },
      {
        // #948 §3/§9: its own section rather than a tab of the Nutrition Library.
        // The href is **not** under `/nutrition/` — a Personal Goal does not depend
        // on Nutrition and is a different entity (§8) — and its feature key is its
        // own, so hiding the Nutrition Library cannot hide it.
        href: '/{{locale}}/personal-goals',
        labelKey: 'nav.personal_goals',
        featureKey: 'nutrition.personal_goals',
        separatorAbove: true,
      },
      {
        // #948 §4/§9: the goals members actually hold, beside the library that
        // offers them. Same feature key — a gym that hid Personal Goals hid the
        // goals its members hold with them — and the href is outside `/nutrition/`
        // for the reason the catalogue's is (§8).
        href: '/{{locale}}/assigned-personal-goals',
        labelKey: 'nav.assigned_personal_goals',
        featureKey: 'nutrition.personal_goals',
      },
    ],
  },
  // #4828: Finance. A `planned` item has its flag, name and place declared before its
  // page exists; it reaches the sidebar when the ticket that ships the page drops the mark.
  {
    id: 'finance_dashboard',
    labelKey: 'nav.groups.finance_dashboard',
    icon: 'chart',
    featureKey: 'finance.dashboard',
    module: 'FINANCIALS',
    parentId: 'finance',
    directLink: true,
    items: [
      {
        href: '/{{locale}}/finance/dashboard',
        labelKey: 'nav.dashboard',
        featureKey: 'finance.dashboard',
        planned: true,
      },
    ],
  },
  {
    // Finance → Income. The id, the module and the `payments.*` keys are the ones it
    // had as Payments & Billing: they also gate the Member card and the API routes.
    id: 'payments',
    labelKey: 'nav.groups.payments',
    icon: 'creditCard',
    featureKey: 'payments',
    module: 'PAYMENTS',
    parentId: 'finance',
    items: [
      {
        href: '/{{locale}}/payments/dashboard',
        labelKey: 'nav.dashboard',
        featureKey: 'payments.dashboard',
      },
      {
        href: '/{{locale}}/payments/billing-events',
        labelKey: 'nav.billing_events',
        featureKey: 'payments.billing_events',
      },
      {
        // #3613: every purchase of the gym. Gated on the key `GET /payments/purchases` is mounted behind.
        href: '/{{locale}}/payments/purchases',
        labelKey: 'nav.purchases',
        featureKey: 'payments.transactions',
      },
      {
        // #4828 stage 2: every invoice the gym has issued.
        href: '/{{locale}}/payments/invoices',
        labelKey: 'nav.invoices',
        featureKey: 'payments.invoices',
      },
    ],
  },
  {
    id: 'finance_expenses',
    labelKey: 'nav.groups.finance_expenses',
    icon: 'receipt',
    featureKey: 'finance.expenses',
    module: 'FINANCIALS',
    parentId: 'finance',
    items: [
      {
        // #4828 stage 3: who the gym buys from.
        href: '/{{locale}}/finance/suppliers',
        labelKey: 'nav.suppliers',
        featureKey: 'finance.expenses.suppliers',
      },
      {
        // #4833 stage 2: what the gym spends.
        href: '/{{locale}}/finance/expenses',
        labelKey: 'nav.expenses',
        featureKey: 'finance.expenses.expenses',
        alsoActiveFor: ['/{{locale}}/finance/expenses/recurring'],
        // #4833 stage 4: the templates of the expenses that repeat, behind a flag of their own.
        tabs: [
          { id: 'expenses', href: '/{{locale}}/finance/expenses', labelKey: 'nav.expenses', featureKey: 'finance.expenses.expenses' },
          { id: 'recurring_expenses', href: '/{{locale}}/finance/expenses/recurring', labelKey: 'nav.recurring_expenses', featureKey: 'finance.expenses.expenses.recurring' },
        ],
      },
      {
        href: '/{{locale}}/finance/supplier-invoices',
        labelKey: 'nav.supplier_invoices',
        featureKey: 'finance.expenses.supplier_invoices',
        planned: true,
      },
    ],
  },
  {
    id: 'finance_treasury',
    labelKey: 'nav.groups.finance_treasury',
    icon: 'landmark',
    featureKey: 'finance.treasury',
    module: 'FINANCIALS',
    parentId: 'finance',
    items: [
      {
        href: '/{{locale}}/finance/bank-accounts',
        labelKey: 'nav.bank_accounts',
        featureKey: 'finance.treasury.bank_accounts',
        planned: true,
      },
      {
        href: '/{{locale}}/finance/reconciliation',
        labelKey: 'nav.reconciliation',
        featureKey: 'finance.treasury.reconciliation',
        planned: true,
      },
      {
        href: '/{{locale}}/finance/reports',
        labelKey: 'nav.financial_reports',
        featureKey: 'finance.treasury.financial_reports',
        planned: true,
      },
    ],
  },
  {
    id: 'finance_tax',
    labelKey: 'nav.groups.finance_tax',
    icon: 'percent',
    featureKey: 'finance.tax',
    module: 'FINANCIALS',
    parentId: 'finance',
    items: [
      {
        href: '/{{locale}}/financials/taxes',
        labelKey: 'nav.taxes',
        featureKey: 'finance.tax.taxes',
      },
      {
        href: '/{{locale}}/finance/tax-reports',
        labelKey: 'nav.tax_reports',
        featureKey: 'finance.tax.tax_reports',
        planned: true,
      },
      {
        href: '/{{locale}}/finance/verifactu',
        labelKey: 'nav.verifactu',
        featureKey: 'finance.tax.verifactu',
        planned: true,
      },
    ],
  },
  {
    // #4828, #4850: Plans, Products & Promotions sits beside Finance inside Organization,
    // not in it. Its id and its `financials.*` keys are unchanged.
    id: 'financials',
    labelKey: 'nav.groups.financials',
    icon: 'tag',
    featureKey: 'financials',
    module: 'FINANCIALS',
    parentId: 'organization',
    items: [
      {
        href: '/{{locale}}/financials',
        labelKey: 'nav.dashboard',
      },
      {
        href: '/{{locale}}/plans',
        labelKey: 'nav.plans',
        featureKey: 'financials.plans',
      },
      {
        href: '/{{locale}}/promotions',
        labelKey: 'nav.promotions',
        featureKey: 'financials.promotions',
      },
      {
        href: '/{{locale}}/financials/products',
        labelKey: 'nav.products',
        featureKey: 'financials.products',
      },
      {
        href: '/{{locale}}/financials/assigned-plans',
        labelKey: 'nav.assigned_plans',
        featureKey: 'financials.assigned_plans',
      },
      // #636: Payment Providers moved to the Cordel group — they are platform-wide
      // configuration, and a gym only picks one of them. Its `financials.payment_providers`
      // feature flag is dropped by migration 175.
    ],
  },
  {
    id: 'system',
    labelKey: 'nav.groups.system',
    icon: 'sliders',
    featureKey: 'system',
    module: 'SYSTEM',
    parentId: 'organization',
    nestedSeparatorAbove: true,
    items: [
      {
        href: '/{{locale}}/audit',
        labelKey: 'nav.audit',
        featureKey: 'system.audit',
      },
      {
        href: '/{{locale}}/themes',
        labelKey: 'nav.themes',
        featureKey: 'system.themes',
      },
      {
        href: '/{{locale}}/localization',
        labelKey: 'nav.localization',
      },
      {
        // #3801: the gym's own settings; its first is the Default Welcome Message.
        href: '/{{locale}}/gym-settings',
        labelKey: 'nav.gym_settings',
      },
      {
        // #2647: the gym's fiscal identity and tax-compliance configuration.
        href: '/{{locale}}/tax-compliance',
        labelKey: 'nav.tax_compliance',
        // #3731 stage 3: the section had no flag; it has one now, and each of
        // its tabs is a child flag of it.
        featureKey: TAX_COMPLIANCE_FEATURE_KEY,
        cardTabs: TAX_COMPLIANCE_TABS.map((tab) => ({ featureKey: tab.featureKey, labelKey: `tax_compliance.${tab.labelKey}` })),
      },
      {
        href: '/{{locale}}/recycle-bin',
        labelKey: 'nav.recycle_bin',
        featureKey: 'system.recycle_bin',
      },
      // #1052: Website Integration is administered from Cordel → Gyms → [Gym]
      // now — it is the platform's screen, on the card of the gym it belongs to,
      // rather than an item of the gym's own Configuration group.
    ],
  },
  {
    id: 'cordel',
    labelKey: 'nav.groups.cordel',
    icon: 'shield',
    requiredRole: 'superadmin',
    // #1020: the platform's own administration, set apart from the gym's
    // sections above it.
    separatorAbove: true,
    items: [
      {
        href: '/{{locale}}/system/gyms',
        labelKey: 'nav.gyms',
      },
      {
        href: '/{{locale}}/system/themes',
        labelKey: 'nav.base_themes',
      },
      {
        href: '/{{locale}}/system/users',
        labelKey: 'nav.system_users',
      },
      {
        href: '/{{locale}}/system/orphaned-accounts',
        labelKey: 'nav.orphaned_accounts',
      },
      {
        href: '/{{locale}}/cordel/audit',
        labelKey: 'nav.audit',
      },
      {
        href: '/{{locale}}/cordel/payment-providers',
        labelKey: 'nav.payment_providers',
      },
      {
        // #1663: the platform's catalogue of payment methods.
        href: '/{{locale}}/cordel/base-payment-methods',
        labelKey: 'nav.base_payment_methods',
      },
      {
        // #1822: the templates for the Products a new gym starts with.
        href: '/{{locale}}/cordel/base-products',
        labelKey: 'nav.base_products',
      },
      {
        // #1817: the platform's catalogue of Professional Services.
        href: '/{{locale}}/cordel/base-professional-services',
        labelKey: 'nav.base_professional_services',
      },
      {
        href: '/{{locale}}/cordel/feature-flags',
        labelKey: 'nav.feature_flags',
        separatorAbove: true,
      },
      {
        // #1077: the published test builds of the mobile apps — platform-wide, so it
        // belongs here and not in any one gym's card.
        href: '/{{locale}}/cordel/mobile-builds',
        labelKey: 'nav.mobile_builds',
      },
      {
        // #1996: the execution history of the system jobs.
        href: '/{{locale}}/cordel/jobs',
        labelKey: 'nav.jobs',
      },
      {
        // #2952: export and import the platform catalogues as a ZIP, by slug.
        href: '/{{locale}}/cordel/transfer',
        labelKey: 'nav.transfer',
      },
      {
        href: '/{{locale}}/cordel/nutrition-library',
        labelKey: 'nav.base_nutrition_library',
        separatorAbove: true,
      },
      {
        href: '/{{locale}}/cordel/nutrition-plan-templates',
        labelKey: 'nav.base_nutrition_plan_templates',
      },
      {
        // #3328: the platform's catalogue of meals, the source of a nutrition plan's meals.
        href: '/{{locale}}/cordel/base-meals',
        labelKey: 'nav.base_meals',
      },
      {
        // #948 §5: Base Personal Goals, the System-level catalogue the gym-level
        // Personal Goals library reads — its own Cordel section, separated from
        // the Base Nutrition pair above because the two are independent system
        // entities (§8).
        href: '/{{locale}}/cordel/personal-goals',
        labelKey: 'nav.base_personal_goals',
        separatorAbove: true,
      },
      {
        href: '/{{locale}}/cordel/exercises',
        labelKey: 'nav.base_exercises',
        separatorAbove: true,
      },
      {
        // #1368 stage 3: the global muscle catalogue and its images.
        href: '/{{locale}}/cordel/muscles',
        labelKey: 'nav.base_muscles',
      },
      {
        href: '/{{locale}}/cordel/workout-templates',
        labelKey: 'nav.base_workout_templates',
      },
      {
        href: '/{{locale}}/cordel/training-plan-templates',
        labelKey: 'nav.base_training_plan_templates',
      },
    ],
  },
];

export function filterNavGroups(
  groups: NavGroup[],
  userRole: RoleSet | 'superadmin',
  flags: Record<string, boolean> = {},
): NavGroup[] {
  const isSuperadmin = userRole === 'superadmin';

  return groups
    .filter((group) => {
      if (group.requiredRole === 'superadmin') return isSuperadmin;
      if (group.module) {
        if (!isSuperadmin && !canAccessModule(userRole, group.module)) return false;
      }
      if (!isSuperadmin && group.featureKey && flags[group.featureKey] === false) return false;
      return true;
    })
    .map((group) => ({
      ...group,
      items: group.items
        .filter((item) => {
          if (item.planned) return false;
          if (item.requiredRole === 'superadmin') return isSuperadmin;
          // #3731: an item with tabs is decided by its tabs, so turning the
          // first tab off keeps the others reachable.
          if (item.tabs) return visibleNavTabs(item.tabs, userRole, flags).length > 0;
          if (!isSuperadmin && item.featureKey && flags[item.featureKey] === false) return false;
          return true;
        })
        .map((item) => {
          if (!item.tabs) return item;
          const first = visibleNavTabs(item.tabs, userRole, flags)[0];
          return first.href === item.href ? item : { ...item, href: first.href };
        }),
    }))
    .filter((group) => group.items.length > 0);
}

/**
 * #3731 — the tabs of an item's page this user may see, in strip order: a
 * tab is hidden when its flag or an ancestor's is off (`isFeatureFlagOn()`, as
 * its route is refused) or its module is not readable. A
 * superadmin sees every tab, as they see every sidebar entry.
 *
 * #4840: a tab that depends on the gym's setting is hidden from everyone while the
 * setting is off. The sidebar never says it is on: it links to a page's first tab,
 * which is never one of these.
 */
export function visibleNavTabs(
  tabs: NavTab[],
  userRole: RoleSet | 'superadmin',
  flags: Record<string, boolean> = {},
  { membersLimited = false }: { membersLimited?: boolean } = {},
): NavTab[] {
  return tabs.filter((tab) => {
    if (tab.onlyWhenMembersLimited && !membersLimited) return false;
    if (userRole === 'superadmin') return true;
    if (tab.module && !canAccessModule(userRole as RoleSet, tab.module)) return false;
    return isFeatureFlagOn(flags, tab.featureKey);
  });
}

/** #3731 — every tab declared by the navigation, each with the item it belongs to. */
export function allNavTabs(groups: NavGroup[] = navigationGroups): NavTab[] {
  return groups.flatMap((group) => group.items.flatMap((item) => item.tabs ?? []));
}
