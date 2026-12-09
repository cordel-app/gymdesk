import { CHECKOUT_EXPIRY_HOURS } from './checkoutExpiry';
import { paymentStatusOf } from './providerPaymentStatus';
/**
 * #1325 — ProductSet: the versioned commercial configuration of a member.
 *
 * Pure: no database, no clock of its own, no HTTP. `api/src/api/product-sets.ts`
 * is the I/O half and the one writer; this module is the one place that says
 * what the lifecycle is, which transitions are legal and when a Draft has gone
 * stale.
 *
 *   in_cart ──► pending_payment ──► active ──► superseded
 *     │                             ▲
 *     └──── (no payment owed) ──────┘
 *                 │
 *                 └──► cancelled   (#2747: kept, never deleted)
 *
 * - `in_cart`          being prepared (the member's cart; `draft` until #2949 stage 2,
 *                      migration 434); persisted section by section and expires with its
 *                      cart (#3274: `purchases.expires_at`, `domain/cartExpiry.ts`). The
 *                      routes and messages still call it a Draft.
 * - `pending_payment`  committed (Save & Pay); the initial payment is awaited.
 * - `active`           the current committed configuration of the chain.
 * - `superseded`       replaced by a newer version that reached `active`.
 * - `cancelled`        a Pending Payment staff or the member cancelled before it
 *                      was paid (#2747); terminal, kept with its snapshots and
 *                      events for the record, and never activated afterwards.
 *
 * Two uniqueness rules are the database's (`product_sets_one_active`,
 * `product_sets_one_in_flight`); everything else here is the application's.
 */

export const PRODUCT_SET_STATUSES = ['in_cart', 'pending_payment', 'active', 'superseded', 'cancelled'] as const;
export type ProductSetStatus = (typeof PRODUCT_SET_STATUSES)[number];

/**
 * #3307 stage 3 (replacing #1991's two-hour return to Draft): a Pending Payment
 * not paid within 24 hours expires. #3865: the deadline is its initial Billing
 * Event's `expires_at` (`expireDueCheckouts()` in `api/checkout-expiry.ts`).
 */
export const PENDING_EXPIRY_HOURS = CHECKOUT_EXPIRY_HOURS;

/** #3307 stage 4 — the instant a Pending Payment set's 24 hours started (the expiry pass's clock). */
export const pendingClockSql = (ps: string): string => `COALESCE(${ps}.pending_at, ${ps}.last_activity_at)`;

/**
 * #3307 stage 4 — seconds left before a Pending Payment set expires, by the database clock; NULL for
 * any other status. Shown in the Products Summary; a value at or below zero means the next pass
 * expires it. #3865: the instant is its open initial Billing Event's `expires_at` (the one the
 * cleanup compares against), the set's own clock only for a set with no such event.
 */
export const pendingPaymentExpiresInSecondsSql = (ps: string): string =>
  `(CASE WHEN ${ps}.status = 'pending_payment'
         THEN TIMESTAMPDIFF(SECOND, UTC_TIMESTAMP(), COALESCE(
           (SELECT MIN(be_x.expires_at) FROM billing_events be_x
             WHERE be_x.product_set_id = ${ps}.id AND be_x.gym_id = ${ps}.gym_id
               AND be_x.cancelled_at IS NULL AND be_x.expires_at IS NOT NULL),
           ${pendingClockSql(ps)} + INTERVAL ${PENDING_EXPIRY_HOURS} HOUR)) END)`;

const TRANSITIONS: Readonly<Record<ProductSetStatus, readonly ProductSetStatus[]>> = {
  in_cart: ['pending_payment', 'active'],
  pending_payment: ['active', 'cancelled'],
  active: ['superseded'],
  superseded: [],
  cancelled: [],
};

/** #2949 stage 2: the status of a Product Set in the member's cart (it was `draft`). */
export const IN_CART_SET_STATUS = 'in_cart';

export function isProductSetStatus(value: unknown): value is ProductSetStatus {
  return typeof value === 'string' && (PRODUCT_SET_STATUSES as readonly string[]).includes(value);
}

export function canTransition(from: ProductSetStatus, to: ProductSetStatus): boolean {
  return TRANSITIONS[from].includes(to);
}

/** Statuses that occupy the owner's single in-flight slot. */
export function isInFlight(status: ProductSetStatus): boolean {
  return status === 'in_cart' || status === 'pending_payment';
}

/** What a cancel of a pending checkout may do, from its payment attempts. */
export interface PendingAttempt {
  /** The provider's own reference; NULL when the provider was never called. */
  providerRef: string | null;
  /** The raw provider status; NULL for a never-submitted or an unknown outcome. */
  providerStatus: string | null;
  /** The internal outcome the row carries today (`pending`/`completed`/`failed`/`expired`). */
  status: string;
}

const TERMINAL_UNSUCCESSFUL = new Set(['FAILED', 'EXPIRED', 'CANCELED']);
// #3309: `cancelled` is an attempt the member cancelled (nothing was captured).
// #3864: `expired_24h` is an attempt the 24-hour checkout expiry closed.
const LEGACY_TERMINAL_UNSUCCESSFUL = new Set(['failed', 'expired', 'expired_24h', 'cancelled']);

/**
 * May a Pending Payment set be hard-deleted with these attempts (#1325 §6)?
 *
 * Only when no payment was ever initiated, or every attempt is definitively
 * unsuccessful. An attempt that was submitted (`providerRef` set) with no
 * provider status is an unknown outcome — a timeout — not "not started", and
 * is never deleted until the provider or a reconciliation settles it. A
 * completed attempt is money received and is never deleted here.
 */
export function canCancelPending(attempts: readonly PendingAttempt[]): boolean {
  return attempts.every((a) => {
    // #4140: an error status (an HTTP error answered instead of a payment) is read as no status.
    const providerStatus = paymentStatusOf(a.providerStatus);
    if (providerStatus !== null) return TERMINAL_UNSUCCESSFUL.has(providerStatus);
    if (a.providerRef === null) return a.status !== 'completed';
    return LEGACY_TERMINAL_UNSUCCESSFUL.has(a.status);
  });
}

/** #2747: what cancelling a Pending Payment set may do, from its payment attempts. */
export type PendingCancellation = 'cancellable' | 'payment_settled' | 'payment_unresolved';

/**
 * May a Pending Payment set be cancelled (#2747)? Not when an attempt settled
 * (`completed`: money was received, so the set is the member's or about to be —
 * refunding it is the existing Billing Event refund, a staff decision), and not
 * while an attempt's outcome is unknown or the provider holds it in flight
 * (`AUTHORIZED`, `PENDING_PROCESSING`: money may be captured). An attempt the
 * provider itself reports `PENDING` is a payment the customer never submitted:
 * nothing was captured, so it does not block (the provider's raw status is
 * written onto the attempt by the read-back that precedes the cancel). Every
 * other attempt follows `canCancelPending()`.
 */
export function pendingCancellation(attempts: readonly PendingAttempt[]): PendingCancellation {
  if (attempts.some((a) => a.status === 'completed')) return 'payment_settled';
  const blocking = attempts.filter((a) => (a.providerStatus ?? '').trim().toUpperCase() !== 'PENDING');
  return canCancelPending(blocking) ? 'cancellable' : 'payment_unresolved';
}
