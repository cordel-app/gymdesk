/**
 * #3818 — who may assign a Membership Plan, decided in one place.
 *
 * A Plan's `enrollment_status` (`public` | `staff_only`) says whether a member
 * may enrol **themselves** from the Members App; it was never meant to stop
 * staff. So the two channels ask two rules:
 *
 *  - `staff`  (Admin assignment, Plans → Assign, the staff cart): the Plan must
 *    be `active`; Public and Staff Only alike.
 *  - `member` (Members App catalogue, plan choice, cart): the Plan must be
 *    `active` **and** `public` (#634 §2).
 *
 * Draft, paused and inactive Plans are refused on both channels; a deleted
 * Plan is not found at all (the caller's read filters `deleted_at`).
 * `staff` and `member` are a required argument everywhere, so no caller can
 * fall back to the other channel's rule by omission.
 */
export type PlanAssignmentChannel = 'staff' | 'member';

export interface PlanAssignabilityRow {
  lifecycle_status: string;
  enrollment_status: string;
}

/** The refusal sentence for a Plan this channel may not assign, or null. */
export function planAssignabilityRefusal(
  plan: PlanAssignabilityRow,
  channel: PlanAssignmentChannel,
): string | null {
  if (plan.lifecycle_status !== 'active') return 'Only an active Membership Plan can be assigned';
  if (channel === 'member' && plan.enrollment_status !== 'public') {
    return 'Only a public Membership Plan can be assigned';
  }
  return null;
}
