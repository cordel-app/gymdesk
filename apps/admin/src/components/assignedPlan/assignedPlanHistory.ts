/**
 * #4479 — Plan History: what `GET /user-memberships/:id/plan-history` answers for one earlier
 * version of an assignment, and when the card shows the section. Every value is that version's own
 * saved snapshot; the server decides which versions count and their order (newest end first).
 */
import type { AppliedPromotion, AssignedPlanSnapshot } from './types';

export interface PlanHistoryMember {
  member_id: number;
  name: string;
  email: string | null;
  is_owner: boolean;
  fee_direct_adjustment_action: string | null;
  fee_direct_adjustment_value: number | null;
}

export interface PlanHistoryEntry {
  plan_snapshot_id: number;
  product_set_id: number;
  membership_plan_id: number | null;
  plan_name: string | null;
  /** The version's own stored status (`superseded` for one an edit replaced). */
  status: string;
  starts_at: string | null;
  ends_at: string | null;
  closed_at: string | null;
  purchased_at: string | null;
  discount_reason: string | null;
  membership_fee_scope: string | null;
  member_limit: string | null;
  /** When the version took effect and when it was replaced. */
  valid_from: string | null;
  valid_until: string | null;
  members: PlanHistoryMember[];
  snapshot: AssignedPlanSnapshot;
  promotions: AppliedPromotion[];
}

/**
 * A plan still in the cart or awaiting its first payment has not run yet, so it has no history to
 * show; every committed plan (active, paused, cancelling, closed) shows its earlier versions.
 */
const NO_HISTORY_STATUSES = ['in_cart', 'pending_payment'];

export function showsPlanHistory(status: string | null | undefined): boolean {
  return status != null && !NO_HISTORY_STATUSES.includes(status);
}
