/**
 * #3818 — which Membership Plans a staff assignment picker offers. Mirrors the
 * API's `planAssignabilityRefusal(plan, 'staff')` (`api/src/domain/planAssignability.ts`),
 * which is what actually decides: staff may assign any Active plan, Public or
 * Staff Only (`enrollment_status` only governs the Members App's self-service).
 * A Draft is listed for information and is not selectable (#1659); paused and
 * inactive plans are not offered.
 */
export interface PickerPlanStatus {
  lifecycle_status?: string | null;
}

/** Whether staff may select this plan in an assignment picker. */
export function isStaffAssignablePlan(plan: PickerPlanStatus): boolean {
  return plan.lifecycle_status === 'active';
}

/** Whether the staff picker lists this plan at all (Draft shown, not selectable). */
export function isListedInStaffPlanPicker(plan: PickerPlanStatus): boolean {
  return isStaffAssignablePlan(plan) || plan.lifecycle_status === 'draft';
}
