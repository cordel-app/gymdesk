/**
 * #4073 — which actions an Assigned Plan's `⋮` offers, decided in one place.
 *
 * The menu lived inside the expanded body (`AssignedPlanExpandedRow`), so staff
 * had to open an assignment before they could reach any of its actions. It now
 * sits in the collapsed row's own Actions column (`AssignedPlansTable`, the
 * Products list's pattern), which knows the row and not the loaded detail — so
 * what the menu offers is decided from the row's stored `status` here, and the
 * body only *performs* an action the row asked for (`AssignedPlanActionRequest`).
 *
 * Pure: no React, no `t()`, no request. The order is the one the body's menu
 * declared; `ContextMenu` still places Edit, Delete and Details by `kind`.
 */

/** Statuses a plan may be closed from (`POST /user-memberships/:id/close`'s `CLOSEABLE_FROM`). */
export const CLOSEABLE_STATUSES = ['in_cart', 'pending_payment', 'active', 'paused'];

/**
 * Statuses that have an Edit mode at all. Mirrors SNAPSHOT_EDITABLE_STATUSES in
 * api/src/api/user-memberships.ts: on any other status there is nothing to edit
 * and the action is not shown.
 */
export const EDITABLE_STATUSES = ['in_cart', 'active', 'paused'];

export type AssignedPlanActionKey =
  | 'edit'
  | 'details'
  | 'view_billing_events'
  | 'save_and_pay'
  | 'record_cash_payment'
  | 'send_payment_link';

/** An action the row asked the expanded body to perform; `seq` makes a repeat distinct. */
export interface AssignedPlanActionRequest {
  key: Exclude<AssignedPlanActionKey, 'view_billing_events'>;
  seq: number;
}

/**
 * The actions a row's `⋮` offers, in order.
 *
 * `editing` is whether the row's body is in Edit mode: the same item leaves it
 * (*Done Editing*), except on a Draft, which closes with its own Save | Save & Pay.
 * `embedded` keeps #1538's rule — on the Member card the Products tab's one global
 * Save & Pay commits a Draft, so the plan offers none of its own.
 */
export function assignedPlanActionKeys(
  status: string,
  { editing = false, embedded = false, addedToCart = false }: { editing?: boolean; embedded?: boolean; addedToCart?: boolean } = {},
): AssignedPlanActionKey[] {
  const keys: AssignedPlanActionKey[] = [];
  // #4434: a plan added beside its In Cart set's own follows that cart: it is not configured from
  // its row, and it is saved, paid or recorded only with the cart's own checkout.
  if (addedToCart) return ['details', 'view_billing_events'];
  // #4478: an active plan offers no Edit, whatever its Product Set's status; only a body
  // already in Edit mode keeps the item, as Done Editing, so it can still be left.
  if (EDITABLE_STATUSES.includes(status) && !(editing && status === 'in_cart') && !(status === 'active' && !editing)) keys.push('edit');
  keys.push('details', 'view_billing_events');
  if (status === 'in_cart' && !embedded) keys.push('save_and_pay');
  if (status === 'pending_payment') keys.push('record_cash_payment', 'send_payment_link');
  // #4257 stage 6: Pause, Reactivate and Cancel are the status toggle's
  // (`assignedPlanStatusToggle()` below), never menu items.
  return keys;
}

/** #4257 stage 6 — the segments of an Assigned Plan's status toggle, in order. */
export const ASSIGNED_PLAN_TOGGLE_STATUSES = ['active', 'paused', 'cancelled'] as const;
export type AssignedPlanToggleStatus = (typeof ASSIGNED_PLAN_TOGGLE_STATUSES)[number];

/** What choosing a segment does: the existing route it calls, or the close confirmation. */
export type AssignedPlanStatusMove = 'pause' | 'reactivate' | 'close';

export interface AssignedPlanStatusToggleSegment {
  value: AssignedPlanToggleStatus;
  /** The move choosing it performs, or `null` when the current status cannot move there. */
  move: AssignedPlanStatusMove | null;
}

/**
 * #4257 stage 6 — the status toggle an Assigned Plan's expanded card carries in
 * its top-right corner, in place of the `⋮`'s Pause, Reactivate and Cancel.
 *
 * It allows exactly the transitions those three items allowed: Paused from an
 * active plan (`POST /:id/pause`), Active from a paused one (`POST /:id/reactivate`)
 * and Cancelled from any `CLOSEABLE_STATUSES` (`POST /:id/close`, behind the same
 * confirmation). A status no segment names (In Cart, Pending Payment) selects
 * none, as an Expired Promotion's does. A status the toggle has no transition
 * from and no segment for (an expiry, a pending cancellation) answers `null`:
 * the card keeps its read-only badge, because a control with nothing to do is
 * not one.
 */
export function assignedPlanStatusToggle(status: string): AssignedPlanStatusToggleSegment[] | null {
  const closeable = CLOSEABLE_STATUSES.includes(status);
  const named = (ASSIGNED_PLAN_TOGGLE_STATUSES as readonly string[]).includes(status);
  if (!closeable && !named) return null;
  const moveTo = (target: AssignedPlanToggleStatus): AssignedPlanStatusMove | null => {
    if (target === 'paused' && status === 'active') return 'pause';
    if (target === 'active' && status === 'paused') return 'reactivate';
    if (target === 'cancelled' && closeable) return 'close';
    return null;
  };
  return ASSIGNED_PLAN_TOGGLE_STATUSES.map((value) => ({ value, move: moveTo(value) }));
}
