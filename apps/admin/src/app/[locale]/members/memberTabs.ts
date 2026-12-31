/**
 * #961 — the Member card's five work areas, declared once.
 *
 * Expanding a Member used to render ten sections as one very long column. The
 * ticket splits them into parallel tabs, and this module is the one place that
 * says **which tabs exist, in what order, and which sections belong to each** —
 * a property of the declaration rather than of the JSX, exactly as
 * `PLAN_SECTION_ORDER` is for the Membership Plan card (#816). Moving a section
 * between tabs is a one-line change here and a failing test, not a review
 * comment.
 *
 * The section keys are the `members.section_*` locale keys the card already
 * rendered, so this is a layout declaration and nothing else: no section
 * changed what it reads, writes or gates on (#961 "Preserve existing
 * functionality").
 *
 * Two of the mappings are a thread's answer rather than this module's:
 *
 * * **Membership Plans is Products & Services', and first in it** — #1051
 *   moved it out of Profile, which is where #961 §1 had put it ("what the
 *   Member *is* rather than what they bought"). The later ticket is explicit
 *   that the Member's assigned plans are managed from Products & Services, so
 *   this declaration is the whole of that move: the section reads, writes and
 *   gates on exactly what it did.
 * * **Everything else was already Products & Services'** — the Billing
 *   Simulation, the Billing Events ledger, the Session Packages and the PT
 *   Class Slots, per #961's `Q2` answer ("All sections in the table to Products
 *   & Services"). They keep the relative order the single column had.
 */

import { isFeatureFlagOn } from '@/lib/featureFlagAccess';

export const MEMBER_TAB_IDS = [
  'profile',
  'family',
  'assigned_staff',
  'products_services',
  'bookings',
  'professional_services',
  'nutrition',
  'personal_goals',
  'training_plan',
  'progress',
  'payments',
  'purchases',
] as const;

export type MemberTabId = (typeof MEMBER_TAB_IDS)[number];

/** A `members.section_*` locale key — the heading of one section of the card. */
export type MemberSectionKey =
  | 'section_profile'
  | 'section_account'
  | 'section_center_access'
  | 'section_family'
  | 'section_assigned_staff'
  | 'section_membership_plan'
  | 'section_billing_event_simulation'
  | 'section_recurring_products'
  | 'section_additional_services'
  | 'section_pt_slots'
  | 'section_bookings'
  | 'section_professional_services'
  | 'section_nutrition_plans'
  | 'section_personal_goals'
  | 'section_training_plans'
  | 'section_progress'
  | 'section_payments'
  | 'section_purchases'
  | 'section_mandatory_products';

export interface MemberTab {
  id: MemberTabId;
  /** Resolved in the `members` namespace by the page, never by the tab strip. */
  labelKey: string;
  /** The sections this tab renders, in the order it renders them. */
  sections: readonly MemberSectionKey[];
  /**
   * #3731 stage 2 — the tab's own child feature flag, under the Members item's
   * `membership.members`. Always `memberTabFeatureKey(id)`; spelled on the
   * declaration so the Feature Flags page and the completeness gate read one
   * list.
   */
  featureKey: string;
}

/** #3731 — the parent flag every Member card tab sits under. */
export const MEMBER_TABS_PARENT_FEATURE_KEY = 'membership.members';

export function memberTabFeatureKey(id: MemberTabId): string {
  return `${MEMBER_TABS_PARENT_FEATURE_KEY}.${id}`;
}

export const MEMBER_TABS: readonly MemberTab[] = [
  {
    id: 'profile',
    featureKey: 'membership.members.profile',
    labelKey: 'tab_profile',
    sections: ['section_profile', 'section_center_access', 'section_account'],
  },
  // #2123 — Family sits between Profile and Products.
  { id: 'family', featureKey: 'membership.members.family', labelKey: 'tab_family', sections: ['section_family'] },
  // #4840 — who the Member is assigned to, while the gym limits its trainers to their own Members.
  // The flag is the Members page's own Assigned Staff tab's: one switch for both.
  { id: 'assigned_staff', featureKey: 'membership.members.assigned_staff', labelKey: 'tab_assigned_staff', sections: ['section_assigned_staff'] },
  {
    id: 'products_services',
    featureKey: 'membership.members.products_services',
    labelKey: 'tab_products_services',
    // #1521 — Membership Plans, then the Products card (what the Member
    // purchased), with the Billing Events Forecast directly below it. The
    // Current Product Set and One-off Products cards of #1463/#1490 are gone
    // from the UI; their data and endpoints are untouched.
    sections: [
      'section_membership_plan',
      // #1537 — the recurring configuration (Active / Draft) and its one Save & Pay.
      'section_additional_services',
      // #1613 — BILLING EVENT SIMULATION while billing-affecting changes are pending.
      // #3241 — the Actual Billing Events ledger (#1867) is no longer shown
      // here; the Payments tab (#2099) is where a Member's events are read.
      'section_billing_event_simulation',
      // #3681 — the family-wide Mandatory Products register, at the very bottom of the tab.
      'section_mandatory_products',
    ],
  },
  // #2720 — the Member's bookings, between Products and Professional Services.
  // #4598 — with the Professional Services Schedule inside it, above Upcoming Bookings.
  {
    id: 'bookings',
    featureKey: 'membership.members.bookings',
    labelKey: 'tab_bookings',
    sections: ['section_bookings', 'section_pt_slots'],
  },
  {
    id: 'professional_services',
    featureKey: 'membership.members.professional_services',
    labelKey: 'tab_professional_services',
    sections: ['section_professional_services'],
  },
  { id: 'nutrition', featureKey: 'membership.members.nutrition', labelKey: 'tab_nutrition', sections: ['section_nutrition_plans'] },
  // #948 §4 shipped the assignments this tab shows, so it is never an empty
  // tab for a feature that does not exist yet (the thread's `Q3` answer).
  { id: 'personal_goals', featureKey: 'membership.members.personal_goals', labelKey: 'tab_personal_goals', sections: ['section_personal_goals'] },
  { id: 'training_plan', featureKey: 'membership.members.training_plan', labelKey: 'tab_training_plan', sections: ['section_training_plans'] },
  // #1231 — the exercises the Member has logged, with their readings.
  { id: 'progress', featureKey: 'membership.members.progress', labelKey: 'tab_progress', sections: ['section_progress'] },
  // #2099 — the member's actual billing events and their payment transactions.
  { id: 'payments', featureKey: 'membership.members.payments', labelKey: 'tab_payments', sections: ['section_payments'] },
  // #3273 — the Member's purchases (#3251's carts), beside Payments and behind the same read access.
  { id: 'purchases', featureKey: 'membership.members.purchases', labelKey: 'tab_purchases', sections: ['section_purchases'] },
] as const;

/** The tab a Member opens on, and the one an unusable `?tab=` falls back to. */
export const DEFAULT_MEMBER_TAB: MemberTabId = 'profile';

export function isMemberTabId(value: string | null | undefined): value is MemberTabId {
  return !!value && (MEMBER_TAB_IDS as readonly string[]).includes(value);
}

/** The selected tab for a URL that may carry anything at all in `?tab=`. */
export function memberTabFromParam(value: string | null | undefined): MemberTabId {
  return isMemberTabId(value) ? value : DEFAULT_MEMBER_TAB;
}

/**
 * #3731 stage 2 — the Member card tabs this user may see, in strip order. A
 * tab is shown while its flag and every ancestor are on
 * (`isFeatureFlagOn()`, the API's rule) and, for Payments and Purchases, while
 * the role reads PAYMENTS (#2099, unchanged), and for Nutrition and Personal
 * Goals while the role reads each of them (#4785). Assigned Staff exists only while
 * the gym shows its trainers *Only their Members* (#4840), for everybody. A superadmin acting as
 * themselves sees every tab, as they see every sidebar entry (#439).
 */
export function visibleMemberTabs(opts: {
  flags: Record<string, boolean>;
  allFlagsOn: boolean;
  canReadPayments: boolean;
  canReadNutrition: boolean;
  canReadPersonalGoals: boolean;
  /** #4840 — `gyms.staff_member_access` is `assigned`. */
  membersLimited: boolean;
}): MemberTab[] {
  return MEMBER_TABS.filter((tab) => {
    if ((tab.id === 'payments' || tab.id === 'purchases') && !opts.canReadPayments) return false;
    if (tab.id === 'nutrition' && !opts.canReadNutrition) return false;
    if (tab.id === 'personal_goals' && !opts.canReadPersonalGoals) return false;
    if (tab.id === 'assigned_staff' && !opts.membersLimited) return false;
    return opts.allFlagsOn || isFeatureFlagOn(opts.flags, tab.featureKey);
  });
}

/**
 * #3731 stage 2 — the tab a card actually shows: the selected one while it is
 * visible, else the first visible tab, else `null` (every tab is off, so the
 * card renders no section at all).
 */
export function resolveMemberTab(selected: MemberTabId, visible: readonly MemberTab[]): MemberTabId | null {
  if (visible.some((tab) => tab.id === selected)) return selected;
  return visible[0]?.id ?? null;
}

export function sectionsForTab(id: MemberTabId): readonly MemberSectionKey[] {
  return MEMBER_TABS.find((tab) => tab.id === id)?.sections ?? [];
}

/**
 * #3574 — the two sub-tabs of the Nutrition tab: the Member's Nutrition Plans as
 * before, and the Progress dashboard. Plan is the one the tab opens on.
 */
export const NUTRITION_SUBTABS = [
  { id: 'plan', labelKey: 'nutrition_subtab_plan' },
  { id: 'progress', labelKey: 'nutrition_subtab_progress' },
] as const;

export type NutritionSubtabId = (typeof NUTRITION_SUBTABS)[number]['id'];
export const DEFAULT_NUTRITION_SUBTAB: NutritionSubtabId = 'plan';

/**
 * #3575 — the two sub-tabs of the Training Plan tab: the Member's Training Plans as
 * before, and the workout-compliance Progress dashboard. Plan is the one it opens on.
 * (The top-level `progress` tab is #1231's exercise history, a different read.)
 */
export const TRAINING_SUBTABS = [
  { id: 'plan', labelKey: 'training_subtab_plan' },
  { id: 'progress', labelKey: 'training_subtab_progress' },
] as const;

export type TrainingSubtabId = (typeof TRAINING_SUBTABS)[number]['id'];
export const DEFAULT_TRAINING_SUBTAB: TrainingSubtabId = 'plan';
