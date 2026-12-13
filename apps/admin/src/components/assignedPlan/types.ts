import type { OptionalPlanOffer } from './optionalProducts';
import type { PlanAccessEntry } from '@/lib/planAccess';
import type { ProductBenefitAction } from '@/lib/productBenefitActions';
import type { SessionBenefitFrequency } from '@/lib/sessionBenefitFrequency';
import type {
  ExampleTimelineProjection,
  ExampleTimelineStatus,
} from '@/lib/exampleTimeline';
import type { BillingEventSimulationData } from '@/lib/billingEventSimulation';

export interface AssignedPlanMember {
  member_id: number;
  is_owner: number | boolean;
  name: string;
  email: string;
}

export interface BillingPolicy {
  id: number;
  recurring_billing_interval: number;
  recurring_billing_unit: 'day' | 'week' | 'month' | 'year';
  auto_renew: number | boolean;
}

/**
 * One benefit line of the assignment's own #635 snapshot — the Product as
 * it was priced and named when the plan was assigned, never the live catalogue.
 */
export interface AssignedPlanSnapshotBenefit {
  id: number;
  /**
   * #2609 stage 3 — the family member each unit is for, one entry per unit, as the
   * server resolved it; `null` for a shared Product. Absent from an older response.
   */
  unit_assignees?: { member_id: number; name: string }[] | null;
  /** #3642 — the Product's sharing type (`shared` reads *Family*); absent from an older response. */
  sharing_type?: string | null;
  /** #2657 stage 3 — the member this line is for when the Product is held per member. */
  assigned_member_id?: number | null;
  /** #3629 stage 3 — that member already held this One per Member Product: the line is 0. */
  already_owned?: boolean;
  product_id: number;
  quantity: number;
  item_name: string;
  item_type: string;
  item_billing_frequency: string | null;
  unit_price: number;
  currency: string | null;
  /**
   * #896 — the pricing treatment this line was agreed with, frozen beside the
   * price. Read in the Membership Plan's option set, which is where the line
   * came from: `no_benefit` or `waive` (§16, narrowed to the two by #997), or
   * the `percentage_discount` a line agreed before #997 still carries — a
   * frozen line reports what was agreed, never what is offered today.
   */
  action: ProductBenefitAction;
  value: number | null;
  /**
   * #918 — a Session line's agreed renewal Frequency ("2 sessions every week").
   * `null` for the other two sections, which have no such column, and for a
   * session line the Plan never configured one on.
   */
  frequency: SessionBenefitFrequency | null;
  /** #1184 stage 2 — Mandatory lines cannot be removed from the assignment (#2624 §4). */
  mandatory?: boolean;
  /** #2490 stage 3 — the line's own Direct Discount (%), `null` for none. */
  direct_discount_percent?: number | null;
  /** #4338 — the line's Direct Adjustment (`no_adjustment` for none) and its value. */
  direct_adjustment_action?: string | null;
  direct_adjustment_value?: number | string | null;
  /**
   * #924 stage 1 — what the line costs before and after its own treatment, VAT
   * included, as the server computed it from the **frozen** price (§17). The
   * page formats these; it never prices (#817).
   */
  original_price_incl_tax: number | null;
  final_price_incl_tax: number | null;
  original_line_price_incl_tax: number | null;
  final_line_price_incl_tax: number | null;
  /** #2483 — tax rate (%) and what the line's own treatment took off its total, from the server. */
  applied_tax_percent?: number | null;
  direct_discount_line_incl_tax?: number | null;
  /**
   * #2478 — the Product's image URLs and description, for the circular
   * thumbnail and its detail modal. Display only; `null` when it has none.
   */
  image_url?: string | null;
  image_thumbnail_url?: string | null;
  description?: string | null;
}

/** The assignment's frozen commercial configuration (#635 §11–§17). */
export interface AssignedPlanSnapshot {
  // #892 (migration 201) — counts of this assignment's own Billing Frequency
  // periods (`recurring_billing_interval` × `recurring_billing_unit` below),
  // never of calendar months.
  free_periods: number | null;
  paid_periods: number | null;
  /** #635 stage 13 — of `paid_periods`, how many were already paid up front. */
  pay_beforehand_periods: number | null;
  bonus_periods: number | null;
  recurring_billing_interval: number | null;
  recurring_billing_unit: string | null;
  membership_fee_price: number | null;
  session_benefits: AssignedPlanSnapshotBenefit[];
  oneoff_benefits: AssignedPlanSnapshotBenefit[];
  periodical_benefits: AssignedPlanSnapshotBenefit[];
  /**
   * #4158 — the Plan's Optional lines this Draft does not hold, per section, drawn with their
   * toggle off. Empty (or absent) once the plan is committed.
   */
  optional_offers?: Partial<Record<'oneoff' | 'session' | 'periodical', OptionalPlanOffer[]>>;
  /**
   * #772 — the assignment's own Personal Membership Fee Benefit. Not part of
   * the frozen snapshot and not part of `snapshot_captured`: it is agreed with
   * this member rather than captured from the catalogue, and it never expires.
   */
  personal_fee_benefit: PersonalFeeBenefit;
  /** False for an assignment that captured nothing — it still resolves live. */
  snapshot_captured: boolean;
}

/** #772 — the options the Assigned Plan's Membership Fee Benefit section offers. */
export type PersonalFeeBenefitAction = 'no_benefit' | 'percentage_discount' | 'waive' | 'fixed_discount' | 'fixed_price';

export interface PersonalFeeBenefit {
  action: PersonalFeeBenefitAction;
  /** The percentage, 0..100. Always null for `no_benefit`. */
  value: number | null;
}

/**
 * One Product an applied Promotion granted, frozen at the price and
 * frequency it was agreed at (#635 §16/§17) — never the catalogue's current
 * ones, which is why the card shows `unit_price` from the line itself.
 */
export interface AppliedPromotionGrant {
  product_id: number | null;
  item_name: string;
  quantity: number;
  item_billing_frequency: string | null;
  unit_price: number;
  /**
   * #924 stage 2 — what this grant does to the line, as the application agreed
   * it (#896 §15). Read server-side in the **Promotion**'s option set, so all
   * five actions can appear here where a Plan benefit has only three.
   */
  action: ProductBenefitAction;
  value: number | null;
  /**
   * #924 stage 2 — the Agreed / Final Price pair, VAT included, computed by the
   * server from the **frozen** unit price and the pair above (§17). The page
   * formats them; it never prices (#817).
   */
  original_price_incl_tax: number | null;
  final_price_incl_tax: number | null;
  original_line_price_incl_tax: number | null;
  final_line_price_incl_tax: number | null;
}

export interface AppliedPromotion {
  id: number;
  promotion_id: number;
  status: 'applied' | 'revoked';
  /**
   * #635 stage 7 — how the application reads on the card, computed server-side
   * from its own agreed window: `active`, `inactive` (revoked) or `expired`.
   */
  display_status: 'active' | 'inactive' | 'expired';
  /**
   * #635 stage 9 — whether this spent application may be agreed again (the
   * thread's Q2 answer, "selectable and deselectable"). Decided server-side by
   * `canReapplyPromotion()`: false while the application still stands, while
   * another application of the same Promotion does, and for a Promotion that is
   * no longer active or is outside its own window today.
   */
  can_reapply: boolean;
  applied_at: string;
  revoked_at: string | null;
  /** Who applied it (the plain-text actor snapshot) — the card's "created by". */
  created_by: string | null;
  promotion_name: string;
  promotion_description: string | null;
  /** The agreed promotional window — the snapshot's dates, not the Promotion's current ones. */
  starts_at: string | null;
  ends_at: string | null;
  free_months: number | null;
  paid_months: number | null;
  bonus_months: number | null;
  // #635 stage 5: the Membership Fee Benefit frozen onto the application —
  // one entry, or a second one for an application snapshotted before that
  // stage, when the same benefit could also be configured as a Charge
  // Benefit. The `charge_benefits` / `period_benefits` arrays it replaces are
  // gone, along with the tables behind them (migration 179).
  // #814: the benefit is these four fields; the recurrence triplet it used to
  // carry (quantity / frequency_interval / frequency_unit) is gone with
  // migration 199. This card never displayed them.
  membership_fee_benefits: Array<{
    enabled: boolean; action: string | null; value: number | null; duration_months: number | null;
    /** #3777 — absent on an application made before #3777, whose Duration is calendar months. */
    duration_unit?: 'months' | 'billing_periods';
  }>;
  // #635 stage 7 — the Products the application granted, read from its
  // own snapshot (§16), so editing or deleting the Promotion never moves them.
  session_grants: AppliedPromotionGrant[];
  oneoff_grants: AppliedPromotionGrant[];
  periodical_grants: AppliedPromotionGrant[];
  /** #2478 — the Promotion's image URLs (the live row's; display only). */
  promotion_image_url?: string | null;
  promotion_image_thumbnail_url?: string | null;
  /** #2478 — the Membership Plans the Promotion targets, for its detail modal. */
  included_plans?: Array<{ id: number; name: string }>;
}

/**
 * #631 — an Additional Periodic Service attached to the Assigned Plan. The
 * name, price and frequency are the Product's own, read live by the API;
 * `ends_at` is the effective removal date (removal is future-only), `active`
 * is false once it has passed, and `product_retired` marks an item that
 * was soft-deleted or deactivated after being attached (it still bills).
 */
export interface AssignedPlanService {
  id: number;
  user_membership_id: number;
  product_id: number;
  quantity: number;
  starts_at: string;
  ends_at: string | null;
  product_name: string;
  /** #3634 — the line's frozen Product type; every figure here is the line's snapshot, live only for a legacy line. */
  product_type?: string | null;
  billing_frequency: string | null;
  unit_price: number;
  currency: string | null;
  active: boolean;
  product_retired: boolean;
}

export interface BillingEventItem {
  date: string;
  amount: string | number | null;
  promotion_affected: boolean;
  event_type?: string;
  notes?: string | null;
}

export interface BillingEventsView {
  available: boolean;
  reason: string | null;
  range_start: string | null;
  range_end: string | null;
  events: BillingEventItem[];
}

/* ── Membership Fee Simulation (#924 stage 3, §7) ─────────────────────────── */
//
// The Membership Plan card's Example Timeline (#818), for this contract: one
// row per billing period of the assignment's own cadence, each priced by the
// same `resolveMembershipFee()` the nightly run charges with. The rows come
// from the server (`example_timeline`) — which period is Free / Pre-paid /
// Pay / Bonus and whether the Plan's duration or an applied Promotion decided
// it are billing rules and are never re-derived here. What lives in this
// declaration is how a row *reads*.
//
// Unlike the Plan card's version the labels may say **(promotion)**: an
// Assigned Plan really can be inside one, and #635's Q2 answer is that where a
// Promotion governs a date it decides the fee alone — so naming the Plan's own
// durations there would attribute the price to the wrong agreement.

export const ASSIGNED_PLAN_TIMELINE_STATUSES: ExampleTimelineStatus[] = [
  'free_plan', 'prepaid_plan', 'pay_plan', 'bonus_plan',
  'free_promotion', 'prepaid_promotion', 'pay_promotion', 'bonus_promotion',
  'pay_regular',
];

/** The `assigned_plans_page.*` key labelling each status. */
export const ASSIGNED_PLAN_TIMELINE_STATUS_LABEL_KEYS: Record<ExampleTimelineStatus, string> = {
  free_plan: 'timeline_free_plan',
  prepaid_plan: 'timeline_prepaid_plan',
  pay_plan: 'timeline_pay_plan',
  bonus_plan: 'timeline_bonus_plan',
  free_promotion: 'timeline_free_promotion',
  prepaid_promotion: 'timeline_prepaid_promotion',
  pay_promotion: 'timeline_pay_promotion',
  bonus_promotion: 'timeline_bonus_promotion',
  pay_regular: 'timeline_pay_regular',
};

/**
 * #1130 stage 2 — the `assigned_plans_page.*` key for each cycle marker under
 * the table. Which of the two a contract takes is `exampleTimelineCycleNote()`'s
 * answer (the Plan card asks the same rule through its own keys), so the card
 * chooses no marker of its own.
 */
export const ASSIGNED_PLAN_TIMELINE_CYCLE_NOTE_KEYS = {
  repeats: 'timeline_cycle_repeats',
  once: 'timeline_cycle_once',
} as const;

/** #1191 — how an Assigned Plan relates to the Member whose context shows it. */
export type AssignmentRelationship = 'primary' | 'linked';

export interface AssignedPlanDetail {
  id: number;
  /** Set only when the read named a viewing Member (`as_member_id`). */
  assignment_relationship?: AssignmentRelationship | null;
  status: string;
  lifecycle_status: string;
  member_id: number;
  member_name: string;
  member_nif_nie_passport: string | null;
  membership_plan_id: number | null;
  plan_name: string | null;
  /** #2853 — the Draft's plan takes Promotions now (the apply path's rule). */
  promotions_selectable?: boolean;
  base_price: string | number | null;
  /** The Membership Fee resolved for this assignment's current cycle (#635 stage 15). */
  membership_fee: number | null;
  /** #2945 — the current-cycle fee of each beneficiary whose fee carries its own discount. */
  membership_fee_by_member?: Record<string, number> | null;
  /**
   * #3753 — the applied Promotions that priced the current cycle's fee, as the engine applied
   * them (`period_status` names a Free/Bonus promotional period's waiver). Display only.
   */
  membership_fee_promotions?: MembershipFeePromotion[] | null;
  /** #2834 — `per_member` | `per_family`, frozen on the assignment's plan snapshot. */
  membership_fee_scope?: string | null;
  /** #2802: the access the plan grants each beneficiary (centers, On-line); display only. */
  plan_access?: PlanAccessEntry[];
  /** #1240: the regular fee quoted VAT-inclusive (and net), as the Plan card does; `null` with no price or rate. */
  effective_price?: { amount_incl_tax: number; amount_excl_tax: number | null; tax_amount: number; applied_tax_rate: number | null } | null;
  discount_reason: string | null;
  discount_expires_at: string | null;
  starts_at: string;
  ends_at: string | null;
  closed_at: string | null;
  /** #1695: when the plan was first paid for / committed; `null` for rows older than the column. */
  purchased_at?: string | null;
  next_billing_date: string | null;
  created_at: string;
  /** #1883 — `members_app` | `admin` from the version's plan snapshot; null/absent reads Unknown. */
  origin?: string | null;
  /** #1182: the plain-text actor snapshots — a person, or `System` for a run / the payment webhook. */
  created_by: string | null;
  modified_by: string | null;
  modified_at: string | null;
  members: AssignedPlanMember[];
  billing_policy: BillingPolicy | null;
  snapshot: AssignedPlanSnapshot;
  promotions: AppliedPromotion[];
  additional_services: AssignedPlanService[];
  billing_events: BillingEventsView;
  /** #2097 — the ProductSet version this assignment is; the Save & Pay modal reviews and pays it. */
  product_set_id?: number | null;
  /**
   * #924 stage 3 — the Membership Fee Simulation. `null` only for a response
   * written before the projection existed; the card renders the unavailable
   * line for it, exactly as it does for an assignment with no billing
   * frequency.
   */
  example_timeline: ExampleTimelineProjection | null;
  /**
   * #924 stage 4 — the Billing Event Forecast: one group per billing *date*,
   * listing every line that falls on it. The same wire shape the Membership
   * Plan and Promotion cards render (`@/lib/billingEventSimulation`), because
   * it is the same projection over the same engine — only the context differs
   * (§8: no second simulation engine for Assigned Plans). `null` only for a
   * response written before the projection existed.
   */
  billing_event_simulation: BillingEventSimulationData | null;
}

/** #3753 — one Promotion benefit the engine applied to the current cycle's Membership Fee. */
export interface MembershipFeePromotion {
  name: string | null;
  action: string;
  value: number | null;
  period_status: string | null;
}
