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
  | 'send_payment_link'
  | 'pause'
  | 'reactivate'
  | 'close';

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
  { editing = false, embedded = false }: { editing?: boolean; embedded?: boolean } = {},
): AssignedPlanActionKey[] {
  const keys: AssignedPlanActionKey[] = [];
  if (EDITABLE_STATUSES.includes(status) && !(editing && status === 'in_cart')) keys.push('edit');
  keys.push('details', 'view_billing_events');
  if (status === 'in_cart' && !embedded) keys.push('save_and_pay');
  if (status === 'pending_payment') keys.push('record_cash_payment', 'send_payment_link');
  if (status === 'active') keys.push('pause');
  if (status === 'paused') keys.push('reactivate');
  if (CLOSEABLE_STATUSES.includes(status)) keys.push('close');
  return keys;
}
