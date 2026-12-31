// #634 — the shapes returned by GET /user-memberships/member/:id/configuration.
//
// One read backs the two configuration sections of the Member → Membership
// experience (MEMBERSHIP PLANS, ADDITIONAL SERVICES); the third, BILLING
// SIMULATION, has its own endpoint from #629. Services are a Member-level list,
// never nested inside a Membership Plan card (§13), so each row carries the
// Assigned Plan it belongs to.
//
// #931 — Promotions are not part of a Member's configuration: a Promotion
// applies to a Membership Plan or a Product, never to a Member, so neither
// this payload nor the Member card carries them. The applications an Assigned
// Plan was agreed with are read from the Assigned Plans card instead.

import type { AssignedPlanService } from '@/components/assignedPlan/types';
import type { PurchaseLike } from '@/lib/purchaseName';

export interface MemberPlanRow {
  /** The Assigned Plan (user_memberships) id — what every write is addressed to. */
  id: number;
  membership_plan_id: number | null;
  plan_name: string | null;
  /** #4283 — the Membership Plan's thumbnail (its full image when it has none). */
  plan_image_thumbnail_url?: string | null;
  /** #4456 — the Membership Plan's original image, which the Plan image modal opens. */
  plan_image_url?: string | null;
  status: string;
  /**
   * #1051 — the date-aware projection of `status` the Assigned Plans page's
   * Status column reads (`LIFECYCLE_STATUS_SQL`, decided once in SQL). The
   * Member card shows its plans with that page's own table now, so the two
   * screens cannot label the same future-dated assignment differently.
   * `status` above is still the stored column every write path acts on.
   */
  lifecycle_status: string;
  /**
   * #4401 — the running assignment this one is an `⋮ → Edit` Draft of (derived by the API from the
   * plan snapshot's lineage), or null: an independent Add of the same Membership Plan replaces nothing.
   */
  edits_assignment_id?: number | null;
  membership_fee: number | null;
  /** #1191 — `linked` for a Membership owned by another covered Member. */
  assignment_relationship?: 'primary' | 'linked';
  /**
   * #958 — who created the assignment and when, shown on every Assigned
   * Membership Plan card. Both are columns of `user_memberships` (migration
   * 215) rather than an `audit_logs` read, per the ticket's Q4 answer: key
   * metadata belongs on the entity. `created_at` is a bare `YYYY-MM-DD` like
   * every other date in this payload; the actor is NULL for an assignment
   * created before the snapshot existed and no audit row survived to backfill
   * it from, which the card renders as an em dash.
   */
  created_at: string | null;
  created_by: string | null;
  /** #1182: who last modified the assignment (a person or `System`), and when. */
  modified_by: string | null;
  modified_at: string | null;
  starts_at: string | null;
  ends_at: string | null;
  next_billing_date: string | null;
  /**
   * The plan still has billing ahead of it (active/paused), so it is part of the Member's current configuration. Terminal
   * plans stay listed as history — #412's full plan history is unchanged by
   * #634 — but nothing can be attached to them.
   */
  is_live: boolean;
  /** #2549 — live, or cancelled with an effective end date not yet passed: the Active/Past split. */
  is_current?: boolean;
  /** #2887: the plan snapshot's end date is before today. Past also lists a plan that is neither live nor current (#3086). */
  is_past?: boolean;
  /**
   * #634 §3 — whether a Promotion flagged "Only applicable for new members"
   * would be accepted on this plan: the Member held no other Membership Plan
   * in the trailing 12 months. Reported per plan because the plan a Promotion
   * is attached to never counts against its own Member, so a Member's first
   * plan and their second can differ. Server-computed, and the API is the
   * enforcement point — the #931 removal of the PROMOTIONS section took away
   * the picker that read it here, not the rule.
   */
  new_member_eligible: boolean;
}

export type MemberServiceRow = AssignedPlanService & { plan_name: string | null };

/**
 * #1325 PR 3b — a ProductSet version still in flight: a Draft being configured
 * or a Save & Pay awaiting its first payment. It has no assignment yet (that is
 * what activation projects), so it is listed beside `plans` and acted on through
 * `/product-sets`. A Draft idle past two hours is `expired` and only discardable.
 */
export interface ProductSetRow {
  id: number;
  status: 'in_cart' | 'pending_payment' | string;
  /** #4881 — every Membership Plan the version holds; none of them stands for it. */
  plans: ProductSetPlan[];
  /** #2742 — an assignment this version carries, or null (a Members App plan awaiting payment). */
  user_membership_id?: number | null;
  starts_at: string | null;
  /** The initial payment Save & Pay wrote, or `null` for a Draft. */
  amount_due: number | null;
  expired: boolean;
  /** Seconds left on a Draft by the server's clock (#2477); null for any other status. */
  expires_in_seconds?: number | null;
  /** #3307 stage 4 — seconds left on a Pending Payment's 24 hours (the server's clock); null otherwise. */
  payment_expires_in_seconds?: number | null;
  created_by: string | null;
  /** #2966 stage 4 — the plans the version holds as plan snapshots only (no assignment row). */
  added_plans?: AddedPlanRow[];
  /** #3270 — the purchase (cart) the version belongs to: its persisted name basis and status. */
  purchase?: PurchaseLike | null;
}

/** #4881 — one Membership Plan of a version, read off its own plan snapshot. */
export interface ProductSetPlan {
  plan_snapshot_id: number;
  membership_plan_id: number | null;
  plan_name: string | null;
  /** #1490 — the Membership Plan's own lifecycle status (not the version's). */
  plan_status?: string | null;
}

/**
 * One plan listed from a version rather than from an assignment: a plan in the cart or awaiting
 * payment (`addedCartPlans()`, `pendingPaymentPlanSets()`), or one cancelled before it was paid.
 */
export interface VersionPlanRow {
  id: number;
  status: string;
  plan_name: string | null;
  membership_plan_id?: number | null;
  starts_at: string | null;
  amount_due: number | null;
  expired: boolean;
  created_by: string | null;
  /** #2747 stage 2 — when a cancelled version was cancelled (date only), and by whom. */
  cancelled_at?: string | null;
  cancelled_by?: string | null;
  /** #4881 — on a cancelled row, the plan of the version (`id`) it is. */
  plan_snapshot_id?: number;
  /** #2966 stage 8 — the Promotions applied to that plan. */
  promotions?: AddedPlanPromotion[];
}

export interface AddedPlanRow {
  plan_snapshot_id: number;
  membership_plan_id: number | null;
  plan_name: string | null;
  starts_at: string | null;
  /** #2966 stage 8 — the Promotions applied to this added plan (standing applications only). */
  promotions?: AddedPlanPromotion[];
}

export interface AddedPlanPromotion {
  id: number;
  promotion_id: number;
  promotion_name: string | null;
}

/**
 * #1463 — the ProductSet the Products tab is organised around, and its history.
 * `current_product_set` is the in-flight version, else the Active one; the Past
 * Product Sets card lists the Superseded ones. Read-only metadata.
 */
export interface ProductSetSummary {
  id: number;
  status: 'in_cart' | 'pending_payment' | 'active' | 'superseded' | string;
  /** #4881 — every Membership Plan the version holds; none of them stands for it. */
  plans: ProductSetPlan[];
  starts_at: string | null;
  ends_at: string | null;
  created_at: string | null;
  created_by: string | null;
  expired: boolean;
  expires_in_seconds?: number | null;
}

export interface MemberConfiguration {
  plans: MemberPlanRow[];
  services: MemberServiceRow[];
  product_sets: ProductSetRow[];
  current_product_set: ProductSetSummary | null;
  past_product_sets: ProductSetSummary[];
  /** #2747 stage 2 — plans cancelled while awaiting payment, never assigned: listed under Past. */
  cancelled_product_sets?: VersionPlanRow[];
  /**
   * #3307 stage 2 — the owner's paid cart the Summary keeps showing: completed within the last hour
   * and not followed by a newer cart (decided by the API, `domain/paidCartVisibility.ts`).
   */
  paid_cart?: PaidCart | null;
  /** #3355 stage 1 — the member owns a Purchase awaiting payment: no new purchase may start. */
  has_pending_payment_purchase?: boolean;
}

/** #3307 stage 2 — a recently paid cart as the configuration read reports it. */
export interface PaidCart {
  purchase: { id: number; name: string; status: string };
  product_set_id: number | null;
  billing_event_id: number | null;
  amount: number | null;
  completed_at: string | null;
}

export const EMPTY_CONFIGURATION: MemberConfiguration = {
  plans: [], services: [], product_sets: [], current_product_set: null, past_product_sets: [], cancelled_product_sets: [],
};
