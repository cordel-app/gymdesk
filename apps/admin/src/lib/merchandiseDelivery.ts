/**
 * #4206 stage 2 — what the Admin shows and sends for a bought Merchandise Product's delivery.
 *
 * Pure and JSX-free. The rules are the API's (`api/src/domain/merchandiseDelivery.ts`): this module
 * only reads the delivery the API reported, words it and builds the request bodies. The server
 * judges every Deliver and Close Delivery again (quantity, remaining, the stale-submission guard
 * `expected_delivered_quantity`), so nothing here is the enforcement.
 */

export const DELIVERY_STATUSES = ['pending', 'partially_delivered', 'completed', 'closed', 'canceled'] as const;
export type DeliveryStatus = typeof DELIVERY_STATUSES[number];

export function isDeliveryStatus(v: unknown): v is DeliveryStatus {
  return typeof v === 'string' && (DELIVERY_STATUSES as readonly string[]).includes(v);
}

/** Pending or Partially Delivered: still awaiting delivery, open to Deliver and Close Delivery. */
export function isOpenDelivery(status: string | null | undefined): boolean {
  return status === 'pending' || status === 'partially_delivered';
}

/** The `members` locale key a Delivery Status reads under; `null` for a purchase with no delivery. */
export function deliveryStatusLabelKey(status: string | null | undefined): string | null {
  return isDeliveryStatus(status) ? `delivery_status_${status}` : null;
}

/** The `StatusBadge` palette entry a Delivery Status is drawn in (`canceled` is the app's `cancelled`). */
export function deliveryBadgeStatus(status: DeliveryStatus): string {
  return status === 'canceled' ? 'cancelled' : status;
}

/**
 * The delivery items of a purchase's `⋮` menu: Deliver is offered while the delivery is open and
 * stays visible but disabled once Completed; Closed and Canceled offer neither. Close Delivery is
 * offered only while units remain to deliver.
 */
export function deliveryMenu(status: string | null | undefined): { deliver: 'enabled' | 'disabled' | null; close: boolean } {
  if (isOpenDelivery(status)) return { deliver: 'enabled', close: true };
  if (status === 'completed') return { deliver: 'disabled', close: false };
  return { deliver: null, close: false };
}

export type DeliveryMode = 'complete' | 'partial';

export interface DeliveryQuantities {
  delivered_quantity: number;
  remaining_quantity: number;
}

/**
 * The Deliver request body, or the `members` locale key of why it cannot be sent. A partial
 * delivery needs a positive whole number no greater than what remains; the delivered count the
 * modal showed travels as `expected_delivered_quantity`, so a stale submission records nothing.
 */
export function deliveryRequestBody(
  mode: DeliveryMode, rawQuantity: string, q: DeliveryQuantities,
): { ok: true; body: { mode: DeliveryMode; quantity?: number; expected_delivered_quantity: number } } | { ok: false; errorKey: string } {
  if (mode === 'complete') return { ok: true, body: { mode, expected_delivered_quantity: q.delivered_quantity } };
  const trimmed = rawQuantity.trim();
  if (!/^\d+$/.test(trimmed) || Number(trimmed) <= 0) return { ok: false, errorKey: 'delivery_error_quantity' };
  const quantity = Number(trimmed);
  if (quantity > q.remaining_quantity) return { ok: false, errorKey: 'delivery_error_exceeds' };
  return { ok: true, body: { mode, quantity, expected_delivered_quantity: q.delivered_quantity } };
}

/** The `members` locale key for a refusal the API answered on Deliver, Close Delivery or Cancel. */
export function deliveryErrorKey(code: string | null | undefined): string {
  switch (code) {
    case 'delivery_changed': return 'delivery_error_changed';
    case 'delivery_completed': return 'delivery_error_completed';
    case 'delivery_not_open': return 'delivery_error_not_open';
    case 'quantity_exceeds_remaining': return 'delivery_error_exceeds';
    case 'invalid_quantity': return 'delivery_error_quantity';
    default: return 'delivery_error_generic';
  }
}

/**
 * How `⋮ → Cancel` confirms a one-time purchase: a paid Merchandise purchase still awaiting delivery
 * asks the Close Delivery confirmation (cancelling it closes the delivery, #4206); anything else keeps
 * the standard cancellation.
 */
export function cancelConfirmKind(item: { status?: string | null; source?: string; delivery_status?: string | null }): 'close_delivery' | 'standard' {
  return item.source !== 'recurring' && item.status === 'active' && isOpenDelivery(item.delivery_status)
    ? 'close_delivery' : 'standard';
}

/**
 * The purchase a link asks the Products tab to focus (`?member=<id>&purchase=<id>`, from Home →
 * Merchandise's View). Only for the Member the URL names; anything unusable is `null`.
 */
export function focusPurchaseIdFromSearch(search: string, memberId: number | string): number | null {
  const params = new URLSearchParams(search);
  if (String(params.get('member') ?? '') !== String(memberId)) return null;
  const id = Number(params.get('purchase'));
  return Number.isInteger(id) && id > 0 ? id : null;
}

/** Home → Merchandise's View: the member's Products tab, focused on that purchase. */
export function merchandisePurchaseHref(memberId: number, purchaseId: number, locale: string): string {
  return `/${locale}/members?member=${memberId}&tab=products_services&purchase=${purchaseId}`;
}

/** `3 / 10`: delivered over purchased. */
export function deliveredOverTotal(q: { delivered_quantity: number; purchased_quantity: number }): string {
  return `${q.delivered_quantity} / ${q.purchased_quantity}`;
}

export interface DeliveryEntry {
  id: number;
  entry_type: 'delivery' | 'closure';
  quantity: number | null;
  undelivered_quantity: number | null;
  created_at: string | null;
  created_by: string | null;
}

export interface DeliveryHistory extends DeliveryQuantities {
  delivery_status: DeliveryStatus;
  purchased_quantity: number;
  entries: DeliveryEntry[];
}

// ── #4206 stage 4: Merchandise a Membership Plan includes (one grant per beneficiary) ──

/** A bought purchase's delivery routes. */
export function purchaseDeliveryPath(memberId: number, purchaseId: number): string {
  return `/members/${memberId}/product-purchases/${purchaseId}`;
}

/** A plan grant's delivery routes (`/plan-merchandise/:id`). */
export function planGrantDeliveryPath(grantId: number): string {
  return `/plan-merchandise/${grantId}`;
}

/** One Merchandise grant of a plan assignment, as `GET /plan-merchandise?user_membership_id=` reports it. */
export interface PlanMerchandiseGrant extends DeliveryQuantities {
  id: number;
  user_membership_id: number;
  member_id: number;
  member_name: string | null;
  product_id: number;
  product_name: string;
  granted_at: string | null;
  delivery_status: string;
  purchased_quantity: number;
  /** #4206 stage 5: `promotion` when a Promotion applied to the plan granted it (else the plan's line). */
  grant_origin?: 'plan' | 'promotion';
  promotion_name?: string | null;
}

/** Where a Home → Merchandise row comes from, as the Origin label's key (`home` namespace). */
export type MerchandiseOrigin = 'purchase' | 'plan' | 'promotion';

export function merchandiseOriginLabelKey(origin: MerchandiseOrigin): string {
  return `merchandise_origin_${origin}`;
}

/**
 * Home → Merchandise's View for a plan grant: the plan **owner's** Products tab, with the parent plan
 * expanded and the grant (the beneficiary's own entitlement) focused inside it.
 */
export function planMerchandiseHref(ownerMemberId: number, assignmentId: number, grantId: number, locale: string): string {
  return `/${locale}/members?member=${ownerMemberId}&tab=products_services&plan=${assignmentId}&grant=${grantId}`;
}

/**
 * The plan and grant a link asks the Products tab to focus (`?member=&plan=&grant=`). Only for the
 * Member the URL names; a missing or unusable plan is `null`, a missing grant only focuses the plan.
 */
export function focusPlanGrantFromSearch(
  search: string, memberId: number | string,
): { planId: number; grantId: number | null } | null {
  const params = new URLSearchParams(search);
  if (String(params.get('member') ?? '') !== String(memberId)) return null;
  const planId = Number(params.get('plan'));
  if (!Number.isInteger(planId) || planId <= 0) return null;
  const grantId = Number(params.get('grant'));
  return { planId, grantId: Number.isInteger(grantId) && grantId > 0 ? grantId : null };
}
