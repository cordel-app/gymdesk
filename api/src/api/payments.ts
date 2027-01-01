import { planNamesOfSetSql } from './plan-snapshot-lines';
import { methodForNewEvent } from './billing-event-method-default';
import { normalizePaymentStatus } from '../domain/providerPaymentStatus';
import { recordedPayerSql } from './payer-resolution';
import { lineReasonsView } from '../domain/checkoutSummary';
import { storedLineNotes } from '../domain/lineNotes';
import { assignmentOfLegacyIdSql } from '../domain/planAssignments';
import { eventAssignmentSql, eventsOfAssignmentParams, eventsOfAssignmentSql } from '../domain/billingEventOwnership';
import { Router } from 'express';
import { billingEventListFilterSql } from '../domain/billingEventListFilters';
import { loadDerivedBilling } from './derived-billing';
import { db } from '../infra/db';
import { getTenantContext, requireModuleWrite, requireRole } from '../infra/tenantContext';
import type { Request } from 'express';
import { isFeatureEnabled, requireFeatureEnabled } from '../infra/featureFlags';
import {
  cancelBillingEvent, loadRefundOptions, refundBillingEvent,
} from './billing-event-refunds';
import { loadRefundSummaries } from './billing-event-refund-state';
import { loadRefundReceiptsForEvents, refundReceiptPdf } from './refund-receipts';
import { parseQuery, z } from '../infra/validate';
import { recordAudit } from '../infra/audit';
import { sourceForRole } from './billing-events';
import { isUnresolvedBillingEvent, notZeroAmountFailureSql } from '../domain/unresolvedPayment';
import { parseListSort } from '../domain/listSort';
import { PURCHASE_SORT } from '../domain/purchaseListSort';
import { BILLING_EVENT_SORT_KEYS, DEFAULT_BILLING_EVENT_SORT, billingEventComparator } from '../domain/billingEventListSort';
import { actualAmountSql, formatActualAmount } from '../domain/billingEventActualAmount';
import { auditActorField, resolveRequestActor } from '../domain/auditActor';
import { applyPromotionToMembership } from './membership-promotions';
import { billingInvoicesRouter } from './billing-invoices';
import { ensurePaidEventDocumentsLater } from './paid-event-documents';
import { receiptPdf } from './receipt-documents';
import {
  MEMBER_PURCHASES_DEFAULT_LIMIT, MEMBER_PURCHASES_MAX_LIMIT, loadPurchases, memberExistsInGym,
} from './member-purchases';
import { PURCHASE_LIST_STATUSES, type PurchaseListFilter } from '../domain/purchaseListFilters';
import { cancelPendingPurchase, cancelPurchaseResponse, linkedPendingCartOf, reconcilePurchasePayments } from './purchase-cancellation';
import {
  BILLING_EVENT_STATUSES,
  isPaymentCollected,
  isReceiptableEvent,
  paymentActionsFor,
  receiptRefusalReason,
  canCancelBillingEvent,
} from '../domain/billingEventStatus';
import { issueReceiptNumber } from '../domain/receiptNumbers';
import { canChangeEventPaymentMethod, chosenMethodCodeSql, chosenMethodNameSql } from '../domain/billingEventPaymentMethod';
import { changeEventPaymentMethod, readEventPaymentMethod } from './billing-event-payment-method';
import { recordManualPayment, retryBillingEventPayment, waiveBillingEvent } from '../domain/billingEventPayments';
import { payNowAutomated, payNowFlags, payNowHandOff, payNowManual, payNowState } from './billing-event-pay-now';
import { payNowFlowFor, payNowMethodAvailability } from '../domain/billingEventPayNow';
import { purchaseCartExpiredSql } from '../domain/cartExpiry';
import { getRequestLocale } from '../infra/locale';
import { MAX_AUTOMATIC_RETRIES, retryProgress, runAttemptCountSql, runAttemptPositions } from '../domain/billingRetryPolicy';
import { isDueScheduledObligation, persistedStatusOf, shownBillingEventStatus } from '../domain/billingEventPersistedStatus';
import { paymentCoverage, refundCoverage, type PaymentCoverage } from '../domain/memberPaymentView';
import { parseManualPaymentMethod } from '../domain/paymentAttemptMethod';
import { PENDING_PAYMENT_STATUS, commitAssignment } from './assignment-commit';
import { activeProductSetIdForMember, productSetIdForAssignment } from './product-set-bridge';
import { recordBillingEventCreatedAudit } from './billing-event-audit';
import { loadPaymentActivity } from './payment-activity';
import { paymentTransactionActor } from '../domain/paymentActors';
import { isRefreshableTransaction, refreshableLatestTransactionId, refreshStatusAction, type RefreshStatusAction } from '../domain/paymentStatusRefresh';
import { refreshPaymentStatus, refreshableTransactionOfEvent } from './payment-status-refresh';
import { planNameSql } from '../domain/planDisplayName';
import { payerForNewEvent } from './payer-resolution';

/**
 * #129: Payments module — operational payment actions over billing_events.
 * Distinct from /billing-events (finance/accounting view) in:
 *   - no role gate (staff-accessible by default via requireRole('admin','staff'))
 *   - excludes status_changed system events from list views
 *   - exposes apply-promotion as a first-class payment operation
 */

const PAYMENT_EVENT_TYPES = ['charge_created', 'payment_recorded', 'adjustment'] as const;
const SOURCES = ['admin', 'system', 'employee', 'customer', 'provider'] as const;

// #416 — billing-events admin view status filter. `status` is derived (#640: from
// the latest linked Payment Transaction, falling back to `event_type`; see
// `domain/billingEventStatus.ts`), not a stored column, so it can't be pushed
// into SQL WHERE.

// Accepts repeated `status=a&status=b` or a single comma-separated value.
const billingEventStatusParam = z.preprocess((v) => {
  if (v === undefined) return undefined;
  const arr = Array.isArray(v) ? v : [v];
  return arr.flatMap((s) => String(s).split(',').map((x) => x.trim())).filter(Boolean);
}, z.array(z.enum(BILLING_EVENT_STATUSES)).optional());

/** #2886: an optional `YYYY-MM-DD` (a longer ISO value is cut to its date). */
const isoDateParam = z.preprocess(
  (v) => (v === undefined || v === '' ? undefined : String(v).slice(0, 10)),
  z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
);

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

const LIST_SELECT = `
  SELECT be.*,
         m.name AS member_name,
         ct.code AS charge_type_code,
         (SELECT pr.payment_method_name FROM payment_requests pr WHERE pr.billing_event_id = be.id AND pr.payment_method_name IS NOT NULL ORDER BY pr.created_at DESC, pr.id DESC LIMIT 1) AS payment_method_name
  FROM billing_events be
  LEFT JOIN members m ON m.id = be.member_id
  LEFT JOIN charge_types ct ON ct.id = be.charge_type_id
`;

export const paymentsRouter = Router();

/** #2480: the Refund feature flag. Refunds are also the gym `admin` role's alone. */
export const REFUND_FEATURE_KEY = 'payments.billing_events.refund';

/** Whether this caller may refund at all: `requireRole('admin')` + the flag, as the routes enforce. */
async function callerMayRefund(req: Request): Promise<boolean> {
  const ctx = getTenantContext(req);
  if (ctx.role !== 'admin') return false;
  if (ctx.isSuperadmin && !ctx.impersonatedUserId) return true;
  return isFeatureEnabled(REFUND_FEATURE_KEY);
}


paymentsRouter.get('/', async (req, res) => {
  const { gymId } = getTenantContext(req);
  const q = parseQuery(req, res, z.object({
    member_id: z.coerce.number().int().positive().optional(),
    source: z.enum(SOURCES).optional(),
    from: z.string().optional(),
    to: z.string().optional(),
    limit: z.coerce.number().int().min(1).max(MAX_LIMIT).default(DEFAULT_LIMIT),
    offset: z.coerce.number().int().min(0).default(0),
  }));
  if (!q) return;

  const where: string[] = ["be.gym_id = ?", "be.event_type != 'status_changed'"];
  const params: any[] = [gymId];
  if (q.member_id !== undefined) { where.push('be.member_id = ?'); params.push(q.member_id); }
  if (q.source) { where.push('be.source = ?'); params.push(q.source); }
  if (q.from) { where.push('be.created_at >= ?'); params.push(q.from.length === 10 ? `${q.from} 00:00:00` : q.from); }
  if (q.to) { where.push('be.created_at <= ?'); params.push(q.to.length === 10 ? `${q.to} 23:59:59` : q.to); }

  const limit = Math.trunc(q.limit);
  const offset = Math.trunc(q.offset);
  const whereSql = where.join(' AND ');

  const { rows: countRows } = await db.query(
    `SELECT COUNT(*) AS total FROM billing_events be WHERE ${whereSql}`, params,
  );
  const { rows } = await db.query(
    `${LIST_SELECT} WHERE ${whereSql} ORDER BY be.created_at DESC, be.id DESC LIMIT ${limit} OFFSET ${offset}`,
    params,
  );
  res.json({ items: rows, total: Number(countRows[0].total), limit, offset });
});

paymentsRouter.post('/', requireModuleWrite('PAYMENTS'), async (req, res, next) => {
  const { gymId, userId, role } = getTenantContext(req);
  const { event_type, member_id, user_membership_id, charge_type_id, amount, notes, source } = req.body;

  if (!PAYMENT_EVENT_TYPES.includes(event_type)) {
    return res.status(400).json({ error: `event_type must be one of: ${PAYMENT_EVENT_TYPES.join(', ')}` });
  }
  if (source && !SOURCES.includes(source)) {
    return res.status(400).json({ error: `source must be one of: ${SOURCES.join(', ')}` });
  }
  if (!member_id && !user_membership_id) {
    return res.status(400).json({ error: 'member_id or user_membership_id is required' });
  }

  const parsedAmount = amount != null && amount !== '' ? parseFloat(amount) : null;
  if (parsedAmount !== null && isNaN(parsedAmount)) {
    return res.status(400).json({ error: 'amount must be a number' });
  }
  if (event_type === 'payment_recorded' || event_type === 'charge_created') {
    if (parsedAmount === null || parsedAmount <= 0) {
      return res.status(400).json({ error: 'amount must be greater than 0' });
    }
    if (!charge_type_id) {
      return res.status(400).json({ error: 'charge_type_id is required' });
    }
  }
  if (event_type === 'adjustment' && (parsedAmount === null || parsedAmount === 0)) {
    return res.status(400).json({ error: 'amount is required and must be non-zero for adjustments' });
  }

  if (charge_type_id) {
    const { rows } = await db.query('SELECT id FROM charge_types WHERE id = ? AND active = TRUE', [charge_type_id]);
    if (rows.length === 0) return res.status(400).json({ error: 'Unknown or inactive charge type' });
  }

  let memberId: number | null = member_id ?? null;
  if (user_membership_id) {
    const { rows } = await db.query(
      // #2125 M6b-10: the assignment's owner is its current plan snapshot's.
      `SELECT pa.anchor_plan_snapshot_id AS id, pa.member_id FROM plan_snapshots pa
        WHERE ${assignmentOfLegacyIdSql('?')} AND pa.gym_id = ?`,
      [user_membership_id, gymId],
    );
    if (rows.length === 0) return res.status(404).json({ error: 'Membership not found' });
    if (memberId && Number(memberId) !== rows[0].member_id) {
      return res.status(400).json({ error: 'member_id does not match the membership' });
    }
    memberId = rows[0].member_id;
  } else {
    const { rows } = await db.query('SELECT id FROM members WHERE id = ? AND gym_id = ?', [memberId, gymId]);
    if (rows.length === 0) return res.status(404).json({ error: 'Member not found' });
  }

  try {
    // #1108 stage 2: money recorded against a Pending Payment row is its first
    // payment, so the row is committed exactly as `POST /user-memberships/:id/record-payment`
    // commits it — one rule, however the cash was recorded, and one transaction
    // with the ledger row, so neither can land without the other. A row in any
    // other status is the ordinary case and commits nothing.
    const row = await db.transaction(async (tx) => {
      // #1325 PR 3b: a money row belongs to a ProductSet — the assignment's
      // (pending first), else the member's Active one; a member with none has
      // nothing to record it against.
      const setId = user_membership_id
        ? await productSetIdForAssignment(tx, gymId, Number(user_membership_id))
        : await activeProductSetIdForMember(tx, gymId, Number(memberId));
      if (setId == null) {
        throw Object.assign(new Error('This member has no ProductSet to record the event against'), { status: 400 });
      }
      const payerId = await payerForNewEvent(tx, gymId, Number(memberId));
      const { insertId } = await tx.query(
        `INSERT INTO billing_events
         (gym_id, product_set_id, member_id, payer_member_id, payment_method, event_type, charge_type_id, source, created_by, amount, notes)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          gymId, setId, memberId, payerId, await methodForNewEvent(tx, gymId, payerId), event_type, charge_type_id ?? null,
          source ?? sourceForRole(role), resolveRequestActor(getTenantContext(req)), parsedAmount,
          notes && String(notes).trim() ? String(notes).trim() : null,
        ],
      );
      await recordBillingEventCreatedAudit(tx, gymId, Number(insertId));
      if (event_type === 'payment_recorded' && user_membership_id) {
        const outcome = await commitAssignment(tx, {
          gymId, userMembershipId: user_membership_id, fromStatuses: [PENDING_PAYMENT_STATUS],
          resolution: null, source: sourceForRole(role), actorUserId: userId,
          actor: resolveRequestActor(getTenantContext(req)),
        });
        if (outcome.kind !== 'committed' && outcome.kind !== 'not_committable' && outcome.kind !== 'not_found') {
          throw Object.assign(
            new Error(outcome.kind === 'bad_date' ? outcome.message : `Membership could not be activated: ${outcome.kind}`),
            { status: 400 },
          );
        }
      }
      const { rows } = await tx.query(`${LIST_SELECT} WHERE be.id = ?`, [insertId]);
      return rows[0];
    });
    recordAudit(req, { action: 'append', entityType: 'billing_event', entityId: row.id, next: row });
    res.status(201).json(row);
  } catch (err: any) {
    if (err?.status) return res.status(err.status).json({ error: err.message });
    next(err);
  }
});

paymentsRouter.get('/member/:memberId', async (req, res) => {
  const { gymId } = getTenantContext(req);
  const memberId = parseInt(String(req.params.memberId), 10);
  if (!memberId) return res.status(400).json({ error: 'Invalid memberId' });

  const { rows: memberRows } = await db.query('SELECT id FROM members WHERE id = ? AND gym_id = ?', [memberId, gymId]);
  if (memberRows.length === 0) return res.status(404).json({ error: 'Member not found' });

  const pq = parseQuery(req, res, z.object({
    limit: z.coerce.number().int().min(1).max(MAX_LIMIT).default(DEFAULT_LIMIT),
    offset: z.coerce.number().int().min(0).default(0),
  }));
  if (!pq) return;
  const limit = Math.trunc(pq.limit);
  const offset = Math.trunc(pq.offset);

  const { rows: countRows } = await db.query(
    "SELECT COUNT(*) AS total FROM billing_events be WHERE be.gym_id = ? AND be.member_id = ? AND be.event_type != 'status_changed'",
    [gymId, memberId],
  );
  const { rows } = await db.query(
    `${LIST_SELECT} WHERE be.gym_id = ? AND be.member_id = ? AND be.event_type != 'status_changed' ORDER BY be.created_at DESC, be.id DESC LIMIT ${limit} OFFSET ${offset}`,
    [gymId, memberId],
  );
  res.json({ items: rows, total: Number(countRows[0].total), limit, offset });
});

// ── Purchases (#3273, gym-wide since #3613) ───────────────────────────────────
// With `member_id`: the Member card's Purchases tab, one row per `purchases.id` the Member owns or
// benefits from. Without it (#3613): Payments & Billing → Purchases, every purchase of the gym,
// narrowed by the Billing Events list's filters read for a purchase (`domain/purchaseListFilters.ts`).
// Read-only, behind the same PAYMENTS read access and flag as the Payments tab.
const purchaseStatusParam = z.preprocess((v) => {
  if (v === undefined) return undefined;
  const arr = Array.isArray(v) ? v : [v];
  return arr.flatMap((s) => String(s).split(',').map((x) => x.trim())).filter(Boolean);
}, z.array(z.enum(PURCHASE_LIST_STATUSES)).optional());

paymentsRouter.get('/purchases', async (req, res, next) => {
  const { gymId, role } = getTenantContext(req);
  // A staff view: PAYMENTS is `R_OWN` for a member, and this route names any member of the gym.
  if (role === 'member') return res.status(403).json({ error: 'Forbidden' });
  const q = parseQuery(req, res, z.object({
    member_id: z.coerce.number().int().positive().optional(),
    // #3307 stage 4 — one purchase of that Member (the Products Summary's detail); #3613 the ID filter.
    purchase_id: z.coerce.number().int().positive().optional(),
    product: z.string().trim().max(255).optional(),
    processed_by: z.string().trim().max(255).optional(),
    payment_method: z.string().trim().max(50).optional(),
    from: isoDateParam,
    to: isoDateParam,
    amount_min: z.coerce.number().finite().optional(),
    amount_max: z.coerce.number().finite().optional(),
    status: purchaseStatusParam,
    limit: z.coerce.number().int().min(1).max(MEMBER_PURCHASES_MAX_LIMIT).default(MEMBER_PURCHASES_DEFAULT_LIMIT),
    offset: z.coerce.number().int().min(0).default(0),
  }));
  if (!q) return;
  try {
    if (q.member_id !== undefined && !(await memberExistsInGym(gymId, q.member_id))) {
      return res.status(404).json({ error: 'Member not found' });
    }
    const filter: PurchaseListFilter = {
      product: q.product, processed_by: q.processed_by, payment_method: q.payment_method,
      date_from: q.from, date_to: q.to, amount_min: q.amount_min, amount_max: q.amount_max, status: q.status,
    };
    const { items, total } = await loadPurchases(gymId, {
      memberId: q.member_id, purchaseId: q.purchase_id, filter, limit: q.limit, offset: q.offset,
      // #4260: the clicked header's column, from the route's own declaration (never request SQL).
      orderBy: parseListSort(req.query as Record<string, unknown>, PURCHASE_SORT).orderBy,
    });
    res.json({ items, total, limit: q.limit, offset: q.offset });
  } catch (err) {
    next(err);
  }
});

/**
 * POST /payments/purchases/:id/cancel — #3355 stage 3. Staff cancel a Purchase awaiting its payment
 * (`cancelPendingPurchase()`): kept as `cancelled` with its Billing Events when it has any, hard-deleted
 * when it has none; the plans it marked are restored either way. The provider is asked first.
 */
paymentsRouter.post('/purchases/:id/cancel', requireModuleWrite('PAYMENTS'), async (req, res, next) => {
  const ctx = getTenantContext(req);
  if (ctx.role === 'member') return res.status(403).json({ error: 'Forbidden' });
  const purchaseId = parseInt(String(req.params.id), 10);
  if (!purchaseId) return res.status(400).json({ error: 'Invalid id' });
  try {
    const { gymId } = ctx;
    const { logger } = await import('../lib/logger');
    await reconcilePurchasePayments(gymId, purchaseId, logger);
    const out = await db.transaction((tx) => cancelPendingPurchase(tx, gymId, purchaseId, {
      actor: resolveRequestActor(ctx), actorUserId: ctx.userId ?? null, source: sourceForRole(ctx.role),
    }));
    const failure = cancelPurchaseResponse(out);
    if (failure) return res.status(failure.status).json(failure.body);
    if (out.kind === 'cancelled') {
      recordAudit(req, {
        action: 'cancel', entityType: 'purchase', entityId: purchaseId,
        previous: { status: 'pending_payment' },
        next: { status: out.mode === 'kept' ? 'cancelled' : 'deleted' },
      });
    }
    res.json({ purchase_id: purchaseId, status: out.kind === 'cancelled' && out.mode === 'deleted' ? 'deleted' : 'cancelled' });
  } catch (err) {
    next(err);
  }
});

// ── Billing Events (admin view) ───────────────────────────────────────────────
// Billing Event = billing_events row (parent); Payment Transaction = payment_requests row (child).
// Every row comes from the ledger: a ProductSet's future obligations are persisted (#1325).

/**
 * mysql2 hands back DATE columns as JS Date objects at UTC midnight (pool
 * timezone 'Z'), so `String(date).slice(0, 10)` yields "Wed Oct 21" instead of
 * an ISO date. Normalises either representation to YYYY-MM-DD.
 */
function toDateOnly(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return String(value).slice(0, 10);
}

/**
 * #2886 / #4668: the query of the Billing Events list, spelled once for the paged list
 * (`GET /payments/billing-events`) and its Excel export (`GET /payments/billing-events/export`),
 * so the export can never narrow differently from the list it was taken from.
 */
const billingEventListQuery = z.object({
  member_id: z.coerce.number().int().positive().optional(),
  // #4645: the events this Member pays (the Member card's Payments tab): the recorded payer,
  // `payer_member_id` else the beneficiary (`recordedPayerSql()`), never the beneficiary alone.
  payer_member_id: z.coerce.number().int().positive().optional(),
  // #1521: one specific event (the Member card's *View billing event*).
  id: z.coerce.number().int().positive().optional(),
  // #2553: every event of one Assigned Membership Plan, across all the
  // ProductSet versions of its chain (the same predicate as the card's ledger).
  user_membership_id: z.coerce.number().int().positive().optional(),
  status: billingEventStatusParam,
  // #2886: the event's billing date as the list shows it, inclusive.
  from: isoDateParam,
  to: isoDateParam,
  // #2886: Product (partial name), Processed by, Payment method, Amount range.
  product: z.string().trim().max(255).optional(),
  processed_by: z.string().trim().max(255).optional(),
  payment_method: z.string().trim().max(50).optional(),
  amount_min: z.coerce.number().finite().optional(),
  amount_max: z.coerce.number().finite().optional(),
  // #779: `asc` turns the failed filter into a work queue, oldest first.
  order: z.enum(['asc', 'desc']).default('desc'),
  // #3638: the column the list is sorted by (`order` is its direction).
  sort: z.enum(BILLING_EVENT_SORT_KEYS).default(DEFAULT_BILLING_EVENT_SORT),
});
type BillingEventListQuery = z.infer<typeof billingEventListQuery>;

// #639: `created_at` is the ledger row's own creation instant (ISO datetime,
// UTC). `next_payment_date` is when the next payment is scheduled to run for
// the membership the event belongs to — i.e. its next billing date, derived
// from the ledger (`loadDerivedBilling()`), the date the nightly run charges on. It is null (rendered as
// "—") when the event has no membership, or the membership is no longer active,
// or nothing is scheduled. It is a DATE column, so it carries no time of day.
type BillingEventRow = {
  id: number | null; type: 'real' | 'virtual';
  member_id: number; member_name: string | null;
  /**
   * #4669: the Member who pays the event (`billing_events.payer_member_id`, the Family Owner in force
   * when it was written) and that Member's own name. Both null when no payer is recorded — never
   * filled in from the beneficiary or the actor.
   */
  payer_member_id: number | null; payer_name: string | null;
  user_membership_id: number | null; plan_name: string | null;
  /** #2940: the event's generated name; null for an event written before it (shown as before). */
  name: string | null;
  /** #3251 stage 3: the cart (`purchases`) whose checkout wrote the event; null otherwise. */
  purchase_id: number | null;
  billing_date: string; amount: string | null;
  /** #4221: the net money collected (`domain/billingEventActualAmount.ts`). */
  actual_amount: string;
  event_type: string; status: string | null; currency: string | null;
  /** #4761: the event still awaits a payment (`isUnresolvedBillingEvent()`); the Member card's tab splits on it. */
  is_unresolved: boolean;
  created_at: string | null; next_payment_date: string | null;
  /** #2565: same value the detail read reports. */
  normalized_payment_status: string | null;
  /** #640: whether Retry Payment / Manual payment apply to this row. */
  payment_actions_available: boolean;
  /** #1459: the individual actions the row's `⋮` menu offers. */
  can_retry: boolean;
  can_pay_cash: boolean;
  can_pay_card: boolean;
  can_waive: boolean;
  /** #3442: Pay now is offered (Failed, Pending payment or Scheduled, not yet paid). */
  can_pay_now: boolean;
  /** #3442: why Pay now refuses (the event's cart was cancelled or expired), shown before any method. */
  pay_now_block: 'cart_cancelled' | 'cart_expired' | null;
  /** #1459: a first payment settles through `POST /user-memberships/:id/record-payment`. */
  first_payment: boolean;
  /** #2480: the latest attempt's payment method snapshot; #4896: while scheduled or overdue, the method chosen for the event. */
  payment_method_name: string | null;
  /** #4896: Change payment method is offered (scheduled only). */
  can_change_payment_method: boolean;
  /** #2480: `billing_events.attempt_count`, the authoritative total. */
  attempt_count: number;
  /** #4906: the Attempts display, `retry_count/max_retries` (`retryProgress()`). */
  retry_count: number;
  max_retries: number | null;
  cancelled_at: string | null;
  can_cancel: boolean;
  can_refund: boolean;
  /** #4142: the ⋮ menu's Refresh payment status — enabled, disabled (no provider reference) or absent. */
  refresh_status_action: RefreshStatusAction | null;
  refunded_amount: string | null;
  refundable_amount: string | null;
  refund_state: string | null;
  /** #3298: the operation chips, the same rule as the member's (#3297). */
  payment_type: PaymentCoverage | null;
  refund_type: PaymentCoverage | null;
  /** #2648 stage 6: the ⋮ menu's Generate Receipt / Generate Complete Invoice. */
  receipt_number: string | null;
  can_issue_receipt: boolean;
  has_full_invoice: boolean;
  /** #2935: the event's Refund Receipts, one per completed refund, oldest first. */
  refund_receipts: { id: number; receipt_number: string; payment_request_id: number; issued_at: string | null }[];
  /** #3605: when the event's latest Payment Transaction was created; null with none. */
  last_transaction_at: string | null;
  /** #3605: who took the event's latest action; `actor_is_job` for a run or webhook. */
  actor: string | null;
  actor_is_job: boolean;
};

/**
 * #4668: every Billing Event the list's filters and sort select, in list order — the list pages
 * through it and the export takes all of it. The status filter applies here too, because the
 * shown status is derived in JS (`shownBillingEventStatus()`), not in SQL.
 */
async function loadBillingEventList(req: Request, q: BillingEventListQuery): Promise<BillingEventRow[]> {
  const { gymId } = getTenantContext(req);
  // ── Real (past) billing events ──
  // #3332: a retired `status_changed` row is history and never listed, and a
  // card verification with no attempt says nothing a Billing Event list needs.
  const where: string[] = [
    'be.gym_id = ?',
    "be.event_type <> 'status_changed'",
    `NOT (be.event_type = 'card_verification'
          AND NOT EXISTS (SELECT 1 FROM payment_requests prv WHERE prv.billing_event_id = be.id))`,
  ];
  const params: any[] = [gymId];
  if (q.member_id !== undefined) { where.push('be.member_id = ?'); params.push(q.member_id); }
  if (q.payer_member_id !== undefined) { where.push(`${recordedPayerSql('be')} = ?`); params.push(q.payer_member_id); }
  if (q.id !== undefined) { where.push('be.id = ?'); params.push(q.id); }
  if (q.user_membership_id !== undefined) {
    where.push(eventsOfAssignmentSql());
    params.push(...eventsOfAssignmentParams(gymId, q.user_membership_id));
  }
  const filter = billingEventListFilterSql({
    product: q.product, processed_by: q.processed_by, payment_method: q.payment_method,
    date_from: q.from, date_to: q.to, amount_min: q.amount_min, amount_max: q.amount_max,
  });
  where.push(...filter.clauses);
  params.push(...filter.params);
  const whereSql = where.join(' AND ');

  const { rows: realRows } = await db.query<{
    id: number; member_id: number; member_name: string | null;
    payer_member_id: number | null; payer_name: string | null;
    user_membership_id: number | null; plan_name: string | null; event_name: string | null;
    purchase_id: number | null;
    created_at: Date; amount: string | null; event_type: string;
    currency: string | null;
    membership_status: string | null;
    latest_tx_status: string | null;
    collected_amount: string | null;
    actual_amount: string | null;
    event_billing_date: Date | string | null; overdue: number | boolean;
    persisted_status: string | null;
    from_product_set: number | boolean;
    latest_provider_status: string | null;
    latest_tx: unknown;
    cancelled_at: Date | null;
    expired_at: Date | null;
    expires_at: Date | null;
    attempt_count: number | string | null;
    run_attempts: number | string;
    payment_method_name: string | null;
    receipt_number: string | null;
    has_full_invoice: number | boolean;
    completed_attempts: number | string;
    be_created_by: string | null; modified_at: Date | null; modified_by: string | null;
    cart_status: string | null;
    cart_clock_expired: number | boolean | null;
  }>(
    `SELECT be.id, be.member_id, m.name AS member_name,
            -- #4669: the recorded payer and the canonical name of its Member row; never the actor.
            be.payer_member_id, pm.name AS payer_name,
            -- #3442: Pay now's eligibility (a completed attempt is terminal; a cancelled or expired cart blocks).
            (SELECT COUNT(*) FROM payment_requests pr
              WHERE pr.billing_event_id = be.id AND pr.status = 'completed'
                AND COALESCE(pr.transaction_type, 'payment') <> 'refund') AS completed_attempts,
            pu.status AS cart_status,
            (pu.id IS NOT NULL AND ${purchaseCartExpiredSql('pu')}) AS cart_clock_expired,
            be.receipt_number,
            EXISTS (SELECT 1 FROM invoices i WHERE i.billing_event_id = be.id AND i.gym_id = be.gym_id
                      AND i.invoice_type = 'full' AND i.related_invoice_id IS NULL AND i.status = 'issued') AS has_full_invoice,
            ${eventAssignmentSql()} AS user_membership_id,
            COALESCE(${planNameSql('mp')}, ${planNamesOfSetSql('be.product_set_id')}) AS plan_name,
            be.name AS event_name, be.purchase_id,
            be.created_at, be.amount, be.event_type, NULL AS currency,
            be.created_by AS be_created_by, be.modified_at, be.modified_by,
            be.billing_date AS event_billing_date, (be.overdue_at IS NOT NULL) AS overdue,
            be.status AS persisted_status,
            (be.product_set_id IS NOT NULL) AS from_product_set,
            be.cancelled_at, be.expired_at, be.expires_at, be.attempt_count,
            ${runAttemptCountSql('be')} AS run_attempts,
            -- #4896: the method chosen for an event awaiting collection, else the latest attempt's snapshot.
            COALESCE(${chosenMethodNameSql('be')}, (SELECT pr.payment_method_name FROM payment_requests pr
              WHERE pr.billing_event_id = be.id AND pr.payment_method_name IS NOT NULL
              ORDER BY pr.created_at DESC, pr.id DESC LIMIT 1)) AS payment_method_name,
            ps_pa.status AS membership_status,
            (SELECT pr.status FROM payment_requests pr
              WHERE pr.billing_event_id = be.id
              ORDER BY pr.created_at DESC, pr.id DESC LIMIT 1) AS latest_tx_status,
            -- #3298: the money collected, for the Full / Partial Payment chip (#3297's rule).
            (SELECT pr.amount FROM payment_requests pr
              WHERE pr.billing_event_id = be.id AND pr.transaction_type = 'payment' AND pr.status = 'completed'
              ORDER BY pr.created_at DESC, pr.id DESC LIMIT 1) AS collected_amount,
            -- #4221: completed payments less completed refunds, waivers excluded.
            ${actualAmountSql('be')} AS actual_amount,
            (SELECT pr.provider_status FROM payment_requests pr
              WHERE pr.billing_event_id = be.id
              ORDER BY pr.created_at DESC, pr.id DESC LIMIT 1) AS latest_provider_status,
            -- #4142: the latest Payment Transaction, for the ⋮ menu's Refresh payment status.
            (SELECT JSON_OBJECT('method', pr.method, 'transaction_type', pr.transaction_type,
                                'provider_ref', pr.provider_ref)
               FROM payment_requests pr
              WHERE pr.billing_event_id = be.id
              ORDER BY pr.created_at DESC, pr.id DESC LIMIT 1) AS latest_tx
     FROM billing_events be
     LEFT JOIN members m ON m.id = be.member_id
     LEFT JOIN members pm ON pm.id = be.payer_member_id AND pm.gym_id = be.gym_id
     LEFT JOIN product_sets ps ON ps.id = be.product_set_id
     LEFT JOIN purchases pu ON pu.id = be.purchase_id AND pu.gym_id = be.gym_id
     -- #2125 M6b-16: the assignment's plan and status are its current plan snapshot's.
     LEFT JOIN plan_snapshots ps_pa
       ON ps_pa.gym_id = be.gym_id AND ${assignmentOfLegacyIdSql(eventAssignmentSql(), 'ps_pa')}
     LEFT JOIN membership_plans mp ON mp.id = ps_pa.membership_plan_id
     WHERE ${whereSql}
     ORDER BY be.created_at DESC, be.id DESC
     LIMIT 10000`,
    params,
  );


  // #1325: the persisted, not-yet-executed events of a ProductSet are
  // obligations still ahead (`scheduled`), listed with the due date they carry;
  // every other event keeps the ledger's own creation date.
  // #1325 PR 3c: the next payment date of the membership an event belongs to
  // is the ProductSet's next scheduled event, read off the ledger.
  const derivedByUm = await loadDerivedBilling(
    gymId, realRows.map((r) => Number(r.user_membership_id)).filter((n) => Number.isInteger(n) && n > 0));
  const mayRefund = await callerMayRefund(req);
  const refundsByEvent = await loadRefundSummaries(gymId, realRows.map((r) => Number(r.id)));
  const refundReceiptsByEvent = await loadRefundReceiptsForEvents(db, gymId, realRows.map((r) => Number(r.id)));
  const activityByEvent = await loadPaymentActivity(gymId, realRows.map((r) => ({
    id: Number(r.id), created_at: r.created_at, created_by: r.be_created_by,
    modified_at: r.modified_at, modified_by: r.modified_by,
  })));
  const past: BillingEventRow[] = realRows.map((r) => {
    const cancelled = r.cancelled_at != null;
    // #3816 stage 5: the payment actions, Cancel and Pay now read the persisted status.
    const status = persistedStatusOf(r.persisted_status);
    const refund = refundsByEvent.get(Number(r.id));
    return {
      id: r.id,
      type: 'real' as const,
      member_id: r.member_id,
      member_name: r.member_name,
      payer_member_id: r.payer_member_id != null ? Number(r.payer_member_id) : null,
      payer_name: r.payer_name ?? null,
      user_membership_id: r.user_membership_id,
      plan_name: r.plan_name,
      name: r.event_name ?? null,
      purchase_id: r.purchase_id != null ? Number(r.purchase_id) : null,
      billing_date: r.event_billing_date != null
        ? toDateOnly(r.event_billing_date) as string
        : new Date(r.created_at).toISOString().slice(0, 10),
      created_at: new Date(r.created_at).toISOString(),
      next_payment_date: r.membership_status === 'active' ? (derivedByUm.get(Number(r.user_membership_id))?.next_billing_date ?? null) : null,
      // #3352: the provider's own status alone; a refund is the event's `status`, never this field.
      normalized_payment_status: normalizePaymentStatus(r.latest_provider_status),
      amount: r.amount,
      actual_amount: formatActualAmount(r.actual_amount),
      event_type: r.event_type,
      // #3816 stage 3: the status shown is the persisted one (`billing_events.status`).
      status: shownBillingEventStatus(r.persisted_status, refund?.refund_state),
      is_unresolved: isUnresolvedBillingEvent(shownBillingEventStatus(r.persisted_status, refund?.refund_state), r.amount),
      currency: r.currency,
      payment_method_name: r.payment_method_name ?? null,
      attempt_count: Number(r.attempt_count ?? 0),
      ...retryProgress(r.event_type, r.run_attempts),
      cancelled_at: r.cancelled_at ? new Date(r.cancelled_at).toISOString() : null,
      // #3865: the checkout's 24-hour deadline (NULL: an event that never expires this way).
      expires_at: r.expires_at ? new Date(r.expires_at).toISOString() : null,
      can_cancel: canCancelBillingEvent(status),
      can_change_payment_method: canChangeEventPaymentMethod(status),
      can_refund: mayRefund && isPaymentCollected(r.event_type, r.latest_tx_status) && refund != null && Number(refund.refundable_amount) > 0,
      refresh_status_action: refreshStatusAction(
        r.latest_tx == null ? null : (typeof r.latest_tx === 'string' ? JSON.parse(r.latest_tx) : r.latest_tx)),
      refunded_amount: refund?.refunded_amount ?? null,
      refundable_amount: refund?.refundable_amount ?? null,
      refund_state: refund?.refund_state ?? null,
      payment_type: paymentCoverage(r.collected_amount, r.amount),
      refund_type: refundCoverage(refund?.refund_state),
      // #2648 stage 6: the same eligibility the Details read reports (#787).
      receipt_number: r.receipt_number ?? null,
      can_issue_receipt: isReceiptableEvent(r.event_type, r.latest_tx_status) && parseFloat(r.amount ?? '0') > 0,
      has_full_invoice: Number(r.has_full_invoice) === 1,
      refund_receipts: (refundReceiptsByEvent.get(Number(r.id)) ?? [])
        .map((rr) => ({
          id: rr.id, receipt_number: rr.receipt_number, payment_request_id: rr.payment_request_id,
          issued_at: rr.issued_at ? new Date(rr.issued_at).toISOString() : null,
        })),
      last_transaction_at: activityByEvent.get(Number(r.id))?.last_transaction_at ?? null,
      actor: activityByEvent.get(Number(r.id))?.actor ?? null,
      actor_is_job: activityByEvent.get(Number(r.id))?.actor_is_job ?? false,
      // A transaction needs a membership to hang off, and a charge needs an
      // amount — an event missing either offers no payment action.
      ...(() => {
        const a = paymentActionsFor({
          status,
          eventType: r.event_type,
          scheduledAndDue: isDueScheduledObligation(r.persisted_status, toDateOnly(r.event_billing_date)),
          linked: r.user_membership_id != null || Number(r.from_product_set) === 1,
          membershipStatus: r.membership_status,
          hasMembership: r.user_membership_id != null,
          amount: parseFloat(r.amount ?? '0'),
        });
        return {
          payment_actions_available: a.retry || a.payCash,
          can_retry: a.retry, can_pay_cash: a.payCash, can_pay_card: a.payCard,
          can_waive: a.waive, first_payment: a.firstPayment,
          ...payNowFlags({
            status, eventType: r.event_type, cancelled,
            hasCompletedAttempt: Number(r.completed_attempts) > 0,
            linked: Number(r.from_product_set) === 1, amount: parseFloat(r.amount ?? '0'),
            cartStatus: r.cart_status, eventExpired: r.expired_at != null,
            cartClockExpired: Number(r.cart_clock_expired) === 1,
          }),
        };
      })(),
    };
  });

  // #1325 PR 3c: nothing is projected here any more — a ProductSet's future
  // obligations are persisted (`scheduled`) and listed above.
  const future: BillingEventRow[] = [];

  // #3638: sorted by the requested column (billing date unless one was
  // clicked), DESC unless `order=asc`, before the status filter and the page.
  const merged = [...past, ...future].sort(billingEventComparator(q.sort, q.order));
  return q.status?.length ? merged.filter((r) => q.status!.includes(r.status as any)) : merged;
}

paymentsRouter.get('/billing-events', async (req, res, next) => {
  const q = parseQuery(req, res, billingEventListQuery.extend({
    limit: z.coerce.number().int().min(1).max(MAX_LIMIT).default(DEFAULT_LIMIT),
    offset: z.coerce.number().int().min(0).default(0),
  }));
  if (!q) return;
  try {
    const all = await loadBillingEventList(req, q);
    const total = all.length;
    const items = all.slice(q.offset, q.offset + q.limit);
    res.json({ items, total, limit: q.limit, offset: q.offset });
  } catch (err) {
    next(err);
  }
});

/**
 * GET /payments/billing-events/export — #4668. Every Billing Event the list's filters select,
 * unpaged and in the list's order, for the page's *Export to Excel*: the same query
 * (`billingEventListQuery`) read by the same loader as the list, so the file holds exactly
 * what the list pages through. The admin lays the rows out as an .xlsx (headers and status
 * labels are its locale's); nothing is decided here that the list does not decide.
 *
 * A staff view, like Purchases: PAYMENTS is `R_OWN` for a member, and this names any member
 * of the gym, so the `member` role is refused. Registered before `/billing-events/:id`.
 */
paymentsRouter.get('/billing-events/export', async (req, res, next) => {
  if (getTenantContext(req).role === 'member') return res.status(403).json({ error: 'Forbidden' });
  const q = parseQuery(req, res, billingEventListQuery);
  if (!q) return;
  try {
    const items = await loadBillingEventList(req, q);
    res.json({ items, total: items.length });
  } catch (err) {
    next(err);
  }
});

export interface FailedPaymentsAttention {
  /** Billing Events whose persisted status is `failed` (#3816), a failed payment of 0 left out (#4761). */
  count: number;
  /** Creation instant of the oldest of them (ISO, UTC), or null when count is 0. */
  oldest_created_at: string | null;
}

/**
 * #779: the failed payments awaiting a staff decision, for one gym.
 *
 * The population the Billing Events list returns for `status=failed` (since #3816
 * stage 4 both read the persisted `billing_events.status`), less the one-off
 * purchases, card verifications and, since #4761, the failed payments of 0, which
 * owe nothing: that list is the ledger and still shows them.
 *
 * Events, not memberships: an event is one entry however many times the run retries
 * it (#4906). A rejected *first* payment writes no Billing Event (the
 * webhook inserts `payment_recorded` only on `completed`), so it is not counted.
 */
/**
 * #4645: with `payerMemberId`, only the events that Member pays (the Member card's Payments
 * tab badge counts the rows that tab lists, `?payer_member_id=`).
 */
export async function loadFailedPaymentsAttention(gymId: string, payerMemberId?: number): Promise<FailedPaymentsAttention> {
  const { rows } = await db.query<{ cnt: number | string; oldest: Date | string | null }>(
    `SELECT COUNT(*) AS cnt, MIN(be.created_at) AS oldest
       FROM billing_events be
      WHERE be.gym_id = ?${payerMemberId === undefined ? '' : ` AND ${recordedPayerSql('be')} = ?`}
        AND be.event_type NOT IN ('product_purchase', 'card_verification')
        AND be.status = 'failed'
        AND ${notZeroAmountFailureSql('be')}`,
    payerMemberId === undefined ? [gymId] : [gymId, payerMemberId],
  );
  const count = Number(rows[0]?.cnt ?? 0);
  const oldest = count > 0 && rows[0]?.oldest != null ? new Date(rows[0].oldest) : null;
  return { count, oldest_created_at: oldest ? oldest.toISOString() : null };
}

/**
 * GET /payments/billing-events/attention — #779.
 *
 * `{ count, oldest_created_at }` for the sidebar badge, which polls it. Read
 * access to PAYMENTS is the whole gate (app.ts); the Retry / Manual payment
 * actions on each row stay behind `requireModuleWrite('PAYMENTS')`.
 * Registered before `/billing-events/:id` so `attention` is not read as an id.
 */
/**
 * GET /payments/billing-events/filter-options — #2886.
 *
 * What the list's *Processed by* and *Payment method* filters offer: the values
 * present on this gym's events and attempts (never a declared list), so a value
 * offered always matches at least one row.
 */
paymentsRouter.get('/billing-events/filter-options', async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  try {
    const { rows: actors } = await db.query<{ name: string }>(
      `SELECT DISTINCT a.name FROM (
         SELECT be.created_by AS name FROM billing_events be WHERE be.gym_id = ? AND be.created_by IS NOT NULL
         UNION
         SELECT pr.created_by AS name FROM payment_requests pr
           JOIN billing_events be ON be.id = pr.billing_event_id
          WHERE be.gym_id = ? AND pr.created_by IS NOT NULL
       ) a WHERE a.name <> '' ORDER BY a.name`,
      [gymId, gymId],
    );
    const { rows: methods } = await db.query<{ code: string; name: string }>(
      `SELECT x.code, MIN(x.name) AS name FROM (
         SELECT pr.payment_method_code AS code, pr.payment_method_name AS name
           FROM payment_requests pr
           JOIN billing_events be ON be.id = pr.billing_event_id
          WHERE be.gym_id = ? AND pr.payment_method_code IS NOT NULL AND pr.payment_method_name IS NOT NULL
         UNION ALL
         -- #4896: a method chosen for an event that has no attempt yet.
         SELECT ${chosenMethodCodeSql('be')}, ${chosenMethodNameSql('be')}
           FROM billing_events be WHERE be.gym_id = ? AND be.payment_method IS NOT NULL
       ) x WHERE x.code IS NOT NULL AND x.name IS NOT NULL
        GROUP BY x.code
        ORDER BY name`,
      [gymId, gymId],
    );
    res.json({
      processed_by: actors.map((r) => r.name),
      payment_methods: methods.map((r) => ({ code: r.code, name: r.name })),
    });
  } catch (err) {
    next(err);
  }
});

paymentsRouter.get('/billing-events/attention', async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  try {
    res.json(await loadFailedPaymentsAttention(gymId));
  } catch (err) {
    next(err);
  }
});

// GET /payments/billing-events/:id/transactions
// Returns payment_requests rows linked to a billing_events row.
paymentsRouter.get('/billing-events/:id/transactions', async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  const billingEventId = parseInt(String(req.params.id), 10);
  if (!billingEventId) return res.status(400).json({ error: 'Invalid id' });

  try {
    const { rows: evRows } = await db.query('SELECT id FROM billing_events WHERE id = ? AND gym_id = ?', [billingEventId, gymId]);
    if (evRows.length === 0) return res.status(404).json({ error: 'Billing event not found' });

    const { rows } = await db.query<any>(
      `SELECT pr.id, pr.status, pr.amount, pr.currency, pr.provider, pr.provider_order,
              pr.provider_ref, pr.source, pr.created_at, pr.completed_at,
              pr.attempt, pr.provider_status, pr.payment_method_code, pr.payment_method_name, pr.failure_code AS response_code, pr.failure_message AS response_message, pr.notes,
              pr.transaction_type, pr.refund_of_payment_request_id, pr.provider_refund_ref, pr.method,
              pr.created_by, pr.modified_at, pr.modified_by, pr.updated_at,
              rr.id AS refund_receipt_id, rr.receipt_number AS refund_receipt_number,
              m.name AS member_name,
              ${planNameSql('mp')} AS plan_name,
              pm.card_brand, pm.card_last4
       FROM payment_requests pr
       LEFT JOIN members m ON m.id = pr.member_id
       LEFT JOIN plan_snapshots pa ON pa.gym_id = pr.gym_id AND ${assignmentOfLegacyIdSql('pr.anchor_plan_snapshot_id')}
       LEFT JOIN membership_plans mp ON mp.id = pa.membership_plan_id
       LEFT JOIN payment_methods pm ON pm.member_id = COALESCE(pr.payer_member_id, pr.member_id) AND pm.gym_id = pr.gym_id
       -- #2935: the Refund Receipt a completed refund transaction was documented by.
       LEFT JOIN refund_receipts rr ON rr.payment_request_id = pr.id
       WHERE pr.gym_id = ?
         AND (pr.billing_event_id = ?
              -- #2480: a refund reaches its event through the attempt it returns money from.
              OR pr.refund_of_payment_request_id IN (
                   SELECT o.id FROM payment_requests o WHERE o.billing_event_id = ? AND o.gym_id = ?))
       ORDER BY pr.created_at DESC, pr.id DESC`,
      [gymId, billingEventId, billingEventId, gymId],
    );
    // #4906: the billing run's own attempts, as the Attempts of the event counts them.
    const retries = runAttemptPositions(rows);
    res.json({ items: rows.map((r: any) => ({
      ...r,
      retry_number: retries.get(Number(r.id)) ?? null,
      max_retries: retries.has(Number(r.id)) ? MAX_AUTOMATIC_RETRIES : null,
      normalized_payment_status: normalizePaymentStatus(r.provider_status),
      // #4122: a provider transaction may be read back from the provider on demand.
      can_refresh_status: isRefreshableTransaction(r),
      // #3605: the staff member who recorded it, or the job for an automated one.
      ...paymentTransactionActor({ source: r.source, created_by: r.created_by }),
    })) });
  } catch (err) {
    next(err);
  }
});

// ── #640: Billing Event details + audited payment actions ────────────────────

/**
 * GET /payments/billing-events/:id — read-only Details view (§2).
 *
 * Created By / Modified By are the row's plain-text actor snapshots (#1182);
 * `System` for a run or webhook, null when nobody can be named.
 */
paymentsRouter.get('/billing-events/:id', async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  const billingEventId = parseInt(String(req.params.id), 10);
  if (!billingEventId) return res.status(400).json({ error: 'Invalid id' });

  try {
    const { rows } = await db.query<any>(
      `SELECT be.id, be.member_id, ${eventAssignmentSql()} AS user_membership_id, be.product_set_id, be.event_type, be.name, be.amount,
              be.purchase_id, be.notes, be.source, be.created_by, be.created_at,
              be.previous_status, be.new_status,
              be.receipt_number, be.receipt_issued_at,
              be.modified_at, be.modified_by,
              be.cancelled_at, be.cancelled_by, be.expired_at, be.expires_at, be.attempt_count,
              ${runAttemptCountSql('be')} AS run_attempts, be.billing_date, be.status AS persisted_status,
              COALESCE(${chosenMethodNameSql('be')}, (SELECT pr.payment_method_name FROM payment_requests pr
                WHERE pr.billing_event_id = be.id AND pr.payment_method_name IS NOT NULL
                ORDER BY pr.created_at DESC, pr.id DESC LIMIT 1)) AS payment_method_name,
              ct.code AS charge_type_code,
              m.name AS member_name,
              ${planNameSql('mp')} AS plan_name,
              pa.status AS membership_status,
              (SELECT pr.status FROM payment_requests pr
                WHERE pr.billing_event_id = be.id
                ORDER BY pr.created_at DESC, pr.id DESC LIMIT 1) AS latest_tx_status,
              (SELECT CONCAT_WS(': ', pr.failure_code, pr.failure_message) FROM payment_requests pr
                WHERE pr.billing_event_id = be.id AND pr.failure_code IS NOT NULL
                  -- #4694: a completed transaction carries the provider's code too; it is no failure.
                  AND pr.status <> 'completed'
                ORDER BY pr.created_at DESC, pr.id DESC LIMIT 1) AS transaction_failure_reason,
              (SELECT pr.provider_status FROM payment_requests pr
                WHERE pr.billing_event_id = be.id
                ORDER BY pr.created_at DESC, pr.id DESC LIMIT 1) AS latest_provider_status,
              (SELECT JSON_OBJECT('id', pr.id, 'method', pr.method, 'transaction_type', pr.transaction_type,
                                  'provider_ref', pr.provider_ref)
                 FROM payment_requests pr
                WHERE pr.billing_event_id = be.id
                ORDER BY pr.created_at DESC, pr.id DESC LIMIT 1) AS latest_tx
         FROM billing_events be
         LEFT JOIN charge_types ct ON ct.id = be.charge_type_id
         LEFT JOIN members m ON m.id = be.member_id
         -- #2125 M6b-16: the assignment's plan and status are its current plan snapshot's.
         LEFT JOIN plan_snapshots pa
           ON pa.gym_id = be.gym_id AND ${assignmentOfLegacyIdSql(eventAssignmentSql())}
         LEFT JOIN membership_plans mp ON mp.id = pa.membership_plan_id
        WHERE be.id = ? AND be.gym_id = ?`,
      [billingEventId, gymId],
    );
    if (rows.length === 0) return res.status(404).json({ error: 'Billing event not found' });
    const ev = rows[0];

    // #3816 stage 5: the actions read the persisted status, as the list's do.
    const status = persistedStatusOf(ev.persisted_status);
    const refund = (await loadRefundSummaries(gymId, [billingEventId])).get(billingEventId);
    const mayRefund = await callerMayRefund(req);
    const actions = paymentActionsFor({
      status, eventType: ev.event_type,
      scheduledAndDue: isDueScheduledObligation(ev.persisted_status, toDateOnly(ev.billing_date)),
      linked: ev.product_set_id != null, membershipStatus: ev.membership_status,
      hasMembership: ev.user_membership_id != null, amount: parseFloat(ev.amount ?? '0'),
    });

    // The nightly run records a failed charge's reason on the ledger row's
    // notes; a transaction-level reason (#640) is more specific, so it wins.
    // #1474: the event's priced components, read-only and tenant-scoped.
    const { rows: lineRows } = await db.query<any>(
      `SELECT id, kind, source, item_name, quantity, regular_unit_price, promotion_name, amount,
              covers_as, DATE_FORMAT(covers_date, '%Y-%m-%d') AS covers_date, prepaid_at, prepaid_amount, notes,
              (SELECT p.billing_event_id FROM billing_event_lines p WHERE p.id = billing_event_lines.prepaid_by_line_id) AS prepaid_by_event_id
         FROM billing_event_lines
        WHERE billing_event_id = ? AND gym_id = ?
        ORDER BY id`,
      [billingEventId, gymId],
    );
    // #3284: every treatment that explains each line, as Save & Pay persisted them.
    const reasonsByLine = new Map<number, any[]>();
    if (lineRows.length > 0) {
      const { rows: reasonRows } = await db.query<any>(
        `SELECT billing_event_line_id, reason_type, source, reason_code, action, value, gross_value, name,
                duration_count, duration_unit
           FROM billing_event_line_reasons
          WHERE gym_id = ? AND billing_event_line_id IN (${lineRows.map(() => '?').join(',')})
          ORDER BY billing_event_line_id, position`,
        [gymId, ...lineRows.map((l: any) => Number(l.id))],
      );
      for (const r of reasonRows) {
        const key = Number(r.billing_event_line_id);
        reasonsByLine.set(key, [...(reasonsByLine.get(key) ?? []), r]);
      }
    }

    const failureReason = ev.transaction_failure_reason
      ?? (status === 'failed' ? ev.notes ?? null : null);

    res.json({
      id: ev.id,
      member_id: ev.member_id,
      member_name: ev.member_name,
      user_membership_id: ev.user_membership_id,
      plan_name: ev.plan_name,
      name: ev.name ?? null,
      purchase_id: ev.purchase_id != null ? Number(ev.purchase_id) : null,
      amount: ev.amount,
      currency: 'EUR',
      // #3816 stage 3: the persisted status (`billing_events.status`), as on the list.
      status: shownBillingEventStatus(ev.persisted_status, refund?.refund_state),
      payment_status: ev.latest_provider_status ?? null,
      normalized_payment_status: normalizePaymentStatus(ev.latest_provider_status),
      payment_method_name: ev.payment_method_name ?? null,
      attempt_count: Number(ev.attempt_count ?? 0),
      ...retryProgress(ev.event_type, ev.run_attempts),
      cancelled_at: ev.cancelled_at ? new Date(ev.cancelled_at).toISOString() : null,
      expires_at: ev.expires_at ? new Date(ev.expires_at).toISOString() : null,
      cancelled_by: auditActorField(ev.cancelled_by),
      can_cancel: canCancelBillingEvent(status),
      can_change_payment_method: canChangeEventPaymentMethod(status),
      // #4122: the latest Payment Transaction, when it is a provider one, may be refreshed from the provider.
      refresh_status_transaction_id: refreshableLatestTransactionId(
        ev.latest_tx == null ? null : (typeof ev.latest_tx === 'string' ? JSON.parse(ev.latest_tx) : ev.latest_tx)),
      can_refund: mayRefund && isPaymentCollected(ev.event_type, ev.latest_tx_status) && refund != null && Number(refund.refundable_amount) > 0,
      refunded_amount: refund?.refunded_amount ?? null,
      refundable_amount: refund?.refundable_amount ?? null,
      refund_state: refund?.refund_state ?? null,
      event_type: ev.event_type,
      charge_type_code: ev.charge_type_code,
      source: ev.source,
      notes: ev.notes,
      previous_status: ev.previous_status,
      new_status: ev.new_status,
      receipt_number: ev.receipt_number,
      receipt_issued_at: ev.receipt_issued_at ? new Date(ev.receipt_issued_at).toISOString() : null,
      created_at: new Date(ev.created_at).toISOString(),
      created_by: auditActorField(ev.created_by),
      modified_at: ev.modified_at ? new Date(ev.modified_at).toISOString() : null,
      modified_by: auditActorField(ev.modified_by),
      next_payment_date: ev.membership_status === 'active' && ev.user_membership_id != null
        ? ((await loadDerivedBilling(gymId, [Number(ev.user_membership_id)])).get(Number(ev.user_membership_id))?.next_billing_date ?? null)
        : null,
      failure_reason: failureReason,
      lines: lineRows.map((l: any) => ({
        id: l.id,
        kind: l.kind,
        source: l.source ?? null,
        item_name: l.item_name,
        quantity: l.quantity,
        unit_amount: l.regular_unit_price,
        promotion_name: l.promotion_name,
        amount: l.amount,
        reasons: lineReasonsView(reasonsByLine.get(Number(l.id)) ?? []),
        // #4696: collected early by an initial payment, and (on that payment's line) the charge it settles.
        prepaid_at: l.prepaid_at ? new Date(l.prepaid_at).toISOString() : null,
        prepaid_amount: l.prepaid_amount ?? null,
        prepaid_by_event_id: l.prepaid_by_event_id != null ? Number(l.prepaid_by_event_id) : null,
        covers_as: l.covers_as ?? null,
        covers_date: l.covers_date ?? null,
        // #4853: the notes that explain the line, as the Initial Payment Summary words them.
        notes: storedLineNotes(l.notes),
      })),
      can_retry: actions.retry,
      can_record_manual_payment: actions.payCash,
      // #1459
      can_pay_cash: actions.payCash,
      can_pay_card: actions.payCard,
      can_waive: actions.waive,
      first_payment: actions.firstPayment,
      // #787: an event that represents money received is eligible for a
      // receipt, not only a cash `payment_recorded`. Since #3548 the Admin never
      // issues one: the number is the system's (#3511), so the flag only tells
      // an issued receipt (View) from one still owed (a pending note).
      can_issue_receipt:
        isReceiptableEvent(ev.event_type, ev.latest_tx_status) && parseFloat(ev.amount ?? '0') > 0,
    });
  } catch (err) {
    next(err);
  }
});

/**
 * POST /payments/billing-events/:id/retry — Retry Payment (§3).
 * Never appends a Billing Event: the retry is a new Payment Transaction
 * against this one. Two rejections in a row pause the assigned plan.
 */
paymentsRouter.post('/billing-events/:id/retry', requireModuleWrite('PAYMENTS'), async (req, res, next) => {
  const { gymId, userId, role } = getTenantContext(req);
  const billingEventId = parseInt(String(req.params.id), 10);
  if (!billingEventId) return res.status(400).json({ error: 'Invalid id' });

  try {
    const outcome = await retryBillingEventPayment(gymId, billingEventId, userId, sourceForRole(role), resolveRequestActor(getTenantContext(req)));
    if ('failure' in outcome) {
      return res.status(outcome.failure.status).json({ error: outcome.failure.error });
    }
    const { result } = outcome;
    // §5: the manual intervention is what the audit trail records — action,
    // event, actor, timestamp, previous/new status, and the attempt results.
    recordAudit(req, {
      action: 'retry_payment',
      entityType: 'billing_event',
      entityId: result.billing_event_id,
      previous: { status: result.previous_status },
      next: {
        status: result.new_status,
        attempts: result.attempts,
        membership_paused: result.membership_paused,
      },
    });
    res.json(result);
  } catch (err) {
    next(err);
  }
});

/**
 * POST /payments/billing-events/:id/manual-payment — Manual payment (§4,
 * the action the ticket first called "Flag as Paid"). Records a front-desk
 * settlement as a completed Payment Transaction; no provider call.
 */
paymentsRouter.post('/billing-events/:id/manual-payment', requireModuleWrite('PAYMENTS'), async (req, res, next) => {
  const { gymId, userId } = getTenantContext(req);
  const billingEventId = parseInt(String(req.params.id), 10);
  if (!billingEventId) return res.status(400).json({ error: 'Invalid id' });

  try {
    const method = parseManualPaymentMethod(req.body?.method);
    if (!method) return res.status(400).json({ error: "method must be 'cash' or 'card_terminal'" });
    const outcome = await recordManualPayment(gymId, billingEventId, userId, req.body ?? {}, resolveRequestActor(getTenantContext(req)), method);
    if ('failure' in outcome) {
      return res.status(outcome.failure.status).json({ error: outcome.failure.error });
    }
    const { result } = outcome;
    ensurePaidEventDocumentsLater(gymId, result.billing_event_id, req.log);
    recordAudit(req, {
      action: 'manual_payment',
      entityType: 'billing_event',
      entityId: result.billing_event_id,
      previous: { status: result.previous_status },
      next: {
        status: result.new_status,
        payment_request_id: result.payment_request_id,
        amount: result.amount,
        method: result.method,
        notes: result.notes,
      },
    });
    res.status(201).json(result);
  } catch (err) {
    next(err);
  }
});

/**
 * GET /payments/billing-events/:id/pay-now — #3442. What the Pay now modal
 * needs before a method is chosen: whether the event may be paid (a cancelled
 * or expired cart answers 409 with its reason), the active catalogue methods
 * with whether Pay now can run each, and (#3498) the event's persisted lines,
 * which the shared payment modal lists, and (#4167) the payer's effective
 * Default Payment Method as `default_method`, with Automated (`monei`) available
 * only when the payer holds a MONEI token and a sequence id. Reads only.
 */
paymentsRouter.get('/billing-events/:id/pay-now', async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  const billingEventId = parseInt(String(req.params.id), 10);
  if (!billingEventId) return res.status(400).json({ error: 'Invalid id' });
  try {
    const state = await payNowState(gymId, billingEventId);
    if (!('ok' in state)) return res.status(state.status).json({ error: state.error, message: state.message });
    const { rows: methods } = await db.query<any>(
      `SELECT m.code,
              COALESCE((SELECT t.name FROM base_payment_method_translations t WHERE t.base_payment_method_id = m.id AND t.locale = ?),
                       (SELECT t.name FROM base_payment_method_translations t WHERE t.base_payment_method_id = m.id AND t.locale = 'en'),
                       m.code) AS name
         FROM base_payment_methods m
        WHERE m.status = 'active' AND m.deleted_at IS NULL ORDER BY m.id`, [getRequestLocale(req)]);
    // #3498: the lines being collected, as persisted with the event (never re-priced).
    const { rows: lines } = await db.query<any>(
      `SELECT id, item_name, quantity, amount FROM billing_event_lines
        WHERE billing_event_id = ? AND gym_id = ? ORDER BY id`, [billingEventId, gymId]);
    res.json({
      billing_event_id: billingEventId,
      amount: state.amount,
      status: state.status,
      // #4167: the payer's effective Default Payment Method, preselected by the modal
      // when available. The token and sequence id themselves are never returned.
      default_method: state.default_method,
      lines: lines.map((l: any) => ({
        id: Number(l.id), item_name: l.item_name ?? null, quantity: Number(l.quantity ?? 1), amount: l.amount,
      })),
      payment_methods: methods.map((m: any) => ({
        code: String(m.code), name: String(m.name), ...payNowMethodAvailability(String(m.code), { hasMoneiToken: state.has_monei_token }),
      })),
    });
  } catch (err) {
    next(err);
  }
});

/**
 * POST /payments/billing-events/:id/pay-now — #3442. Collects the event now
 * with the method chosen in the modal (`{ method }`, a catalogue code):
 * `members_app` (#4168) hands the event to the member's Members App — one
 * pending attempt on it, no provider call and no link shown to staff —
 * `monei` (#4167, Automated) charges the payer's stored MONEI token now,
 * `cash` / `card` record a staff-confirmed settlement on it. Never a new
 * Billing Event; refused for a paid, cancelled or cart-blocked event.
 */
paymentsRouter.post('/billing-events/:id/pay-now', requireModuleWrite('PAYMENTS'), async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  const billingEventId = parseInt(String(req.params.id), 10);
  if (!billingEventId) return res.status(400).json({ error: 'Invalid id' });
  try {
    const code = String(req.body?.method ?? '');
    const flow = payNowFlowFor(code);
    if (!flow) return res.status(400).json({ error: 'unsupported_payment_method' });
    const { rows: cat } = await db.query<{ id: number }>(
      "SELECT id FROM base_payment_methods WHERE code = ? AND status = 'active' AND deleted_at IS NULL", [code]);
    if (!cat[0]) return res.status(409).json({ error: 'payment_method_inactive' });
    const actor = resolveRequestActor(getTenantContext(req));

    if (flow.flow === 'members_app') {
      const out = await payNowHandOff(gymId, billingEventId, actor);
      if ('failure' in out) return res.status(out.failure.status).json({ error: out.failure.error, message: out.failure.message });
      recordAudit(req, {
        action: 'pay_now', entityType: 'billing_event', entityId: billingEventId,
        next: { method: code, payment_request_id: out.result.payment_request_id, reused: out.result.reused },
      });
      return res.status(out.result.reused ? 200 : 201).json({ outcome: 'handed_off', ...out.result });
    }

    if (flow.flow === 'monei') {
      const out = await payNowAutomated(gymId, billingEventId, actor, req.log);
      if ('failure' in out) return res.status(out.failure.status).json({ error: out.failure.error, message: out.failure.message });
      if (out.result.outcome === 'paid') ensurePaidEventDocumentsLater(gymId, billingEventId, req.log);
      recordAudit(req, {
        action: 'pay_now', entityType: 'billing_event', entityId: billingEventId,
        previous: { status: out.result.previous_status },
        next: { method: code, outcome: out.result.outcome, payment_request_id: out.result.payment_request_id, amount: out.result.amount },
      });
      // A decline is a business outcome, not an error: `failed` and `pending` answer 200.
      return res.status(out.result.outcome === 'paid' ? 201 : 200).json(out.result);
    }

    const out = await payNowManual(gymId, billingEventId, flow.attemptMethod, actor);
    if ('failure' in out) return res.status(out.failure.status).json({ error: out.failure.error, message: out.failure.message });
    ensurePaidEventDocumentsLater(gymId, billingEventId, req.log);
    recordAudit(req, {
      action: 'pay_now', entityType: 'billing_event', entityId: billingEventId,
      previous: { status: out.result.previous_status },
      next: { status: 'paid', method: out.result.method, payment_request_id: out.result.payment_request_id, amount: out.result.amount },
    });
    res.status(201).json({ outcome: 'paid', ...out.result });
  } catch (err) {
    next(err);
  }
});

/**
 * GET /payments/billing-events/:id/payment-method — #4896. What the Change payment method modal
 * shows: the event, the method it would be collected with now (the one chosen for it, else its
 * payer's default) and the methods it may be moved to. A scheduled event only (409 otherwise).
 */
paymentsRouter.get('/billing-events/:id/payment-method', requireModuleWrite('PAYMENTS'), async (req, res, next) => {
  const billingEventId = parseInt(String(req.params.id), 10);
  if (!billingEventId) return res.status(400).json({ error: 'Invalid id' });
  try {
    const out = await readEventPaymentMethod(req, billingEventId);
    if (out.failure) return res.status(out.failure.status).json({ error: out.failure.error });
    res.json(out.view);
  } catch (err) {
    next(err);
  }
});

/**
 * PUT /payments/billing-events/:id/payment-method — #4896. `{ payment_method }` changes how a
 * scheduled event will be collected, and nothing else: no charge, no payment request, no other
 * field. Status and availability are checked again under the event's row lock.
 */
paymentsRouter.put('/billing-events/:id/payment-method', requireModuleWrite('PAYMENTS'), async (req, res, next) => {
  const billingEventId = parseInt(String(req.params.id), 10);
  if (!billingEventId) return res.status(400).json({ error: 'Invalid id' });
  try {
    const out = await changeEventPaymentMethod(req, billingEventId, req.body?.payment_method);
    if ('failure' in out) return res.status(out.failure.status).json({ error: out.failure.error, reason: out.failure.reason ?? null });
    res.json(out.result);
  } catch (err) {
    next(err);
  }
});

/**
 * POST /payments/billing-events/:id/waive — #1459. Staff give up an
 * outstanding amount (reason required). Not a received payment: no provider
 * call, no receipt, no new Billing Event.
 */
paymentsRouter.post('/billing-events/:id/waive', requireModuleWrite('PAYMENTS'), async (req, res, next) => {
  const { gymId, userId } = getTenantContext(req);
  const billingEventId = parseInt(String(req.params.id), 10);
  if (!billingEventId) return res.status(400).json({ error: 'Invalid id' });

  try {
    const outcome = await waiveBillingEvent(gymId, billingEventId, userId, req.body ?? {}, resolveRequestActor(getTenantContext(req)));
    if ('failure' in outcome) {
      return res.status(outcome.failure.status).json({ error: outcome.failure.error });
    }
    const { result } = outcome;
    recordAudit(req, {
      action: 'waive_payment',
      entityType: 'billing_event',
      entityId: result.billing_event_id,
      previous: { status: result.previous_status },
      next: {
        event_type: 'waived_billing',
        waived_amount: result.waived_amount,
        reason: result.reason,
        payment_request_id: result.payment_request_id,
      },
    });
    res.status(201).json(result);
  } catch (err) {
    next(err);
  }
});

/**
 * POST /payments/billing-events/:id/cancel — #2480. Cancels a Billing Event
 * administratively (#4188: every status not already closed, paid and waived
 * included, `canCancelBillingEvent()`; stamps `cancelled_at`, expires the open
 * attempts nothing was submitted for and leaves an in-flight one to its provider;
 * nothing is deleted, refunded or sent to the provider). Already cancelled is a 409.
 *
 * #3612: an event that belongs to a cart awaiting payment (`linkedPendingCartOf()`) is cancelled
 * together with that cart, and only on confirmation: without `cancel_cart: true` the route answers
 * `409 cart_cancellation_confirmation_required` carrying the cart's name and date and changes
 * nothing; with it the provider is asked first (`reconcilePurchasePayments()`) and the cart is
 * cancelled by `cancelPendingPurchase()` (#3355 stage 3) in one transaction, which is rolled back
 * unless this event ends up cancelled with it. An event with no such cart keeps #2480's cancel.
 */
/**
 * POST /payments/transactions/:id/refresh-status — #4122. Asks the payment
 * provider for the current status of one provider Payment Transaction and
 * stores what it answers (`refreshPaymentStatus()`); never charges and never
 * creates a transaction. 409 for a non-provider transaction, 502 (nothing
 * written) when the provider cannot be reached.
 */
paymentsRouter.post('/transactions/:id/refresh-status', requireModuleWrite('PAYMENTS'), async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  const id = parseInt(String(req.params.id), 10);
  if (!id) return res.status(400).json({ error: 'Invalid id' });
  try {
    const out = await refreshPaymentStatus(gymId, id, resolveRequestActor(getTenantContext(req)), req.log);
    if (!out.ok) return res.status(out.status).json({ error: out.error, message: out.message });
    res.json(out.transaction);
  } catch (err) {
    next(err);
  }
});

/**
 * POST /payments/billing-events/:id/refresh-status — #4122. The same refresh
 * for the event's latest Payment Transaction, offered only when that one is a
 * provider transaction (409 `not_refreshable` otherwise, or with none). The
 * event's own lifecycle moves only as the settle path moves it.
 */
paymentsRouter.post('/billing-events/:id/refresh-status', requireModuleWrite('PAYMENTS'), async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  const billingEventId = parseInt(String(req.params.id), 10);
  if (!billingEventId) return res.status(400).json({ error: 'Invalid id' });
  try {
    const { rows } = await db.query('SELECT id FROM billing_events WHERE id = ? AND gym_id = ?', [billingEventId, gymId]);
    if (rows.length === 0) return res.status(404).json({ error: 'Billing event not found' });
    const txId = await refreshableTransactionOfEvent(gymId, billingEventId);
    if (txId == null) {
      return res.status(409).json({ error: 'not_refreshable', message: 'The latest payment transaction is not a payment provider transaction' });
    }
    const out = await refreshPaymentStatus(gymId, txId, resolveRequestActor(getTenantContext(req)), req.log);
    if (!out.ok) return res.status(out.status).json({ error: out.error, message: out.message });
    res.json(out.transaction);
  } catch (err) {
    next(err);
  }
});

class EventNotCancelledWithCart extends Error {}

paymentsRouter.post('/billing-events/:id/cancel', requireModuleWrite('PAYMENTS'), async (req, res, next) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  const billingEventId = parseInt(String(req.params.id), 10);
  if (!billingEventId) return res.status(400).json({ error: 'Invalid id' });
  const body = (req.body ?? {}) as Record<string, unknown>;
  if (body.cancel_cart !== undefined && typeof body.cancel_cart !== 'boolean') {
    return res.status(400).json({ error: 'cancel_cart must be a boolean' });
  }
  try {
    const cart = await linkedPendingCartOf(db, gymId, billingEventId);
    if (cart) {
      const { rows } = await db.query<{ cancelled_at: string | null }>(
        'SELECT cancelled_at FROM billing_events WHERE id = ? AND gym_id = ?', [billingEventId, gymId]);
      if (!rows[0]) return res.status(404).json({ error: 'Billing event not found' });
      if (rows[0].cancelled_at != null) return res.status(409).json({ error: 'This billing event is already cancelled.' });
      if (body.cancel_cart !== true) {
        return res.status(409).json({
          error: 'cart_cancellation_confirmation_required',
          message: 'This billing event belongs to a cart awaiting payment; cancelling it also cancels the cart.',
          cart,
        });
      }
      const { logger } = await import('../lib/logger');
      await reconcilePurchasePayments(gymId, cart.id, logger);
      let out;
      try {
        out = await db.transaction(async (tx) => {
          const result = await cancelPendingPurchase(tx, gymId, cart.id, {
            actor: resolveRequestActor(ctx), actorUserId: ctx.userId ?? null, source: sourceForRole(ctx.role),
          });
          if (result.kind !== 'cancelled') return result;
          const { rows: after } = await tx.query<{ cancelled_at: string | null }>(
            'SELECT cancelled_at FROM billing_events WHERE id = ? AND gym_id = ?', [billingEventId, gymId]);
          // Both or neither: a cart cancel that left this event open is undone.
          if (after[0]?.cancelled_at == null) throw new EventNotCancelledWithCart();
          return result;
        });
      } catch (err) {
        if (err instanceof EventNotCancelledWithCart) {
          return res.status(409).json({ error: 'cart_cancellation_failed', message: 'The billing event could not be cancelled with its cart; nothing was changed.' });
        }
        throw err;
      }
      const failure = cancelPurchaseResponse(out);
      if (failure) return res.status(failure.status).json(failure.body);
      if (out.kind === 'already_cancelled') {
        return res.status(409).json({ error: 'This billing event is already cancelled.' });
      }
      recordAudit(req, {
        action: 'cancel_billing_event',
        entityType: 'billing_event',
        entityId: billingEventId,
        previous: { status: 'pending' },
        next: { status: 'cancelled', cancelled_cart_id: cart.id, cancelled_cart_name: cart.name },
      });
      return res.json({
        billing_event_id: billingEventId, previous_status: 'pending', new_status: 'cancelled',
        cart: { ...cart, mode: out.kind === 'cancelled' ? out.mode : null },
      });
    }

    const outcome = await cancelBillingEvent(gymId, billingEventId, resolveRequestActor(ctx));
    if ('failure' in outcome) return res.status(outcome.failure.status).json({ error: outcome.failure.error });
    const { result } = outcome;
    recordAudit(req, {
      action: 'cancel_billing_event',
      entityType: 'billing_event',
      entityId: result.billing_event_id,
      previous: { status: result.previous_status },
      next: { status: result.new_status, expired_attempts: result.expired_attempts },
    });
    res.json(result);
  } catch (err) {
    next(err);
  }
});

/**
 * GET /payments/billing-events/:id/refund-options — #2480. What the Refund
 * modal offers: the collected, refunded and refundable amounts, the event's
 * lines with what each may still return, and the original payment's method the
 * refund goes back through (`method`, read-only, #2797). Admin only,
 * behind the Refund feature flag.
 */
paymentsRouter.get('/billing-events/:id/refund-options', requireRole('admin'), requireFeatureEnabled(REFUND_FEATURE_KEY), async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  const billingEventId = parseInt(String(req.params.id), 10);
  if (!billingEventId) return res.status(400).json({ error: 'Invalid id' });
  try {
    const outcome = await loadRefundOptions(gymId, billingEventId);
    if ('failure' in outcome) return res.status(outcome.failure.status).json({ error: outcome.failure.error });
    res.json(outcome.result);
  } catch (err) {
    next(err);
  }
});

/**
 * POST /payments/billing-events/:id/refund — #2480. Body:
 * `{ kind: 'full' | 'lines' | 'adhoc', amount?, line_ids? }`. The refund goes back
 * through the original payment's method (#2797); a `method` that names another is a 400.
 * Writes a new refund Payment Transaction; never edits the original payment,
 * the ledger row, a receipt or invoice, or any contracted item. Admin only,
 * behind the Refund feature flag.
 */
paymentsRouter.post('/billing-events/:id/refund', requireRole('admin'), requireFeatureEnabled(REFUND_FEATURE_KEY), requireModuleWrite('PAYMENTS'), async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  const billingEventId = parseInt(String(req.params.id), 10);
  if (!billingEventId) return res.status(400).json({ error: 'Invalid id' });
  try {
    const outcome = await refundBillingEvent(gymId, billingEventId, req.body ?? {}, resolveRequestActor(getTenantContext(req)));
    if ('failure' in outcome) return res.status(outcome.failure.status).json({ error: outcome.failure.error });
    const { result } = outcome;
    recordAudit(req, {
      action: 'refund_payment',
      entityType: 'billing_event',
      entityId: result.billing_event_id,
      previous: null,
      next: {
        refund_payment_request_id: result.refund_payment_request_id,
        kind: result.kind, method: result.method, amount: result.amount, status: result.status,
        provider_status: result.provider_status, refund_state: result.balance.refund_state,
      },
    });
    res.status(201).json(result);
  } catch (err) {
    next(err);
  }
});

paymentsRouter.post('/apply-promotion', requireModuleWrite('PAYMENTS'), async (req, res, next) => {
  const { gymId, userId, role } = getTenantContext(req);
  const { user_membership_id, promotion_id } = req.body;
  if (!user_membership_id) return res.status(400).json({ error: 'user_membership_id is required' });
  if (!promotion_id) return res.status(400).json({ error: 'promotion_id is required' });
  try {
    const result = await applyPromotionToMembership(
      gymId, userId, sourceForRole(role), Number(user_membership_id), Number(promotion_id),
      resolveRequestActor(getTenantContext(req)),
    );
    recordAudit(req, { action: 'apply_promotion', entityType: 'user_membership', entityId: result.user_membership_id, next: result });
    res.status(201).json(result);
  } catch (err: any) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    next(err);
  }
});

// POST /payments/:id/receipt — generate (idempotent) and return a factura simplificada PDF.
// #787: issued for any event that represents money actually received — a cash
// `payment_recorded`, the nightly run's `recurring_payment`, or a `failed_billing`
// settled afterwards by Retry or Manual payment. `isReceiptableEvent` is the only
// place that rule lives. Allocates a gapless receipt number on first call.
paymentsRouter.post('/:id/receipt', requireModuleWrite('PAYMENTS'), async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  const eventId = parseInt(String(req.params.id), 10);
  if (!eventId) return res.status(400).json({ error: 'Invalid id' });

  try {
    const { rows: evRows } = await db.query<any>(
      `SELECT be.id, be.event_type, be.amount, be.receipt_number, be.receipt_issued_at,
              be.gym_id, be.charge_type_id, ct.code AS charge_type_code,
              m.name AS member_name,
              (SELECT pr.status FROM payment_requests pr
                WHERE pr.billing_event_id = be.id
                ORDER BY pr.created_at DESC, pr.id DESC LIMIT 1) AS latest_tx_status
       FROM billing_events be
       LEFT JOIN charge_types ct ON ct.id = be.charge_type_id
       LEFT JOIN members m ON m.id = be.member_id
       WHERE be.id = ? AND be.gym_id = ?`,
      [eventId, gymId],
    );
    if (evRows.length === 0) return res.status(404).json({ error: 'Billing event not found' });
    const ev = evRows[0];
    const refusal = receiptRefusalReason(ev.event_type, ev.latest_tx_status);
    if (refusal) return res.status(400).json({ error: refusal });
    if (!ev.amount || parseFloat(ev.amount) <= 0) {
      return res.status(400).json({ error: 'Billing event has no valid amount' });
    }

    // Allocate receipt number if not yet issued
    let receiptNumber = ev.receipt_number as string | null;
    let issuedAt = ev.receipt_issued_at ? new Date(ev.receipt_issued_at) : null;

    if (!receiptNumber) {
      const issued = await db.transaction((tx) => issueReceiptNumber(tx, gymId, eventId, resolveRequestActor(getTenantContext(req))));
      receiptNumber = issued.receiptNumber;
      issuedAt = issued.issuedAt;
      // Only an allocation is an audited act. A concurrent caller that found
      // the number already there changed nothing and must not log as if it had.
      if (issued.allocated) {
        recordAudit(req, { action: 'issue_receipt', entityType: 'billing_event', entityId: eventId, next: { receipt_number: receiptNumber } });
      }
    }

    const pdfBuffer = await receiptPdf({
      gymId, eventId, receiptNumber, issuedAt: issuedAt!,
      memberName: ev.member_name, chargeTypeCode: ev.charge_type_code,
      amount: parseFloat(ev.amount),
    });

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="recibo-${receiptNumber}.pdf"`);
    res.send(pdfBuffer);
  } catch (err) {
    next(err);
  }
});

// GET /payments/refund-receipts/:id — #2935: a Refund Receipt's PDF. It is
// issued by the refund writer when the refund completes; this route only reads
// (and, the first time, renders and stores) it — it never issues one.
paymentsRouter.get('/refund-receipts/:id', async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  const id = parseInt(String(req.params.id), 10);
  if (!id) return res.status(400).json({ error: 'Invalid id' });
  try {
    const doc = await refundReceiptPdf(gymId, id);
    if (!doc) return res.status(404).json({ error: 'Refund receipt not found' });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="devolucion-${doc.receiptNumber}.pdf"`);
    res.send(doc.pdf);
  } catch (err) {
    next(err);
  }
});

// GET /payments/:id/receipt — download existing PDF (404 if not yet generated)
paymentsRouter.get('/:id/receipt', async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  const eventId = parseInt(String(req.params.id), 10);
  if (!eventId) return res.status(400).json({ error: 'Invalid id' });

  try {
    const { rows: evRows } = await db.query<any>(
      `SELECT be.id, be.event_type, be.amount, be.receipt_number, be.receipt_issued_at,
              ct.code AS charge_type_code, m.name AS member_name
       FROM billing_events be
       LEFT JOIN charge_types ct ON ct.id = be.charge_type_id
       LEFT JOIN members m ON m.id = be.member_id
       WHERE be.id = ? AND be.gym_id = ?`,
      [eventId, gymId],
    );
    if (evRows.length === 0) return res.status(404).json({ error: 'Billing event not found' });
    const ev = evRows[0];
    if (!ev.receipt_number) return res.status(404).json({ error: 'Receipt not yet generated' });

    const pdfBuffer = await receiptPdf({
      gymId, eventId, receiptNumber: ev.receipt_number, issuedAt: new Date(ev.receipt_issued_at),
      memberName: ev.member_name, chargeTypeCode: ev.charge_type_code,
      amount: parseFloat(ev.amount),
    });

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="recibo-${ev.receipt_number}.pdf"`);
    res.send(pdfBuffer);
  } catch (err) {
    next(err);
  }
});

// #2567 stage 3: fiscal invoices of a Billing Event.
paymentsRouter.use('/', billingInvoicesRouter);
