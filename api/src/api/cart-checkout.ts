/**
 * #2949 stage 4 — a one-time Product in the member's cart no longer needs a Product Set.
 *
 * A standalone cart purchase is an `in_cart` purchase snapshot no Product Set carries (#1657 for staff,
 * and since this stage the Members App's `POST /me/cart/purchases` too). This module is the one place
 * several of them are paid **together**: `startCartCheckout()` takes every standalone `in_cart`
 * purchase of one member (or the ones named) and writes, in one transaction,
 *
 *   - one `product_purchase` Billing Event for their total, with one line per purchase restated from
 *     its frozen figures (`purchaseLine()`; nothing here prices anything),
 *   - one `payment_requests` row on that event (the hosted page's token, the provider order), and
 *   - each purchase moved `in_cart` → `pending_payment` and linked to the event through its
 *     `billing_event_{oneoff,session}_snapshots` junction, so it reaches its payment as any
 *     purchase does (`purchase-snapshots.ts`).
 *
 * The provider's confirmation completes every purchase of the request (`completeProductPurchase()`),
 * a failure or expiry cancels every one (`cancelProductPurchase()`, `cancelAbandonedPurchases()`), and
 * none of it touches a Product Set: a purchase a cart Product Set carries is paid by that set's Save &
 * Pay (#2746) and is never selected here.
 *
 * #2949 stage 5 — the member's Product Set checkout pays them too. A set's Save & Pay (staff or
 * member, every method) charges, beside the set's own lines, every standalone `in_cart` purchase of
 * its owner (`cartPurchasesForCharge()` → `InitialCharge.cartPurchaseIds`), and its initial Billing
 * Event **joins** exactly those (`joinCartPurchasesToEvent()`): each one moves `in_cart` →
 * `pending_payment` and is linked to the event through its `billing_event_{oneoff,session}_snapshots`
 * junction, never to the Product Set. From then on it follows the set's checkout
 * (`loadJoinedCartPurchases()` finds it through the set's events): activated with the set
 * (`activateSetPurchases()`), back in the cart when the checkout returns to Draft or is deleted
 * (`releaseJoinedCartPurchases(…, 'in_cart')`, its event link removed), cancelled with a cancelled
 * checkout. A purchase added to the cart after Save & Pay is not part of that checkout and stays in the
 * cart.
 *
 * The amounts are the purchases' frozen ones (`resolvePurchase()` priced each when it entered the
 * cart): a cart is paid at the price it shows, exactly as a cart Product Set's linked purchases are.
 */
import { providerResponseOf } from '../domain/providerResponse';
import { confirmationStage, failureFields, logConvertedError, noteConfirmation } from '../infra/cartConfirmation';
import { adjustmentBenefits, toDirectAdjustment, type DirectAdjustment } from '../domain/lineDirectAdjustment';
import { startCheckoutDeadline } from './checkout-deadline';
import { amountChangedBody, isStaleAmount } from '../domain/expectedCheckoutAmount';
import { checkoutNameStillHolds, nameCheckoutFromContents, paymentDescriptionForEvent, planCheckoutPurchase, splitOffCheckout, stampEventPurchase } from './purchases';
import crypto from 'crypto';
import { db, type Tx } from '../infra/db';
import { getPaymentProvider } from '../payments';
import { logger } from '../lib/logger';
import type { ExecuteRecurringResult } from '../payments/types';
import { recordProviderCallError } from './provider-call-error';
import { PaymentTokenUnreadable, readPaymentToken } from './payment-token';
import { toMinorUnits } from '../payments/money';
import { withPurposeParam } from '../domain/storedCards';
import {
  IN_CART_PURCHASE_STATUS, PENDING_PURCHASE_STATUS, PRODUCT_PURCHASE_SOURCE,
} from '../domain/memberProductPurchase';
import { SYSTEM_ACTOR } from '../domain/auditActor';
import { cartExpiresAtIso, lineCartLiveSql } from '../domain/cartExpiry';
import { lineFromSimulation, type BillingEventLineRow } from '../domain/billingEventLines';
import type { SimulationLine } from '../domain/billingSimulation';
import { resolvePayerFor } from './payer-resolution';
import { recordPaymentAttempt } from './payment-attempt';
import { chargeGuard } from '../domain/chargeGuard';
import type { AttemptMethod } from '../domain/paymentAttemptMethod';
import { payerCheckoutUrl } from './checkout-url';
import { deletePurchase, lockPurchase, purchaseSnapshotTable, updatePurchase } from './purchase-writer';
import { PURCHASE_EVENT_JUNCTIONS } from './snapshot-junction-sync';
import { purchaseSnapshotParams, purchaseSnapshotsSql } from './purchase-snapshots';
import { cartPurchaseEventNameFor } from './billing-event-name';
import { writeLines } from './product-set-checkout';
import { recordBillingEventCreatedAudit } from './billing-event-audit';
import { payFlowFor, type PayFlow } from '../domain/productSetPayment';
import type { ManualPaymentMethod } from '../domain/paymentAttemptMethod';
import { classifyProviderStatus, normaliseProviderStatus } from '../domain/providerPaymentStatus';
import { completeProductPurchase, completeUnpaidPurchases, cancelProductPurchase } from './me-products';
import { ensurePaidEventDocumentsLater } from './paid-event-documents';
import { syncBillingEventStatusesForRequests } from './billing-event-persisted-status';
import { checkoutStartsRecurringSequence } from './checkout-tokenisation';

type Conn = Pick<Tx, 'query'>;

const ER_DUP_ENTRY = 1062;

/** One standalone purchase in the member's cart, as the checkout needs it. */
export interface CartPurchase {
  id: number;
  product_id: number | null;
  product_name: string;
  product_type: string | null;
  /** The total (unit price x quantity); `unit_amount` is one unit's (#3020 stage 5). */
  amount: number;
  unit_amount: number;
  quantity: number;
  list_price: number | null;
  /** #4339 — the Direct Adjustment frozen on the purchase, and what it took off. */
  direct_adjustment?: DirectAdjustment | null;
  direct_discount_amount?: number | null;
  currency: string;
  tax_rate_percent: number | null;
  assigned_member_id: number | null;
  created_at: string | null;
  /** #3251 stage 3: the cart (`purchases`) the line is in, when the read selected it. */
  purchase_id?: number | null;
  /** #3274: the cart's one expiry (its purchase's `expires_at`), when the read selected it. */
  cart_expires_at?: string | null;
}

/** A refusal the routes answer as `{ status, error }`. */
export class CartCheckoutRefused extends Error {
  constructor(public readonly status: number, public readonly code: string, message: string, public readonly amount?: number, options?: ErrorOptions) {
    super(message, options);
  }
}

/**
 * The member's standalone `in_cart` purchases (none a Product Set carries), oldest first. The
 * caller runs `expireCarts()` for the member first, so an expired cart is never listed or paid.
 */
export async function loadCartPurchases(exec: Conn, gymId: string, memberId: number): Promise<CartPurchase[]> {
  // #3274: one in a cart past its expiry (its purchase's `expires_at`) is never listed or paid, even
  // before the sweep deleted it.
  const { rows } = await exec.query<any>(
    `SELECT mp.id, mp.product_id, mp.product_name, mp.product_type, mp.amount, mp.unit_amount, mp.quantity, mp.list_price, mp.currency,
            mp.direct_adjustment_action, mp.direct_adjustment_value, mp.direct_discount_amount,
            mp.tax_rate_percent, mp.assigned_member_id, mp.created_at, mp.purchase_id, mp.cart_expires_at
       FROM ${purchaseSnapshotsSql(
         `gym_id = ? AND member_id = ? AND status = ? AND ${lineCartLiveSql('purchase_id')}`,
         { notInProductSet: true })} mp
      ORDER BY mp.created_at, mp.id`,
    purchaseSnapshotParams([gymId, memberId, IN_CART_PURCHASE_STATUS]),
  );
  return rows.map(toCartPurchase);
}

/**
 * #2967 — cancelling the cart removes its standalone In Cart one-time purchases too (they have
 * charged nothing, so a hard delete, as the member's own removal does). Only this member's
 * standalone ones: purchases of a cart Product Set go with that set, and active ones are untouched.
 */
export async function deleteStandaloneCartPurchases(tx: Tx, gymId: string, memberId: number): Promise<number> {
  let n = 0;
  for (const p of await loadCartPurchases(tx, gymId, memberId)) {
    if (await lockPurchase(tx, gymId, memberId, p.id)
      && await deletePurchase(tx, gymId, p.id, { memberId, status: IN_CART_PURCHASE_STATUS })) n++;
  }
  return n;
}

function toCartPurchase(r: any): CartPurchase {
  return {
    id: Number(r.id),
    product_id: r.product_id == null ? null : Number(r.product_id),
    product_name: String(r.product_name),
    product_type: r.product_type ?? null,
    amount: Number(r.amount ?? 0),
    unit_amount: Number(r.unit_amount ?? r.amount ?? 0),
    quantity: Number(r.quantity ?? 1),
    list_price: r.list_price == null ? null : Number(r.list_price),
    ...(r.direct_adjustment_action !== undefined ? {
      direct_adjustment: toDirectAdjustment(r.direct_adjustment_action, r.direct_adjustment_value),
      direct_discount_amount: r.direct_discount_amount == null ? null : Number(r.direct_discount_amount),
    } : {}),
    currency: String(r.currency ?? 'EUR'),
    tax_rate_percent: r.tax_rate_percent == null ? null : Number(r.tax_rate_percent),
    assigned_member_id: r.assigned_member_id == null ? null : Number(r.assigned_member_id),
    created_at: r.created_at == null ? null : new Date(r.created_at).toISOString(),
    ...(r.purchase_id !== undefined ? { purchase_id: r.purchase_id == null ? null : Number(r.purchase_id) } : {}),
    ...(r.cart_expires_at !== undefined ? { cart_expires_at: cartExpiresAtIso(r.cart_expires_at) } : {}),
  };
}

/** A purchase's line on the checkout's Billing Event: its frozen amount, restated. */
export function purchaseLine(p: CartPurchase): BillingEventLineRow {
  return cartChargeLine(p).line;
}

/** The same line in the simulation's own shape too, for a Product Set's initial charge (stage 5). */
export function cartChargeLine(p: CartPurchase): { simulation: SimulationLine; line: BillingEventLineRow } {
  const simulation: SimulationLine = {
    kind: 'product', source: 'product', label: p.product_name, user_membership_id: 0, plan_name: null,
    product_id: p.product_id, quantity: p.quantity, unit_price: p.unit_amount, regular_price: p.list_price ?? p.unit_amount,
    benefits: adjustmentBenefits(p), actual_charge: p.amount, price_may_change: false, prepaid_periods: null,
  };
  const line = {
    ...lineFromSimulation(simulation, { taxRatePercent: p.tax_rate_percent, taxBehavior: 'inclusive' }),
    item_type: p.product_type,
  };
  return { simulation, line };
}

/** Cents-exact total of the purchases (each amount is a two-decimal euro figure). */
export function cartTotal(purchases: Pick<CartPurchase, 'amount'>[]): number {
  return purchases.reduce((cents, p) => cents + Math.round(p.amount * 100), 0) / 100;
}

/**
 * Which purchases a checkout pays: every one in the cart, or exactly the ones named (all of which
 * must be in it). Pure, so the refusals are decided in one place.
 */
export function selectCartPurchases(
  cart: CartPurchase[], requested: number[] | null,
  /** #3845: a total of zero is a valid cart that owes nothing (staff checkout), not a refusal. */
  opts: { allowFree?: boolean } = {},
): { ok: true; purchases: CartPurchase[] } | { ok: false; status: number; code: string; message: string } {
  const chosen = requested == null ? cart : cart.filter((p) => requested.includes(p.id));
  if (requested != null && chosen.length !== new Set(requested).size) {
    return { ok: false, status: 404, code: 'purchase_not_in_cart', message: 'A named purchase is not in the cart' };
  }
  if (chosen.length === 0) return { ok: false, status: 409, code: 'cart_empty', message: 'There is nothing in the cart to pay' };
  if (new Set(chosen.map((p) => p.currency)).size > 1) {
    return { ok: false, status: 400, code: 'mixed_currency', message: 'The cart holds more than one currency' };
  }
  if (cartTotal(chosen) < 0 || (cartTotal(chosen) === 0 && !opts.allowFree)) {
    return { ok: false, status: 409, code: 'nothing_to_pay', message: 'The cart total is zero' };
  }
  return { ok: true, purchases: chosen };
}

export interface CartCheckoutResult {
  purchaseIds: number[];
  /** #4121: `null` for a hand-off to the Members App, whose event the member's Pay writes. */
  billingEventId: number | null;
  /** The hosted page's link, for the Members App flow; `null` for a method staff settled here. */
  checkoutUrl: string | null;
  amount: number;
  currency: string;
  /**
   * #3733 — what the payment came to: `awaiting` (a Members App checkout to complete), `paid`
   * (cash / card terminal, or a stored Monei token the provider settled), `failed`, or `pending` /
   * `unknown` (a token charge whose outcome the provider has not given yet). #3845: `completed` is a
   * cart that owed nothing — its purchases are the member's, with no payment of any kind.
   */
  outcome: 'awaiting' | 'paid' | 'failed' | 'pending' | 'unknown' | 'completed';
}

/**
 * Starts one payment for the member's standalone cart purchases (all, or `purchaseIds`). See the
 * header. The provider payment is created before the transaction (as `startProductPurchase()` does);
 * inside it every purchase is locked and re-checked, so one removed, expired or paid in between
 * refuses the whole checkout and nothing is written.
 */
export async function startCartCheckout(input: {
  gymId: string;
  memberId: number;
  memberEmail: string;
  actorName: string | null;
  purchaseIds?: number[] | null;
  requestLocale?: string;
  /** #3312 stage 2: the total the member was shown; compared, never charged. */
  expectedAmount?: number | null;
  /**
   * #3733 — the payment method staff chose in the shared payment modal (a `base_payment_methods`
   * code, `payFlowFor()` decides what it does). Absent is the Members App hosted checkout, the only
   * flow this route had before (and still the Members App's own `POST /me/cart/checkout`).
   */
  method?: string | null;
  /**
   * #3845 — a cart whose total is zero is completed at once (one €0.00 Billing Event with its lines,
   * no payment request, no provider call) instead of refused as `nothing_to_pay`. Only the Admin's
   * checkout asks for it; the Members App's flow still expects a hosted page to redirect to.
   */
  completeWhenFree?: boolean;
  /**
   * #4121 — staff hand the payment to the member (the Admin's Save & Pay with Members App): the
   * purchases move to `pending_payment` and nothing else is written. No Billing Event, no payment
   * request and no provider order exist until the member's Pay (`payHandedOffPurchase()`).
   */
  handOff?: boolean;
}): Promise<CartCheckoutResult> {
  const { gymId, memberId } = input;
  const chosen: { flow: PayFlow; attemptMethod?: ManualPaymentMethod } | null =
    input.method == null ? { flow: 'members_app' } : payFlowFor(input.method);
  if (!chosen) throw new CartCheckoutRefused(400, 'unsupported_payment_method', 'This payment method cannot be processed');
  if (input.method != null) {
    const { rows: cat } = await db.query<{ id: number }>(
      "SELECT id FROM base_payment_methods WHERE code = ? AND status = 'active' AND deleted_at IS NULL", [input.method]);
    if (!cat[0]) throw new CartCheckoutRefused(409, 'payment_method_inactive', 'This payment method is not active');
  }
  const flow = chosen.flow;
  // #3845: nothing is owed, so no method applies and nothing reaches a provider.
  let free = false;
  const selected = selectCartPurchases(await loadCartPurchases(db, gymId, memberId), input.purchaseIds ?? null,
    { allowFree: input.completeWhenFree === true });
  if (!selected.ok) throw new CartCheckoutRefused(selected.status, selected.code, selected.message);
  const purchases = selected.purchases;
  const amount = cartTotal(purchases);
  free = amount === 0;
  if (isStaleAmount(input.expectedAmount ?? null, amount)) {
    throw new CartCheckoutRefused(409, 'amount_changed', amountChangedBody(amount).message, amount);
  }
  const currency = purchases[0].currency;
  const names = purchases.map((p) => p.product_name);
  // #4121: a Members App hand-off writes no financial record; a cart that owes nothing completes.
  const handOff = input.handOff === true && flow === 'members_app' && !free;

  const chargeTypeId = await chargeTypeOf(gymId, purchases);

  const orderId = crypto.randomUUID();
  const pageToken = flow === 'members_app' ? crypto.randomUUID() : null;
  const pageTokenExpires = flow === 'members_app' ? new Date(Date.now() + 10 * 60 * 1000) : null;
  // #3288: the payment's description is the canonical name of the purchase it charges.
  const checkoutPlan = await planCheckoutPurchase(db, gymId, purchases.map((p) => p.id));
  // #2123: the Family Owner pays (no card is stored from a one-time purchase).
  const payer = await resolvePayerFor(db, gymId, memberId);
  // #3733 — a stored Monei token is the payer's (#2123: never looked up by the beneficiary).
  let token: { payment_token: string; sequence_id: string; provider: string | null } | null = null;
  if (flow === 'monei' && !free) {
    const { rows: pm } = await db.query<any>(
      `SELECT payment_token, sequence_id, provider FROM payment_methods
        WHERE gym_id = ? AND member_id = ? AND payment_token IS NOT NULL AND sequence_id IS NOT NULL
        ORDER BY COALESCE(updated_at, created_at) DESC, id DESC LIMIT 1`, [gymId, payer.payerMemberId ?? memberId]);
    if (!pm[0]) throw new CartCheckoutRefused(409, 'monei_token_missing', 'This member does not have a Monei payment token.');
    // #4688: read before anything is written.
    try {
      const owner = { gymId, memberId: payer.payerMemberId ?? memberId };
      token = { ...pm[0], payment_token: readPaymentToken(owner, pm[0].payment_token, 'cart checkout') };
    } catch (err) {
      if (err instanceof PaymentTokenUnreadable) throw new CartCheckoutRefused(err.status, err.code, err.message, undefined, { cause: err });
      throw err;
    }
  }
  // Only the Members App flow opens a hosted page; the others call no provider before the rows exist.
  const result = flow === 'members_app' && !free && !handOff
    ? await confirmationStage('create_provider_payment', async () => getPaymentProvider().createPaymentRequest({
      orderId,
      amount: toMinorUnits(amount),
      currency,
      description: checkoutPlan.name,
      memberEmail: input.memberEmail,
      okUrl: withPurposeParam(process.env.PAYMENT_OK_URL ?? '', 'product_purchase'),
      koUrl: withPurposeParam(process.env.PAYMENT_KO_URL ?? '', 'product_purchase'),
      notificationUrl: process.env.PAYMENT_NOTIFICATION_URL ?? '',
      // #4437: a Members App checkout by a payer with no stored credentials opens their sequence.
      startRecurringSequence: await checkoutStartsRecurringSequence(db, gymId, payer.payerMemberId),
    }), { gymId, memberId, orderId })
    : null;

  try {
    const written = await confirmationStage('write_cart_checkout', () => db.transaction(async (tx) => {
      for (const p of purchases) {
        if (!(await lockPurchase(tx, gymId, memberId, p.id))) {
          throw new CartCheckoutRefused(409, 'cart_changed', 'The cart changed; read it again');
        }
      }
      const fresh = await loadCartPurchases(tx, gymId, memberId);
      if (purchases.some((p) => !fresh.some((f) => f.id === p.id && f.amount === p.amount))) {
        throw new CartCheckoutRefused(409, 'cart_changed', 'The cart changed; read it again');
      }

      // #3251: the lines paid are one checkout; what stays in the cart keeps the cart.
      const checkoutId = await splitOffCheckout(tx, gymId, memberId, purchases.map((p) => p.id), input.actorName, checkoutPlan.planned);
      // #3553: an Admin checkout that is the whole cart takes the name planned from its lines.
      await nameCheckoutFromContents(tx, gymId, checkoutId, { lineIds: purchases.map((p) => p.id) });
      if (!(await checkoutNameStillHolds(tx, gymId, checkoutId, checkoutPlan.name))) {
        throw new CartCheckoutRefused(409, 'cart_changed', 'The cart changed; read it again');
      }
      if (handOff) {
        await movePurchasesToEvent(tx, gymId, purchases, null, input.actorName);
        return { eventId: null, paymentRequestId: null };
      }
      if (free) {
        // #3845 — a cart that owes nothing: one €0.00 `product_purchase` Billing Event carrying its
        // lines (a purchase whose Promotion waived it reads `paid` with no transaction, #3082), and
        // the purchases completed here, as a confirmed payment would complete them.
        const eventName = await cartPurchaseEventNameFor(tx, gymId, names, new Date().toISOString().slice(0, 10));
        const { insertId: eventId } = await tx.query(
          `INSERT INTO billing_events
             (gym_id, member_id, payer_member_id, event_type, name, amount, charge_type_id, source, created_by)
           VALUES (?, ?, ?, 'product_purchase', ?, '0.00', ?, 'provider', ?)`,
          [gymId, memberId, payer.payerMemberId, eventName, chargeTypeId, input.actorName],
        );
        await recordBillingEventCreatedAudit(tx, gymId, Number(eventId));
        await writeLines(tx as Tx, gymId, Number(eventId), purchases.map(purchaseLine));
        await stampEventPurchase(tx, gymId, Number(eventId), checkoutId);
        await movePurchasesToEvent(tx, gymId, purchases, Number(eventId), input.actorName);
        await completeUnpaidPurchases(tx as Tx, gymId, purchases.map((p) => p.id));
        return { eventId: Number(eventId), paymentRequestId: null };
      }
      // #3733 — the attempt's method: the hosted page and a token charge are the provider's, cash and
      // a card terminal are staff-confirmed money (completed in this transaction, no provider call).
      const manual = flow === 'manual';
      const { insertId: paymentRequestId } = await tx.query(
        `INSERT INTO payment_requests
           (gym_id, anchor_plan_snapshot_id, member_id, payer_member_id, amount, currency, charge_type_id,
            status, provider, provider_order, provider_ref, page_token, page_token_expires,
            consent_given_at, source, method, created_by, completed_at)
         VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ${flow === 'members_app' ? 'UTC_TIMESTAMP()' : 'NULL'}, ?, ?, ?,
                 ${manual ? 'UTC_TIMESTAMP()' : 'NULL'})`,
        [gymId, memberId, payer.payerMemberId, amount.toFixed(2), currency, chargeTypeId,
          manual ? 'completed' : 'pending', token?.provider ?? 'monei',
          orderId, result?.providerOrderId ?? null, pageToken, pageTokenExpires, PRODUCT_PURCHASE_SOURCE,
          manual ? chosen.attemptMethod : 'provider', input.actorName],
      );
      const eventName = await cartPurchaseEventNameFor(tx, gymId, names, new Date().toISOString().slice(0, 10));
      const { insertId: eventId } = await tx.query(
        `INSERT INTO billing_events
           (gym_id, member_id, payer_member_id, event_type, name, amount, charge_type_id, source, created_by)
         VALUES (?, ?, ?, 'product_purchase', ?, ?, ?, 'provider', ?)`,
        [gymId, memberId, payer.payerMemberId, eventName, amount.toFixed(2), chargeTypeId, input.actorName],
      );
      await recordBillingEventCreatedAudit(tx, gymId, Number(eventId));
      // #3865: only the member's hosted checkout waits on them; a staff charge or cash resolves now.
      if (flow === 'members_app') await startCheckoutDeadline(tx, gymId, Number(eventId));
      await tx.query('UPDATE payment_requests SET billing_event_id = ? WHERE id = ? AND gym_id = ?',
        [eventId, paymentRequestId, gymId]);
      // A staff token charge is the provider's but not the member's Members App checkout (#2451).
      await recordPaymentAttempt(tx, paymentRequestId, null, flow === 'monei' ? { methodCode: 'monei' } : undefined);
      await writeLines(tx as Tx, gymId, Number(eventId), purchases.map(purchaseLine));
      // #3251 stage 2: the checkout's Billing Event is its purchase's.
      await stampEventPurchase(tx, gymId, Number(eventId), checkoutId);

      await movePurchasesToEvent(tx, gymId, purchases, Number(eventId), input.actorName);
      // Cash / card terminal: the money is in hand, so the purchases are the member's now (the
      // webhook's own completion, constrained on `pending_payment`).
      if (manual) await completeProductPurchase(tx as Tx, gymId, Number(paymentRequestId));
      return { eventId: Number(eventId), paymentRequestId: Number(paymentRequestId) };
    }), { gymId, memberId, orderId });
    noteConfirmation({ orderId, ...(written.eventId != null ? { billingEventId: written.eventId } : {}), ...(written.paymentRequestId != null ? { paymentRequestId: written.paymentRequestId } : {}) });
    const base = { purchaseIds: purchases.map((p) => p.id), billingEventId: written.eventId, amount, currency };
    // #4121: handed to the member; their Pay writes the event and its first attempt.
    if (written.eventId == null) return { ...base, checkoutUrl: null, outcome: 'awaiting' };
    const billingEventId = written.eventId;
    // #3845: nothing owed, nothing to collect, no receipt or invoice for €0.00 (#3511).
    if (written.paymentRequestId == null) return { ...base, checkoutUrl: null, outcome: 'completed' };
    const paymentRequestId = written.paymentRequestId;

    if (flow === 'members_app') {
      return {
        ...base,
        checkoutUrl: await payerCheckoutUrl({ gymId, memberId, pageToken: pageToken!, requestLocale: input.requestLocale }),
        outcome: 'awaiting',
      };
    }
    if (flow === 'manual') {
      // #3511: a payment taken at the desk gets its receipt and simplified invoice.
      ensurePaidEventDocumentsLater(gymId, billingEventId);
      return { ...base, checkoutUrl: null, outcome: 'paid' };
    }
    return { ...base, checkoutUrl: null, outcome: await chargeStoredToken(gymId, paymentRequestId, billingEventId, orderId, amount, currency, token!, input.actorName) };
  } catch (err: any) {
    // The pending key: the member already has one of these Products awaiting payment.
    if (err?.errno === ER_DUP_ENTRY) {
      logConvertedError(err, '409 purchase_pending');
      throw new CartCheckoutRefused(409, 'purchase_pending', 'A Product in the cart is already awaiting payment', undefined, { cause: err });
    }
    throw err;
  }
}

/**
 * Moves the checkout's purchases `in_cart` → `pending_payment` and links each one to the checkout's
 * Billing Event through its `billing_event_{oneoff,session}_snapshots` junction. A purchase that did
 * not move (removed or paid in between) refuses the whole checkout.
 */
async function movePurchasesToEvent(
  tx: Tx, gymId: string, purchases: CartPurchase[], eventId: number | null, actorName: string | null,
): Promise<void> {
  for (const p of purchases) {
    const moved = await updatePurchase(tx, gymId, p.id, { status: PENDING_PURCHASE_STATUS },
      actorName ?? 'System', { fromStatus: IN_CART_PURCHASE_STATUS });
    if (moved === 0) throw new CartCheckoutRefused(409, 'cart_changed', 'The cart changed; read it again');
    // #4121: a hand-off to the Members App has no event yet.
    if (eventId == null) continue;
    const table = purchaseSnapshotTable(p.product_type);
    const j = PURCHASE_EVENT_JUNCTIONS.find((x) => x.table === table)!;
    await tx.query(
      `INSERT IGNORE INTO ${j.junction} (billing_event_id, ${j.snapshotCol})
       SELECT ?, s.id FROM ${table} s WHERE s.gym_id = ? AND s.source_id = ?`,
      [eventId, gymId, p.id]);
  }
}

/**
 * #3733 — the stored-token charge of a staff cart checkout, after its attempt row exists (#1325
 * stage 2c: the provider is never called before it). Called outside any transaction. A settled
 * charge completes the purchases, a rejected one cancels them (the webhook's own two branches); an
 * in-flight answer or no answer leaves both pending for the webhook, never reported as paid.
 */
async function chargeStoredToken(
  gymId: string, paymentRequestId: number, billingEventId: number, orderId: string, amount: number, currency: string,
  token: { payment_token: string; sequence_id: string }, actor: string | null,
): Promise<'paid' | 'failed' | 'pending' | 'unknown'> {
  let answer: ExecuteRecurringResult;
  try {
    answer = await confirmationStage('charge_stored_card', async () => getPaymentProvider().executeRecurring({
      orderId, amount: toMinorUnits(amount), currency,
      paymentToken: token.payment_token, sequenceId: token.sequence_id,
      // #3727: the event's name (its purchase's, #3287) is MONEI's description.
      description: await paymentDescriptionForEvent(db, gymId, billingEventId, 'Product purchase'),
    }));
  } catch (err) {
    // #4126: threw or never answered — the attempt keeps no provider status (an unknown
    // outcome, the purchases stay pending) and the error is recorded for staff.
    await recordProviderCallError({
      gymId, paymentRequestId, billingEventId, orderId, err,
      secrets: [token.payment_token, token.sequence_id], actor, context: 'cart checkout',
    });
    return 'unknown';
  }
  const result = answer;
  try {
    // #3289: only the provider's own status is stored; an answer with none is decided by its flag.
    const raw = normaliseProviderStatus(result.providerStatus ?? null);
    const cls = classifyProviderStatus(raw ?? (result.success ? 'SUCCEEDED' : 'FAILED'));
    const internal = result.success === true && cls === 'settled' ? 'completed' : cls === 'in_flight' ? 'pending' : 'failed';
    const response = providerResponseOf(result);
    await confirmationStage('record_provider_answer', () => db.transaction(async (tx) => {
      await tx.query(
        `UPDATE payment_requests SET status = ?, provider_ref = ?, provider_status = ?, failure_code = ?, failure_message = ?,
                completed_at = ${internal === 'completed' ? 'UTC_TIMESTAMP()' : 'NULL'}, modified_at = UTC_TIMESTAMP(), modified_by = ?
          WHERE id = ? AND gym_id = ? AND status = 'pending'`,
        [internal, result.providerRef ?? null, raw, response.code, response.message,
          actor, paymentRequestId, gymId]);
      await syncBillingEventStatusesForRequests(tx, [paymentRequestId]);
      if (internal === 'completed') await completeProductPurchase(tx as Tx, gymId, paymentRequestId);
      if (internal === 'failed') await cancelProductPurchase(tx, gymId, paymentRequestId);
    }));
    if (internal === 'completed') ensurePaidEventDocumentsLater(gymId, billingEventId);
    return internal === 'completed' ? 'paid' : internal === 'pending' ? 'pending' : 'failed';
  } catch (err) {
    // The provider answered but recording its answer failed: the attempt stays pending.
    logger.error({ gymId, ...failureFields(err, [token.payment_token, token.sequence_id]), paymentRequestId, billingEventId },
      'cart checkout: recording the provider answer failed');
    return 'unknown';
  }
}

// ── #2949 stage 5: standalone cart purchases paid by a Product Set's checkout ────────────────────

/** The arm's Product Set junction: a purchase linked there is the set's own (#2746), never joined here. */
const SET_JUNCTION_OF: Record<string, { junction: string; col: string }> = {
  product_oneoff_snapshots: { junction: 'product_set_oneoff_snapshots', col: 'product_oneoff_snapshot_id' },
  product_session_snapshots: { junction: 'product_set_session_snapshots', col: 'product_session_snapshot_id' },
};

export interface JoinedCartPurchase extends CartPurchase {
  status: string;
  member_id: number;
  snapshot_id: number;
  snapshot_table: string;
}

/**
 * The standalone purchases a Product Set's checkout pays: linked to one of the set's Billing Events
 * through the event junction, and to no Product Set. Oldest first.
 */
export async function loadJoinedCartPurchases(exec: Conn, gymId: string, productSetId: number): Promise<JoinedCartPurchase[]> {
  const out: JoinedCartPurchase[] = [];
  for (const j of PURCHASE_EVENT_JUNCTIONS) {
    const set = SET_JUNCTION_OF[j.table];
    const { rows } = await exec.query<any>(
      `SELECT DISTINCT s.source_id AS id, s.id AS snapshot_id, s.member_id, s.status, s.product_id, s.product_name,
              s.product_type, s.unit_price AS amount, s.list_price, s.currency, s.tax_rate_percent,
              s.assigned_member_id, s.created_at,
              s.direct_adjustment_action, s.direct_adjustment_value, s.direct_discount_amount
         FROM ${j.junction} bj
         JOIN billing_events be ON be.id = bj.billing_event_id AND be.gym_id = ? AND be.product_set_id = ?
         JOIN ${j.table} s ON s.id = bj.${j.snapshotCol} AND s.gym_id = be.gym_id
        WHERE s.source_id IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM ${set.junction} psj_ WHERE psj_.${set.col} = s.id)`,
      [gymId, productSetId]);
    for (const r of rows) {
      out.push({
        ...toCartPurchase(r), status: String(r.status), member_id: Number(r.member_id),
        snapshot_id: Number(r.snapshot_id), snapshot_table: j.table,
      });
    }
  }
  return out.sort((a, b) => String(a.created_at ?? '').localeCompare(String(b.created_at ?? '')) || a.id - b.id);
}

/**
 * The standalone purchases a Product Set's initial charge includes: while the set is in the cart,
 * every standalone `in_cart` purchase of its owner; once its checkout exists, the ones that checkout
 * joined and has not settled.
 */
export async function cartPurchasesForCharge(exec: Conn, gymId: string, productSetId: number): Promise<CartPurchase[]> {
  const { rows } = await exec.query<{ status: string; owner_member_id: number }>(
    'SELECT status, owner_member_id FROM product_sets WHERE id = ? AND gym_id = ?', [productSetId, gymId]);
  const set = rows[0];
  if (!set) return [];
  if (set.status === 'in_cart') {
    return (await loadCartPurchases(exec, gymId, Number(set.owner_member_id))).filter((p) => p.amount > 0);
  }
  return (await loadJoinedCartPurchases(exec, gymId, productSetId))
    .filter((p) => p.status === IN_CART_PURCHASE_STATUS || p.status === PENDING_PURCHASE_STATUS);
}

/**
 * Joins the named standalone purchases to a Product Set's initial Billing Event (see the header):
 * each one is locked, re-checked (the owner's, standalone, still `in_cart` and at the amount charged)
 * and moved to `pending_payment` with its event link. One already joined to this event is left as
 * it is, so a reused event is idempotent. Anything else refuses the whole checkout (`cart_changed`).
 */
export async function joinCartPurchasesToEvent(tx: Conn, input: {
  gymId: string; productSetId: number; billingEventId: number; purchases: Pick<CartPurchase, 'id' | 'amount'>[]; actor: string | null;
}): Promise<void> {
  if (input.purchases.length === 0) return;
  const { gymId } = input;
  const { rows: setRows } = await tx.query<{ owner_member_id: number }>(
    'SELECT owner_member_id FROM product_sets WHERE id = ? AND gym_id = ?', [input.productSetId, gymId]);
  const ownerId = Number(setRows[0]?.owner_member_id);
  const changed = () => new CartCheckoutRefused(409, 'cart_changed', 'The cart changed; read it again');

  const joined = new Set((await loadJoinedCartPurchases(tx, gymId, input.productSetId)).map((p) => p.id));
  for (const p of input.purchases) {
    if (joined.has(p.id)) continue;
    if (!(await lockPurchase(tx, gymId, ownerId, p.id))) throw changed();
  }
  const cart = await loadCartPurchases(tx, gymId, ownerId);
  for (const p of input.purchases) {
    if (joined.has(p.id)) continue;
    const fresh = cart.find((c) => c.id === p.id);
    if (!fresh || fresh.amount !== p.amount) throw changed();
    let moved: number;
    try {
      moved = await updatePurchase(tx, gymId, p.id, { status: PENDING_PURCHASE_STATUS },
        input.actor ?? SYSTEM_ACTOR, { fromStatus: IN_CART_PURCHASE_STATUS });
    } catch (err: any) {
      if (err?.errno === ER_DUP_ENTRY) {
        // The refusal carries the cause to the route, which logs both.
        throw new CartCheckoutRefused(409, 'purchase_pending', 'A Product in the cart is already awaiting payment', undefined, { cause: err });
      }
      throw err;
    }
    if (moved === 0) throw changed();
    const table = purchaseSnapshotTable(fresh.product_type);
    const j = PURCHASE_EVENT_JUNCTIONS.find((x) => x.table === table)!;
    await tx.query(
      `INSERT IGNORE INTO ${j.junction} (billing_event_id, ${j.snapshotCol})
       SELECT ?, s.id FROM ${table} s WHERE s.gym_id = ? AND s.source_id = ?`,
      [input.billingEventId, gymId, p.id]);
  }
}

/**
 * The checkout that joined these purchases is over without paying them: `in_cart` puts each pending
 * one back in the cart as a standalone purchase (its event link removed: the checkout returned to
 * Draft or was deleted), `cancelled` cancels it with a cancelled checkout (the link kept, as the
 * set's own purchases keep theirs).
 */
export async function releaseJoinedCartPurchases(
  tx: Conn, gymId: string, productSetId: number, to: 'in_cart' | 'cancelled', actor: string = SYSTEM_ACTOR,
): Promise<number> {
  let released = 0;
  for (const p of await loadJoinedCartPurchases(tx, gymId, productSetId)) {
    if (p.status !== PENDING_PURCHASE_STATUS) continue;
    if (to === 'in_cart') {
      const j = PURCHASE_EVENT_JUNCTIONS.find((x) => x.table === p.snapshot_table)!;
      await tx.query(
        `DELETE bj FROM ${j.junction} bj JOIN billing_events be ON be.id = bj.billing_event_id
          WHERE bj.${j.snapshotCol} = ? AND be.gym_id = ? AND be.product_set_id = ?`,
        [p.snapshot_id, gymId, productSetId]);
    }
    released += await updatePurchase(tx, gymId, p.id,
      { status: to === 'in_cart' ? IN_CART_PURCHASE_STATUS : to }, actor, { fromStatus: PENDING_PURCHASE_STATUS });
  }
  return released;
}

/** The payment's charge type: the Products' own when they agree, else none (a mixed cart). */
async function chargeTypeOf(gymId: string, purchases: Pick<CartPurchase, 'product_id'>[]): Promise<number | null> {
  const productIds = purchases.map((p) => p.product_id).filter((id): id is number => id != null);
  if (productIds.length !== purchases.length || productIds.length === 0) return null;
  const { rows } = await db.query<{ charge_type_id: number | null }>(
    `SELECT DISTINCT charge_type_id FROM products WHERE gym_id = ? AND id IN (${productIds.map(() => '?').join(', ')})`,
    [gymId, ...productIds]);
  return rows.length === 1 && rows[0].charge_type_id != null ? Number(rows[0].charge_type_id) : null;
}

// ── #4121: the member's Pay on a purchase staff handed off to the Members App ────────────────────

/** The standalone lines of the purchase `cartId` still awaiting payment, with their event link. */
async function loadHandedOffLines(
  exec: Conn, gymId: string, memberId: number, cartId: number,
): Promise<Array<CartPurchase & { linked: boolean }>> {
  const out: Array<CartPurchase & { linked: boolean }> = [];
  for (const j of PURCHASE_EVENT_JUNCTIONS) {
    const set = SET_JUNCTION_OF[j.table];
    const { rows } = await exec.query<any>(
      `SELECT s.source_id AS id, s.product_id, s.product_name, s.product_type,
              ROUND(s.unit_price * s.quantity, 2) AS amount, s.unit_price AS unit_amount, s.quantity,
              s.list_price, s.currency, s.tax_rate_percent, s.assigned_member_id, s.created_at,
              s.direct_adjustment_action, s.direct_adjustment_value, s.direct_discount_amount,
              EXISTS (SELECT 1 FROM ${j.junction} bj WHERE bj.${j.snapshotCol} = s.id) AS linked
         FROM ${j.table} s
        WHERE s.gym_id = ? AND s.member_id = ? AND s.purchase_id = ? AND s.status = ? AND s.source_id IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM ${set.junction} psj_ WHERE psj_.${set.col} = s.id)`,
      [gymId, memberId, cartId, PENDING_PURCHASE_STATUS]);
    for (const r of rows) out.push({ ...toCartPurchase(r), linked: Number(r.linked) === 1 });
  }
  return out.sort((a, b) => a.id - b.id);
}

/**
 * What the member's Pay will charge for a purchase staff handed off and nobody has paid yet: the
 * frozen amounts of its pending lines. `null` when the purchase is not such a hand-off (its lines
 * already have their Billing Event, or it holds none awaiting payment).
 */
export async function handedOffPurchaseAmount(
  exec: Conn, gymId: string, memberId: number, cartId: number,
): Promise<number | null> {
  const lines = await loadHandedOffLines(exec, gymId, memberId, cartId);
  return lines.length > 0 && lines.every((l) => !l.linked) ? cartTotal(lines) : null;
}

/**
 * #4121 — the member's Pay on a purchase (`cartId`, a `purchases` row) that staff handed off to the
 * Members App: the checkout's `product_purchase` Billing Event, its lines and its first payment
 * request are written here, once. The purchase row is locked and the lines re-read under it, so two
 * Pays at the same time write one event: the second finds the lines linked and is handed the first
 * one's hosted page. Answers `null` when the purchase is not an unpaid hand-off (the caller's
 * existing Pay, a fresh page token on the request that already exists, applies).
 */
export async function payHandedOffPurchase(input: {
  gymId: string; memberId: number; cartId: number; memberEmail: string; actorName: string | null; requestLocale?: string;
}): Promise<{ checkoutUrl: string; billingEventId: number } | null> {
  const { gymId, memberId, cartId } = input;
  const lines = await loadHandedOffLines(db, gymId, memberId, cartId);
  if (lines.length === 0 || lines.some((l) => l.linked)) return null;
  if (new Set(lines.map((l) => l.currency)).size > 1) throw new CartCheckoutRefused(400, 'mixed_currency', 'The purchase holds more than one currency');
  const amount = cartTotal(lines);
  if (!(amount > 0)) throw new CartCheckoutRefused(409, 'nothing_to_pay', 'The purchase total is zero');
  const currency = lines[0].currency;
  const chargeTypeId = await chargeTypeOf(gymId, lines);
  const payer = await resolvePayerFor(db, gymId, memberId);
  const { rows: named } = await db.query<{ name: string | null }>(
    'SELECT name FROM purchases WHERE id = ? AND gym_id = ?', [cartId, gymId]);

  const orderId = crypto.randomUUID();
  const pageToken = crypto.randomUUID();
  const pageTokenExpires = new Date(Date.now() + 10 * 60 * 1000);
  const result = await confirmationStage('create_provider_payment', async () => getPaymentProvider().createPaymentRequest({
    orderId,
    amount: toMinorUnits(amount),
    currency,
    description: named[0]?.name ?? 'Product purchase',
    memberEmail: input.memberEmail,
    okUrl: withPurposeParam(process.env.PAYMENT_OK_URL ?? '', 'product_purchase'),
    koUrl: withPurposeParam(process.env.PAYMENT_KO_URL ?? '', 'product_purchase'),
    notificationUrl: process.env.PAYMENT_NOTIFICATION_URL ?? '',
    startRecurringSequence: await checkoutStartsRecurringSequence(db, gymId, payer.payerMemberId),
  }), { gymId, memberId, purchaseId: cartId, orderId });

  const written = await confirmationStage('write_cart_checkout', () => db.transaction(async (tx) => {
    const { rows: cart } = await tx.query<{ status: string }>(
      'SELECT status FROM purchases WHERE id = ? AND gym_id = ? AND owner_member_id = ? FOR UPDATE', [cartId, gymId, memberId]);
    if (cart[0]?.status !== 'pending_payment') return null;
    const fresh = await loadHandedOffLines(tx, gymId, memberId, cartId);
    if (fresh.length === 0) return null;
    if (fresh.some((l) => l.linked)) {
      // Another Pay wrote the event first: its hosted page, while it is still unopened.
      const { rows } = await tx.query<{ billing_event_id: number; page_token: string | null }>(
        `SELECT pr.billing_event_id, pr.page_token FROM payment_requests pr
           JOIN billing_events be ON be.id = pr.billing_event_id AND be.gym_id = pr.gym_id
          WHERE pr.gym_id = ? AND be.purchase_id = ? AND pr.status = 'pending' AND pr.transaction_type = 'payment'
            AND pr.page_token IS NOT NULL AND pr.page_token_expires > UTC_TIMESTAMP()
          ORDER BY pr.id DESC LIMIT 1`, [gymId, cartId]);
      return rows[0]?.page_token ? { eventId: Number(rows[0].billing_event_id), pageToken: String(rows[0].page_token) } : null;
    }
    if (fresh.length !== lines.length || cartTotal(fresh) !== amount) {
      throw new CartCheckoutRefused(409, 'cart_changed', 'The purchase changed; read it again');
    }
    for (const l of fresh) {
      if (!(await lockPurchase(tx, gymId, memberId, l.id))) throw new CartCheckoutRefused(409, 'cart_changed', 'The purchase changed; read it again');
    }
    const { insertId: paymentRequestId } = await tx.query(
      `INSERT INTO payment_requests
         (gym_id, anchor_plan_snapshot_id, member_id, payer_member_id, amount, currency, charge_type_id,
          status, provider, provider_order, provider_ref, page_token, page_token_expires,
          consent_given_at, source, method, created_by)
       VALUES (?, NULL, ?, ?, ?, ?, ?, 'pending', 'monei', ?, ?, ?, ?, UTC_TIMESTAMP(), ?, 'provider', ?)`,
      [gymId, memberId, payer.payerMemberId, amount.toFixed(2), currency, chargeTypeId,
        orderId, result.providerOrderId ?? null, pageToken, pageTokenExpires, PRODUCT_PURCHASE_SOURCE, input.actorName],
    );
    const eventName = await cartPurchaseEventNameFor(tx, gymId, fresh.map((l) => l.product_name), new Date().toISOString().slice(0, 10));
    const { insertId: eventId } = await tx.query(
      `INSERT INTO billing_events
         (gym_id, member_id, payer_member_id, event_type, name, amount, charge_type_id, source, created_by)
       VALUES (?, ?, ?, 'product_purchase', ?, ?, ?, 'provider', ?)`,
      [gymId, memberId, payer.payerMemberId, eventName, amount.toFixed(2), chargeTypeId, input.actorName],
    );
    await recordBillingEventCreatedAudit(tx, gymId, Number(eventId));
    await startCheckoutDeadline(tx, gymId, Number(eventId));
    await tx.query('UPDATE payment_requests SET billing_event_id = ? WHERE id = ? AND gym_id = ?',
      [eventId, paymentRequestId, gymId]);
    await recordPaymentAttempt(tx, paymentRequestId);
    await writeLines(tx as Tx, gymId, Number(eventId), fresh.map(purchaseLine));
    await stampEventPurchase(tx, gymId, Number(eventId), cartId);
    for (const l of fresh) {
      const table = purchaseSnapshotTable(l.product_type);
      const j = PURCHASE_EVENT_JUNCTIONS.find((x) => x.table === table)!;
      await tx.query(
        `INSERT IGNORE INTO ${j.junction} (billing_event_id, ${j.snapshotCol})
         SELECT ?, s.id FROM ${table} s WHERE s.gym_id = ? AND s.source_id = ?`,
        [eventId, gymId, l.id]);
    }
    return { eventId: Number(eventId), pageToken };
  }), { gymId, memberId, purchaseId: cartId, orderId });
  if (!written) return null;
  return {
    billingEventId: written.eventId,
    checkoutUrl: await payerCheckoutUrl({ gymId, memberId, pageToken: written.pageToken, requestLocale: input.requestLocale }),
  };
}

/**
 * #4124 — Pay on a purchase whose checkout event exists but has no attempt left to pay: the last
 * one failed (a rejected saved card, a declined hosted payment) while the event's 24 hours still
 * run (#3865). A new hosted attempt is raised on **the same** Billing Event, under its row lock
 * and behind `chargeGuard()`, so an attempt that settled, is in flight or has an unknown outcome
 * refuses it. No Billing Event is created. `null` when the purchase is not in that state.
 */
export async function retryPurchaseCheckout(input: {
  gymId: string; memberId: number; cartId: number; memberEmail: string; actorName: string | null; requestLocale?: string;
}): Promise<{ checkoutUrl: string; billingEventId: number } | null> {
  const { gymId, memberId, cartId } = input;
  const lines = await loadHandedOffLines(db, gymId, memberId, cartId);
  if (lines.length === 0 || !lines.every((l) => l.linked)) return null;
  const { rows: events } = await db.query<{ id: number; amount: string; charge_type_id: number | null }>(
    `SELECT be.id, be.amount, be.charge_type_id FROM billing_events be
      WHERE be.gym_id = ? AND be.purchase_id = ? AND be.member_id = ? AND be.event_type = 'product_purchase'
        AND be.product_set_id IS NULL AND be.cancelled_at IS NULL AND be.expires_at IS NOT NULL
      ORDER BY be.id DESC LIMIT 1`, [gymId, cartId, memberId]);
  const ev = events[0];
  if (!ev || !(parseFloat(ev.amount) > 0)) return null;
  const amount = parseFloat(ev.amount);
  const currency = lines[0].currency;
  const payer = await resolvePayerFor(db, gymId, memberId);

  const orderId = crypto.randomUUID();
  const pageToken = crypto.randomUUID();
  const pageTokenExpires = new Date(Date.now() + 10 * 60 * 1000);
  const result = await confirmationStage('create_provider_payment', async () => getPaymentProvider().createPaymentRequest({
    orderId,
    amount: toMinorUnits(amount),
    currency,
    description: await paymentDescriptionForEvent(db, gymId, Number(ev.id), 'Product purchase'),
    memberEmail: input.memberEmail,
    okUrl: withPurposeParam(process.env.PAYMENT_OK_URL ?? '', 'product_purchase'),
    koUrl: withPurposeParam(process.env.PAYMENT_KO_URL ?? '', 'product_purchase'),
    notificationUrl: process.env.PAYMENT_NOTIFICATION_URL ?? '',
    startRecurringSequence: await checkoutStartsRecurringSequence(db, gymId, payer.payerMemberId),
  }), { gymId, memberId, purchaseId: cartId, orderId });

  const written = await confirmationStage('write_payment_request', () => db.transaction(async (tx) => {
    const { rows: locked } = await tx.query<{ id: number }>(
      'SELECT id FROM billing_events WHERE id = ? AND gym_id = ? AND cancelled_at IS NULL FOR UPDATE', [ev.id, gymId]);
    if (!locked[0]) return null;
    const { rows: attempts } = await tx.query<any>(
      `SELECT id, method, provider_status, provider_ref, status FROM payment_requests
        WHERE billing_event_id = ? AND gym_id = ? AND COALESCE(transaction_type, 'payment') = 'payment' FOR UPDATE`,
      [ev.id, gymId]);
    const guard = chargeGuard(attempts.map((a: any) => ({
      id: Number(a.id), method: (a.method ?? 'provider') as AttemptMethod,
      providerStatus: a.provider_status ?? null, providerRef: a.provider_ref ?? null, status: String(a.status),
    })));
    if (!guard.allowed) {
      throw new CartCheckoutRefused(409, 'payment_unresolved', `A payment for this purchase is still in progress (${guard.reason}).`);
    }
    const { insertId } = await tx.query(
      `INSERT INTO payment_requests
         (gym_id, anchor_plan_snapshot_id, member_id, payer_member_id, amount, currency, charge_type_id, billing_event_id,
          status, provider, provider_order, provider_ref, page_token, page_token_expires,
          consent_given_at, source, method, created_by)
       VALUES (?, NULL, ?, ?, ?, ?, ?, ?, 'pending', 'monei', ?, ?, ?, ?, UTC_TIMESTAMP(), ?, 'provider', ?)`,
      [gymId, memberId, payer.payerMemberId, amount.toFixed(2), currency, ev.charge_type_id, ev.id,
        orderId, result.providerOrderId ?? null, pageToken, pageTokenExpires, PRODUCT_PURCHASE_SOURCE, input.actorName],
    );
    await recordPaymentAttempt(tx, insertId);
    return { pageToken };
  }), { gymId, memberId, purchaseId: cartId, billingEventId: Number(ev.id), orderId });
  if (!written) return null;
  return {
    billingEventId: Number(ev.id),
    checkoutUrl: await payerCheckoutUrl({ gymId, memberId, pageToken: written.pageToken, requestLocale: input.requestLocale }),
  };
}
