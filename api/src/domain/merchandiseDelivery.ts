/**
 * #4206 — the one place that decides a bought Merchandise Product's delivery.
 *
 * Pure: the I/O half is `api/merchandise-deliveries.ts`. A delivery belongs to the
 * purchased instance (a one-time purchase's `product_oneoff_snapshots` row), never
 * to the catalogue Product, and it is a lifecycle of its own beside the payment
 * `status`, which nothing here reads beyond "was it paid".
 *
 *  - `pending`: paid, nothing delivered yet.
 *  - `partially_delivered`: some units delivered, some remain.
 *  - `completed`: every purchased unit delivered.
 *  - `closed`: staff decided the remaining units will not be delivered.
 *  - `canceled`: declared for a delivery cancelled before any unit was delivered;
 *    stage 1 writes it nowhere (a paid purchase's Cancel closes its delivery, per
 *    the issue's last clarification), so it is read and listed, never produced.
 *
 * The delivered quantity is the sum of the Delivery History's `delivery` entries,
 * never a stored counter, so the two cannot disagree.
 */

/** Mirrored by `chk_pmg_delivery_status` (migration 558): a new status goes in both. */
export const DELIVERY_STATUSES = ['pending', 'partially_delivered', 'completed', 'closed', 'canceled'] as const;
export type DeliveryStatus = typeof DELIVERY_STATUSES[number];

/** The statuses still awaiting a delivery: listed as current, on Home, and open to Deliver / Close Delivery. */
export const OPEN_DELIVERY_STATUSES: readonly DeliveryStatus[] = ['pending', 'partially_delivered'];

export const MERCHANDISE_PRODUCT_TYPE = 'merchandise';

export function isDeliveryStatus(v: unknown): v is DeliveryStatus {
  return typeof v === 'string' && (DELIVERY_STATUSES as readonly string[]).includes(v);
}

export function isOpenDeliveryStatus(v: unknown): boolean {
  return typeof v === 'string' && (OPEN_DELIVERY_STATUSES as readonly string[]).includes(v);
}

/** The delivery status a purchase takes when it becomes paid: `pending` for Merchandise, none otherwise. */
export function initialDeliveryStatus(productType: string | null | undefined): DeliveryStatus | null {
  return productType === MERCHANDISE_PRODUCT_TYPE ? 'pending' : null;
}

/**
 * The SQL expression `purchase-writer.ts` sets `delivery_status` to when a write makes a purchase
 * paid: `pending` for a Merchandise snapshot that has none yet, the stored value otherwise.
 */
export const DELIVERY_STATUS_ON_PAID_SQL =
  `CASE WHEN product_type = '${MERCHANDISE_PRODUCT_TYPE}' AND delivery_status IS NULL THEN 'pending' ELSE delivery_status END`;

/** The units still to deliver (never below zero). */
export function remainingQuantity(purchased: number, delivered: number): number {
  return Math.max(0, purchased - delivered);
}

/** The delivery status after `delivered` of `purchased` units have been handed over. */
export function statusAfterDelivery(purchased: number, delivered: number): DeliveryStatus {
  if (delivered <= 0) return 'pending';
  return delivered >= purchased ? 'completed' : 'partially_delivered';
}

/** Where the Admin's Members → Products tab lists a Merchandise purchase; `null` when it has no delivery. */
export function deliverySection(status: string | null | undefined): 'current' | 'past' | null {
  if (!isDeliveryStatus(status)) return null;
  return isOpenDeliveryStatus(status) ? 'current' : 'past';
}

export type DeliveryRefusal = { ok: false; http: 400 | 409; code: string; message: string };

interface OpenDelivery {
  deliveryStatus: string | null;
  purchased: number;
  delivered: number;
  /** The delivered quantity the staff member was shown; a different stored one is a stale submission. */
  expectedDelivered: unknown;
}

function judgeOpen(input: OpenDelivery): DeliveryRefusal | null {
  if (!isDeliveryStatus(input.deliveryStatus)) {
    return { ok: false, http: 409, code: 'not_deliverable', message: 'Only a paid Merchandise purchase has a delivery' };
  }
  if (input.deliveryStatus === 'completed') {
    return { ok: false, http: 409, code: 'delivery_completed', message: 'Every unit has already been delivered' };
  }
  if (!isOpenDeliveryStatus(input.deliveryStatus)) {
    return { ok: false, http: 409, code: 'delivery_not_open', message: `The delivery is ${input.deliveryStatus}` };
  }
  const e = input.expectedDelivered;
  if (typeof e !== 'number' || !Number.isInteger(e) || e < 0) {
    return { ok: false, http: 400, code: 'invalid_expected_delivered_quantity', message: 'expected_delivered_quantity must be a whole number' };
  }
  if (e !== input.delivered) {
    return { ok: false, http: 409, code: 'delivery_changed', message: 'The delivery changed since it was shown; reload it' };
  }
  return null;
}

export type DeliveryDecision =
  | { ok: true; quantity: number; deliveredAfter: number; nextStatus: DeliveryStatus }
  | DeliveryRefusal;

/** Deliver: `complete` hands over every remaining unit, `partial` the positive whole `quantity` given (≤ remaining). */
export function decideDelivery(input: OpenDelivery & { mode: unknown; quantity: unknown }): DeliveryDecision {
  const refused = judgeOpen(input);
  if (refused) return refused;
  const remaining = remainingQuantity(input.purchased, input.delivered);
  let quantity: number;
  if (input.mode === 'complete') {
    quantity = remaining;
  } else if (input.mode === 'partial') {
    const q = input.quantity;
    if (typeof q !== 'number' || !Number.isInteger(q) || q <= 0) {
      return { ok: false, http: 400, code: 'invalid_quantity', message: 'The quantity delivered must be a positive whole number' };
    }
    if (q > remaining) {
      return { ok: false, http: 400, code: 'quantity_exceeds_remaining', message: `At most ${remaining} unit(s) remain to deliver` };
    }
    quantity = q;
  } else {
    return { ok: false, http: 400, code: 'invalid_mode', message: "mode must be 'complete' or 'partial'" };
  }
  if (quantity <= 0) {
    return { ok: false, http: 409, code: 'delivery_completed', message: 'Every unit has already been delivered' };
  }
  const deliveredAfter = input.delivered + quantity;
  return { ok: true, quantity, deliveredAfter, nextStatus: statusAfterDelivery(input.purchased, deliveredAfter) };
}

export type CloseDecision = { ok: true; undelivered: number } | DeliveryRefusal;

/** Close Delivery: an open delivery stops, the remaining units recorded as undelivered. */
export function decideClose(input: OpenDelivery): CloseDecision {
  const refused = judgeOpen(input);
  if (refused) return refused;
  return { ok: true, undelivered: remainingQuantity(input.purchased, input.delivered) };
}
