/**
 * #3816 stage 1: the persisted status of a Billing Event (`billing_events.status`).
 *
 * The issue makes the Billing Event's functional state one stored column rather
 * than something re-derived on every read from `event_type`, the latest Payment
 * Transaction and the retired `is_scheduled` flag. Stage 1 adds the column, backfills it
 * and keeps it in step from every writer (`syncBillingEventStatuses()` in
 * `api/src/api/billing-event-persisted-status.ts`); nothing reads it yet, so the
 * derivations the readers use today (`deriveBillingEventStatus()`,
 * `ledgerEventStatus()`) are untouched and the two may legitimately differ where
 * this rule follows the issue rather than today's display (see below). Later
 * stages moved the billing run, then the readers, onto the column, and stage 6
 * (migration 531) dropped `is_scheduled`.
 *
 * This module is the one place the rule is decided. `persistedBillingEventStatus()`
 * is the rule; `persistedBillingEventStatusSql()` is the same rule as one SQL
 * expression over a `billing_events` alias, which the sync and migration 524's
 * backfill write with (the migration carries a copy, which
 * `billing-event-persisted-status.unit.test.ts` keeps in step).
 *
 * The rule, in order (the first that applies wins):
 *
 *  0. `expired_at` set → `expired_24h` (#3864): the 24-hour expiry of a pending
 *     checkout (`cancelPendingProductSet(…, { expire: true })`), which also stamps
 *     `cancelled_at` so every reader that asks "is this event closed" keeps
 *     answering yes; the outcome is told apart by its own persisted status rather
 *     than by a display-only translation of `cancelled`.
 *  1. `cancelled_at` set → `cancelled` (an administrative terminal state, #2533).
 *  2. The latest attempt (by `created_at`, then `id`; a refund has no
 *     `billing_event_id` and is never an attempt) is a `waive` that completed, or
 *     the type is `waived_billing` → `waived`. Today's display reads a staff
 *     waiver's completed `waive` attempt as *paid*; the issue says waived.
 *  3. The latest attempt `completed` → `paid`.
 *  4. The latest attempt `pending` → `pending` — even on an event still
 *     on its schedule (a Pay now link raised on a scheduled obligation), where
 *     today's ledger reads *scheduled*: an attempt in progress is `pending`.
 *  5. The event is still on its schedule (`onScheduleSql()`: a `charge_created`
 *     obligation with a billing date and no billing-run attempt; this replaced the
 *     `is_scheduled` flag in stage 6) → `scheduled` (`overdue` when `overdue_at`
 *     is set). An expired or failed attempt on a still-scheduled obligation (a
 *     member's Pay now link) does not decide its status (the issue's
 *     expired-attempt rule).
 *  6. The latest attempt `failed` / `expired` / `cancelled`, or the type
 *     `failed_billing` → `failed` (`overdue` when `overdue_at` is set).
 *  7. No attempt, type `payment_recorded`, owned by a Product Set still
 *     `pending_payment` → `pending`: the initial event Save & Pay to the Members
 *     App writes before any attempt (#3609), which today's derivation reads as
 *     *paid* although nothing was collected.
 *  8. No attempt, a payment-recording type (`payment_recorded`,
 *     `recurring_payment`, `product_purchase`) → `paid` (money recorded outside an
 *     attempt: a manual append, a cash entry, a purchase a Promotion waived).
 *  9. Anything else (`adjustment`, the retired `status_changed`, a
 *     `card_verification` with no attempt) → `null`: a row that records no
 *     obligation has no obligation status.
 *
 * Refunds stay a display question (`displayBillingEventStatus()`): a refunded
 * event is `paid` here, as its money was collected.
 */

import { displayBillingEventStatus, type BillingEventStatus } from './billingEventStatus';

/** The persisted Billing Event statuses (mirrored by `chk_billing_events_status`, migrations 524 and 532). */
export const PERSISTED_BILLING_EVENT_STATUSES = [
  'scheduled', 'pending', 'failed', 'paid', 'waived', 'cancelled', 'overdue',
  // #3864: a checkout the 24-hour expiry closed.
  'expired_24h',
] as const;

export type PersistedBillingEventStatus = typeof PERSISTED_BILLING_EVENT_STATUSES[number];

/**
 * #3816 stage 6: whether a Billing Event is still on its schedule — the fact the
 * dropped `billing_events.is_scheduled` flag stored. It is a classification of the
 * row, not a status: a scheduled obligation (`charge_created`, written by
 * `materialiseScheduledEvents()`) that the billing run has not attempted
 * yet. A `charge_created` row staff append by hand (`POST /payments`,
 * `POST /billing-events`) carries no `billing_date` and is never on a schedule —
 * it read as no status under the flag and still does. Every writer that took an obligation off its schedule also retypes it
 * (`failed_billing`, `recurring_payment`, `waived_billing`) or gives it a
 * `billing_run` attempt, so the flag was this expression stored twice (a
 * `charge_created` row always belongs to a Product Set since migration 254, so no
 * pre-ProductSet ledger row reaches it). A member's or staff's Pay now attempt does not take
 * an obligation off its schedule (it never did): only its completion retypes it.
 */
export function onScheduleSql(alias = 'be'): string {
  return `(${alias}.event_type = 'charge_created' AND ${alias}.billing_date IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM payment_requests pr_o
                     WHERE pr_o.billing_event_id = ${alias}.id AND pr_o.source = 'billing_run'))`;
}

export interface PersistedStatusInput {
  eventType: string;
  cancelled: boolean;
  /** #3864: `billing_events.expired_at` is set (the 24-hour checkout expiry). */
  expired?: boolean;
  /** `onScheduleSql()` for the row. */
  onSchedule: boolean;
  overdue: boolean;
  /** The latest attempt's `payment_requests.status`, `null` with none. */
  latestAttemptStatus: string | null;
  /** The latest attempt's `payment_requests.method`. */
  latestAttemptMethod: string | null;
  /** `product_sets.status` of the event's Product Set, `null` with none. */
  productSetStatus: string | null;
}

/**
 * #3816 stage 2: what the nightly billing run selects. An obligation the run
 * charges is one of its own schedule's (`charge_created`, written by
 * `materialiseScheduledEvents()`) or one it failed to collect (`failed_billing`):
 * the type classifies the row as a recurring obligation, the persisted status
 * says whether it is chargeable. A `payment_recorded` initial event whose
 * checkout attempt failed is also `failed`, but it is a checkout's, settled by
 * its own Pay now / webhook and its activation, never charged by the run.
 */
export const BILLING_RUN_OBLIGATION_TYPES = ['charge_created', 'failed_billing'] as const;

/**
 * The persisted statuses the run selects: a first attempt (`scheduled`), a retry
 * (`failed`), and `overdue`, which the run re-reads so an Overdue obligation whose
 * payer turned Automated is charged (and the overdue mark cleared, #3566). The run
 * never selects `pending`, `paid`, `waived` or `cancelled`.
 */
export const BILLING_RUN_SELECTABLE_STATUSES = ['scheduled', 'failed', 'overdue'] as const;

export function isBillingRunSelectable(status: string | null | undefined): boolean {
  return status != null && (BILLING_RUN_SELECTABLE_STATUSES as readonly string[]).includes(status);
}

/** The run's selection over a `billing_events` alias: due on or before the bound date (one `?`). */
export function billingRunSelectionSql(alias = 'be'): string {
  const q = (xs: readonly string[]) => xs.map((x) => `'${x}'`).join(', ');
  return `${alias}.status IN (${q(BILLING_RUN_SELECTABLE_STATUSES)})
        AND ${alias}.event_type IN (${q(BILLING_RUN_OBLIGATION_TYPES)})
        AND ${alias}.billing_date <= ?`;
}

const PAYMENT_RECORDING_TYPES = new Set(['payment_recorded', 'recurring_payment', 'product_purchase']);

export function persistedBillingEventStatus(i: PersistedStatusInput): PersistedBillingEventStatus | null {
  if (i.expired) return 'expired_24h';
  if (i.cancelled) return 'cancelled';
  const tx = i.latestAttemptStatus;
  if ((tx === 'completed' && i.latestAttemptMethod === 'waive') || i.eventType === 'waived_billing') return 'waived';
  if (tx === 'completed') return 'paid';
  if (tx === 'pending') return 'pending';
  if (i.onSchedule) return i.overdue ? 'overdue' : 'scheduled';
  if (tx === 'failed' || tx === 'expired' || tx === 'expired_24h' || tx === 'cancelled' || i.eventType === 'failed_billing') {
    return i.overdue ? 'overdue' : 'failed';
  }
  if (tx == null && i.eventType === 'payment_recorded' && i.productSetStatus === 'pending_payment') return 'pending';
  if (tx == null && PAYMENT_RECORDING_TYPES.has(i.eventType)) return 'paid';
  return null;
}

/**
 * The same rule as one SQL expression over the `billing_events` row aliased
 * `alias`. Reads `payment_requests` and `product_sets` only, so it may be the
 * right-hand side of an update of the events table (MySQL error 1093 forbids a
 * subquery on the table being updated).
 */
export function persistedBillingEventStatusSql(alias = 'be'): string {
  const latest = (col: string) => `(SELECT pr_s.${col} FROM payment_requests pr_s
      WHERE pr_s.billing_event_id = ${alias}.id
      ORDER BY pr_s.created_at DESC, pr_s.id DESC LIMIT 1)`;
  const tx = latest('status');
  const method = latest('method');
  return `(CASE
    WHEN ${alias}.expired_at IS NOT NULL THEN 'expired_24h'
    WHEN ${alias}.cancelled_at IS NOT NULL THEN 'cancelled'
    WHEN (${tx} = 'completed' AND ${method} = 'waive') OR ${alias}.event_type = 'waived_billing' THEN 'waived'
    WHEN ${tx} = 'completed' THEN 'paid'
    WHEN ${tx} = 'pending' THEN 'pending'
    WHEN ${onScheduleSql(alias)} THEN IF(${alias}.overdue_at IS NOT NULL, 'overdue', 'scheduled')
    WHEN ${tx} IN ('failed', 'expired', 'expired_24h', 'cancelled') OR ${alias}.event_type = 'failed_billing'
      THEN IF(${alias}.overdue_at IS NOT NULL, 'overdue', 'failed')
    WHEN ${tx} IS NULL AND ${alias}.event_type = 'payment_recorded'
      AND (SELECT ps_s.status FROM product_sets ps_s WHERE ps_s.id = ${alias}.product_set_id) = 'pending_payment'
      THEN 'pending'
    WHEN ${tx} IS NULL AND ${alias}.event_type IN ('payment_recorded', 'recurring_payment', 'product_purchase') THEN 'paid'
    ELSE NULL
  END)`;
}

/**
 * #3816 stage 3: the status a Billing Event is **shown** with, read from its
 * persisted `billing_events.status` and never re-derived from the event type or
 * the latest attempt. The refund states stay display (`displayBillingEventStatus()`:
 * a refunded `paid` event); since #3864 a checkout the 24-hour expiry closed is
 * persisted as `expired_24h` and shown as stored. A stored value
 * outside the persisted vocabulary reads as no status rather than being passed on.
 */
export function shownBillingEventStatus(
  persisted: string | null | undefined,
  refundState: string | null | undefined,
): BillingEventStatus | null {
  const status = persisted != null && (PERSISTED_BILLING_EVENT_STATUSES as readonly string[]).includes(persisted)
    ? persisted as PersistedBillingEventStatus
    : null;
  return displayBillingEventStatus(status, refundState);
}

/**
 * #3816 stage 5: the persisted status as the vocabulary the action readers take
 * (`paymentActionsFor()`, `canCancelBillingEvent()`, Pay now, the audit). A stored
 * value outside the persisted vocabulary reads as no status. No display state is
 * applied: a refunded event is `paid` here, as its money was collected.
 */
export function persistedStatusOf(persisted: string | null | undefined): PersistedBillingEventStatus | null {
  return persisted != null && (PERSISTED_BILLING_EVENT_STATUSES as readonly string[]).includes(persisted)
    ? persisted as PersistedBillingEventStatus
    : null;
}

/**
 * #3816 stage 5: a `scheduled` obligation whose billing date is today or earlier
 * (UTC, the date the billing run compares). Staff may settle, retry or waive it
 * like a failed one; a future one is still the run's to attempt.
 */
export function isDueScheduledObligation(
  persisted: string | null | undefined,
  billingDate: Date | string | null | undefined,
  today: string = new Date().toISOString().slice(0, 10),
): boolean {
  if (persistedStatusOf(persisted) !== 'scheduled' || billingDate == null) return false;
  const day = billingDate instanceof Date ? billingDate.toISOString().slice(0, 10) : String(billingDate).slice(0, 10);
  return day <= today;
}
