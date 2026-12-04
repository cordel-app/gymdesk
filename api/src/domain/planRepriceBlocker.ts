/**
 * #3890 — why *Apply new price to assigned plans* could not reprice one assignment. The action
 * reports each refused assignment with one of these reasons (and never counts it as applied), so
 * the administrator can resolve it and apply again. The Admin words each reason from its own
 * locale key (`plans.apply_price_blocker_<reason>`), so a new reason goes here and there.
 *
 *  - `pending_payment`: the assignment's version is awaiting payment (Save & Pay locked it);
 *  - `in_flight`: the owner already has another version in flight (an open cart or checkout);
 *  - `edit_locked`: an unresolved payment locks the configuration;
 *  - `draft_expired`: the assignment's Draft expired before it could be repriced;
 *  - `not_applicable`: no version the price could be written on (any other refusal).
 */
export const PLAN_REPRICE_BLOCKERS = ['pending_payment', 'in_flight', 'edit_locked', 'draft_expired', 'not_applicable'] as const;
export type PlanRepriceBlocker = (typeof PLAN_REPRICE_BLOCKERS)[number];

/** The blocker a refused reconfiguration (`ReconfigureOutcome.kind`) reports. */
export function repriceBlockerOf(kind: string): PlanRepriceBlocker {
  switch (kind) {
    case 'in_flight': return 'in_flight';
    case 'edit_locked': return 'edit_locked';
    case 'expired': return 'draft_expired';
    default: return 'not_applicable';
  }
}
