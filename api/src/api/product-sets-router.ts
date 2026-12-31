import { providerResponseOf } from '../domain/providerResponse';
import { confirmationRoute, confirmationStage, failureFields, logConvertedError, noteConfirmation } from '../infra/cartConfirmation';
import { localizeCatalogueNames } from './catalogue-names';
import { namesDirectAdjustment } from '../domain/lineDirectAdjustment';
import { productSetCarriedAssignmentsSql, productSetFirstCarriedAssignmentSql } from '../domain/planAssignments';
import { savedMethodChoiceOfCaller } from './saved-method-payment';
import { loadPendingInitialPayment } from './pending-initial-payment';
import { centerAccessWarnings } from './plan-center-access';
import { cartExpiresAtIso, setCartExpiredSql, setCartExpiresAtSql } from '../domain/cartExpiry';
import { paymentDescriptionForEvent, refreshSetCart } from './purchases';
import { amountChangedBody, isStaleAmount, parseExpectedAmountInput, sameAmount } from '../domain/expectedCheckoutAmount';
import { commitWaivedInitialPayment, isWaivedToZero } from './waived-initial-payment';
import { initialPaymentChoiceHandler } from './initial-payment-waive';
import { Router } from 'express';
import { ensurePaidEventDocumentsLater } from './paid-event-documents';
import { familyViewOwnerId, refuseUnlessMayAdd } from './family-add-rights';
import { recordPaymentAttempt } from './payment-attempt';
import { db, type Tx } from '../infra/db';
import { getTenantContext, requireModuleWrite } from '../infra/tenantContext';
import { recordAudit } from '../infra/audit';
import { resolveRequestActor } from '../domain/auditActor';
import { resolveDeclinedBenefits } from './declined-plan-benefits';
import { currentPlanPrice } from './user-memberships';
import { resolveMemberId } from './me';
import { loadMemberProductSetView } from './me-product-set-lines';
import { withLastPayments } from './me-last-payments';
import { productSetDraftRouter, edit as editDraft, simulationHandler } from './product-set-draft-router';
import { judgeMemberBeneficiaries } from './member-plan-beneficiaries';
import { addMemberPlanToDraft, addService, removeMemberPlanFromDraft, removeService, setServiceQuantity } from './product-set-draft';
import { judgeMemberPlanChoice, parseIds } from './me-membership-plans';
import { memberProductCatalogueParams, memberProductCatalogueSql } from '../domain/memberProductCatalogue';
import { findLiveAssignmentsForMembers } from './one-active-plan';
import { activePlanConflictBody, addPlanUnsupportedBody, parseConflictResolution } from '../domain/oneActivePlan';
import {
  Actor, cancelInFlight, createDraft, returnPendingToDraft, submitForPayment, lockSet,
} from './product-sets';
import { ensureRecurringDraft } from './recurring-purchase-draft';
import { diffConfigurations, summaryItems, recurringFinalPrices, itemFinalPrice, financialSummary, type RecurringFinalPrices } from '../domain/productSetDiff';
import { loadProductSetSimulationAssignments } from './plan-snapshot-assignments';
import { computeAssignmentBillingEventSimulation } from '../domain/assignmentBillingEventSimulation';
import type { SimulationAssignment } from '../domain/billingSimulation';
import {
  activateWithEvents, loadProductSetSimulationAssignment, addPlanSnapshotToProductSet,
} from './product-set-configuration';
import {
  createProductSetCheckout, ensureInitialEvent, commitCharge, loadEditLock,
} from './product-set-checkout';
import { payFlowFor } from '../domain/productSetPayment';
import { chargeGuard, EarlierAttempt } from '../domain/chargeGuard';
import { classifyProviderStatus, normaliseProviderStatus } from '../domain/providerPaymentStatus';
import { loadPaymentMethodOptions } from './payment-method-options';
import { recordProviderCallError } from './provider-call-error';
import { PaymentTokenUnreadable, readCardCredentials } from './payment-token';
import { getPaymentProvider } from '../payments';
import type { ExecuteRecurringResult } from '../payments/types';
import { toMinorUnits } from '../payments/money';
import { getRequestLocale } from '../infra/locale';
import crypto from 'crypto';
import { linkPurchaseToSet, loadSetPurchases, removeSetPurchase } from './set-purchases';
import { lockPurchase } from './purchase-writer';
import { cartPurchasesForCharge } from './cart-checkout';
import { AWAITING_STAFF_SETUP, awaitsStaffSetup, cartChangeCount, cartCounts } from '../domain/shoppingCart';
import { refuseIfStaffPreparesCart } from './staff-cart';
import { chargeLineView, contractedItems, immediateCancellationItems, initialPaymentBreakdown } from '../domain/checkoutSummary';
import { isDraftAddable, parsePurchaseQuantity, purchaseBlockResponse } from '../domain/memberProductPurchase';
import { pricingRefusalResponse } from '../domain/productPurchasePricing';
import { PricingRefused, PromotionRefused, PurchaseRefused, resolveDraftPurchase, writeDraftPurchase } from './me-products';
import { AssigneeRefused } from './product-assignee';
import {
  cancelPendingProductSet, cancelPendingResponse, reconcileSetPayments, returnCancelledCheckoutToCart,
} from './product-set-cancellation';
import { logger } from '../lib/logger';
import { loadAppliedPromotionLists } from './member-product-promotions';
import { withPromotionDescriptions } from './cart-promotion-terms';
import { purchaseView } from '../domain/purchaseView';
import { syncBillingEventStatusesForRequests } from './billing-event-persisted-status';
import { planNameSql } from '../domain/planDisplayName';

/**
 * #1325 PR 2d — the ProductSet-keyed commercial API.
 *
 *   GET    /product-sets?member_id=       a member's versions, newest first
 *   GET    /product-sets/edit-check?member_id=   what blocks editing (Q1)
 *   GET    /product-sets/:id              one version with what it froze
 *   POST   /product-sets                  start a Draft (409 while in flight or locked)
 *   POST   /product-sets/draft            #1537 — the member's recurring Draft, created on first use (idempotent)
 *   GET    /product-sets/:id/review       #1537 — diff vs the Active version + the amount due today
 *   POST   /product-sets/:id/save-and-pay Draft → Pending Payment + checkout
 *   POST   /product-sets/:id/pay          #1664 — Save & Pay with a chosen method (members_app | cash | card | monei)
 *   POST   /product-sets/:id/activate     Draft → Active when nothing is owed
 *   DELETE /product-sets/:id              cancel an in-flight version
 *
 * Every transition is the server's: the lifecycle lives in `api/product-sets.ts`
 * and the cart's own state decides whether it can be reviewed and committed:
 * since #3846 the member's other unresolved Billing Events block neither (they
 * stay in the ledger to be resolved on their own). `GET /edit-check` still
 * reports them.
 */

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const todayUtc = () => new Date().toISOString().slice(0, 10);

function actorOf(req: any): Actor {
  const ctx = getTenantContext(req);
  return {
    name: resolveRequestActor({
      actorName: ctx.actorName ?? null,
      impersonatedUserId: ctx.impersonatedUserId,
      impersonatedActorName: ctx.impersonatedActorName,
    }),
  };
}

async function loadSet(gymId: string, id: unknown) {
  const numeric = Number(id);
  if (!Number.isInteger(numeric) || numeric <= 0) return null;
  const { rows } = await db.query<any>(
    `SELECT ps.*, ${productSetFirstCarriedAssignmentSql()} AS linked_user_membership_id,
            (SELECT pu.channel FROM purchases pu WHERE pu.id = ps.purchase_id) AS cart_channel,
            (SELECT pu.name FROM purchases pu WHERE pu.id = ps.purchase_id) AS purchase_name,
            (SELECT pu.status FROM purchases pu WHERE pu.id = ps.purchase_id) AS purchase_status,
            ${setCartExpiredSql('ps')} AS stale, ${setCartExpiresAtSql('ps')} AS cart_expires_at
       FROM product_sets ps WHERE ps.id = ? AND ps.gym_id = ?`, [numeric, gymId]);
  return rows[0] ?? null;
}

function shape(row: any) {
  return {
    id: Number(row.id),
    owner_member_id: Number(row.owner_member_id),
    previous_product_set_id: row.previous_product_set_id != null ? Number(row.previous_product_set_id) : null,
    status: String(row.status),
    membership_plan_id: row.membership_plan_id != null ? Number(row.membership_plan_id) : null,
    /** #3251 stage 3: the cart (`purchases`) the version belongs to; null for one no checkout made. */
    purchase_id: row.purchase_id != null ? Number(row.purchase_id) : null,
    starts_at: row.starts_at instanceof Date ? row.starts_at.toISOString().slice(0, 10) : String(row.starts_at).slice(0, 10),
    activated_at: row.activated_at ?? null,
    superseded_at: row.superseded_at ?? null,
    cancelled_at: row.cancelled_at ?? null,
    /** #3274: the cart's one expiry (`purchases.expires_at`), null outside an In-Cart cart. */
    cart_expires_at: cartExpiresAtIso(row.cart_expires_at),
    expired: row.status === 'in_cart' && Number(row.stale) === 1,
  };
}


export const productSetsRouter = Router({ mergeParams: true });

// The Draft's configuration (sections, Billing & Duration, fee, services,
// Promotions, coverage, forecast) — registered after the fixed paths below it
// would shadow, so only `/:id/<segment>` reaches it.

productSetsRouter.get('/edit-check', async (req, res) => {
  const { gymId } = getTenantContext(req);
  const memberId = Number(req.query.member_id);
  if (!Number.isInteger(memberId) || memberId <= 0) return res.status(400).json({ error: 'member_id is required' });
  const blocking = await loadEditLock(gymId, memberId, todayUtc());
  res.json({ editable: blocking.length === 0, blocking });
});

productSetsRouter.get('/', async (req, res) => {
  const { gymId } = getTenantContext(req);
  const memberId = Number(req.query.member_id);
  if (!Number.isInteger(memberId) || memberId <= 0) return res.status(400).json({ error: 'member_id is required' });
  const { rows } = await db.query<any>(
    `SELECT ps.*, ${setCartExpiredSql('ps')} AS stale, ${setCartExpiresAtSql('ps')} AS cart_expires_at
       FROM product_sets ps WHERE ps.gym_id = ? AND ps.owner_member_id = ?
      ORDER BY ps.id DESC`, [gymId, memberId]);
  res.json(rows.map(shape));
});

productSetsRouter.get('/:id', localizeCatalogueNames(), async (req, res) => {
  const { gymId } = getTenantContext(req);
  const set = await loadSet(gymId, req.params.id);
  if (!set) return res.status(404).json({ error: 'ProductSet not found' });
  const assignment = await loadProductSetSimulationAssignment(gymId, Number(set.id));
  // #4881 stage 3: every plan of the version, each from its own snapshot. `configuration` states a
  // plan's values only when the version holds one.
  const plans = (await loadProductSetSimulationAssignments(gymId, Number(set.id)))
    .filter((a) => a.planInstanceKey != null)
    .map((a) => ({
      planInstanceKey: a.planInstanceKey, planName: a.planName,
      membershipFeePrice: a.membershipFeePrice, planBenefits: a.planBenefits,
    }));
  const { rows: events } = await db.query<any>(
    `SELECT id, event_type, amount, billing_date, period_start, period_end, status, schedule_id, purchase_id
       FROM billing_events WHERE gym_id = ? AND product_set_id = ? ORDER BY billing_date, id`,
    [gymId, Number(set.id)]);
  // #3307 — the purchase (#3251's cart) the version belongs to, with its own status, so the Admin
  // Summary can keep showing a cart after Save & Pay in the state the server gives it.
  res.json({ ...shape(set), purchase: purchaseView(set), configuration: assignment, plans, billing_events: events });
});

productSetsRouter.post('/', requireModuleWrite('PAYMENTS'), async (req, res) => {
  const { gymId } = getTenantContext(req);
  const { member_id, membership_plan_id, starts_at, membership_fee_price } = req.body ?? {};
  const memberId = Number(member_id);
  if (!Number.isInteger(memberId) || memberId <= 0) return res.status(400).json({ error: 'member_id is required' });
  if (typeof starts_at !== 'string' || !DATE_RE.test(starts_at)) return res.status(400).json({ error: 'starts_at must be YYYY-MM-DD' });
  const planId = membership_plan_id == null || membership_plan_id === '' ? null : Number(membership_plan_id);
  if (planId !== null && (!Number.isInteger(planId) || planId <= 0)) return res.status(400).json({ error: 'membership_plan_id must be a positive integer' });

  const { rows: memberRows } = await db.query('SELECT id FROM members WHERE id = ? AND gym_id = ? AND deleted_at IS NULL', [memberId, gymId]);
  if (memberRows.length === 0) return res.status(404).json({ error: 'Member not found' });

  let fee: number | null = null;
  let declined: Array<{ section: string; product_id: number }> = [];
  if (planId !== null) {
    const eff = await currentPlanPrice(planId, gymId);
    if (!eff) return res.status(404).json({ error: 'Plan not found' });
    const parsed = membership_fee_price != null && membership_fee_price !== '' ? Number(membership_fee_price) : eff.price;
    if (!Number.isFinite(parsed) || parsed < 0) return res.status(400).json({ error: 'membership_fee_price must be a non-negative number' });
    fee = parsed;
    const resolved = await resolveDeclinedBenefits(gymId, planId, req.body?.declined_benefits);
    if (resolved.error !== undefined) return res.status(400).json({ error: resolved.error });
    declined = resolved.declined ?? [];
  }

  // #956: a Member holds zero or one Membership Plan. A version that carries a
  // plan may not be created for a Member who is already on one — their own
  // legacy assignment, or somebody else's plan that covers them. The one
  // assignment that is *not* a conflict is the one this owner's own Active
  // version projects: a new version of their own chain replaces it by design.
  // No `confirm` exists here — replacing is a new version, never an overwrite.
  // #2125: `on_conflict: 'add'` is the staff answer "keep what they have and add this
  // beside it", so the check stands aside for it; anything else still answers the 409
  // the Add-or-Replace modal is built from.
  if (planId !== null && parseConflictResolution(req.body) === 'add') {
    // #2125 stage 4: this route versions the owner's own chain, so 'add' beside its plan is refused.
    const { rows: ownPlan } = await db.query(
      `SELECT 1 FROM product_sets WHERE gym_id = ? AND owner_member_id = ? AND status = 'active'
          AND membership_plan_id IS NOT NULL LIMIT 1`, [gymId, memberId]);
    if (ownPlan.length > 0) return res.status(409).json(addPlanUnsupportedBody());
  }
  if (planId !== null && parseConflictResolution(req.body) !== 'add') {
    // #4471 stage 10: every assignment the owner's Active version carries, not only its first plan's —
    // the new version replaces the whole set, so no plan of it is somebody else's conflict.
    const { rows: own } = await db.query<{ id: number }>(
      `SELECT a.id FROM product_sets ps JOIN plan_snapshots a ON a.id IN ${productSetCarriedAssignmentsSql('ps')} AND a.gym_id = ps.gym_id
        WHERE ps.gym_id = ? AND ps.owner_member_id = ? AND ps.status = 'active'`, [gymId, memberId]);
    const conflicts = await findLiveAssignmentsForMembers(db, gymId, [memberId],
      { excludeUserMembershipIds: own.map((r) => Number(r.id)) });
    if (conflicts.length > 0) {
      const { rows: planRows } = await db.query<{ name: string }>(
        `SELECT ${planNameSql('mp')} AS name FROM membership_plans mp WHERE mp.id = ? AND mp.gym_id = ?`, [planId, gymId]);
      return res.status(409).json(activePlanConflictBody(conflicts, planRows[0]?.name ?? null));
    }
  }

  // #3599: opening a cart is an edit; a member's unresolved Billing Events never block it.
  // #3846: nor do they block committing it (Save & Pay, activation).

  const out = await db.transaction(async (tx) => {
    const draft = await createDraft(tx, { gymId, ownerMemberId: memberId, membershipPlanId: planId, startsAt: starts_at, actor: actorOf(req) });
    if (draft.kind !== 'created') return draft;
    if (planId !== null) {
      await addPlanSnapshotToProductSet(tx, {
        gymId, productSetId: draft.productSet.id, membershipPlanId: planId,
        membershipFeePrice: fee, startsAt: starts_at, declinedBenefits: declined, origin: 'admin',
      });
    }
    return draft;
  });
  if (out.kind === 'in_flight') {
    return res.status(409).json({ error: 'in_flight', product_set_id: out.productSetId, status: out.status });
  }
  recordAudit(req, { action: 'create', entityType: 'product_set', entityId: out.productSet.id, next: out.productSet });
  const row = await loadSet(gymId, out.productSet.id);
  res.status(201).json(shape(row));
});

/**
 * `member` (#2496 stage 5): the member's own Save & Pay. Only a Draft is
 * committable from the Members App — a version already awaiting payment has a
 * checkout in flight, and a second one would be a second attempt on the same
 * initial event; the member cancels it (`DELETE /me/product-sets/:id`, the
 * #1535 guard) or it returns to Draft by itself (#1991 stage 4). Everything
 * else is the Admin's handler unchanged.
 */
async function saveAndPayHandler(req: any, res: any, opts: { member?: boolean } = {}) {
  const { gymId } = getTenantContext(req);
  // #3312 stage 2: the amount the caller showed is compared, never charged.
  const expected = parseExpectedAmountInput(req.body?.expected_amount);
  if (!expected.ok) return res.status(400).json({ error: expected.error });
  const set = await loadSet(gymId, req.params.id);
  if (!set) return res.status(404).json({ error: 'ProductSet not found' });
  if (set.status === 'in_cart' && Number(set.stale) === 1) return res.status(410).json({ error: 'draft_expired' });
  if (set.status !== 'in_cart' && (opts.member || set.status !== 'pending_payment')) {
    return res.status(409).json({ error: 'not_committable', status: set.status });
  }

  // #2833: a Draft's Promotions hold no snapshot, so the charge is priced from
  // the live Promotion — the very data the confirmation below snapshots.
  // #1521: a version that replaces a running one owes only what is new, dated
  // today — never the plan's first cycle again.
  const { startsAt, charge } = await commitCharge(gymId, set);
  if (charge && isStaleAmount(expected.value, charge.amount)) {
    return res.status(409).json(amountChangedBody(charge.amount));
  }
  if (!charge || charge.amount <= 0) {
    return res.status(409).json({ error: 'nothing_to_pay', message: 'No initial payment is owed; activate the ProductSet instead.' });
  }

  if (set.status === 'in_cart') {
    const moved = await confirmationStage('submit_for_payment', () => db.transaction(async (tx) => {
      // #3312 stage 2: re-price under the set's lock (every Draft writer takes it through
      // `lockDraft()`), so an edit that landed after the read above refuses this checkout instead
      // of being charged at the figure computed before it.
      if (!(await lockSet(tx, gymId, Number(set.id)))) return { kind: 'not_found' as const };
      const fresh = await commitCharge(gymId, set, tx);
      if (!fresh.charge || !sameAmount(fresh.charge.amount, charge.amount)) {
        return { kind: 'amount_changed' as const, amount: fresh.charge?.amount ?? 0 };
      }
      // #4121: a hand-off to the Members App writes no initial event, so the owner's standalone cart
      // purchases this charge includes cannot be joined to one (#2949 stage 5). They become the
      // set's own one-time Products instead (#2746), so they move with it — to Pending Payment now,
      // and onto the initial event the member's Pay writes.
      if (!opts.member) {
        for (const p of fresh.charge.cartPurchases ?? []) {
          if (!(await lockPurchase(tx, gymId, Number(set.owner_member_id), p.id))) return { kind: 'cart_changed' as const };
          await linkPurchaseToSet(tx, gymId, p.id, Number(set.id));
        }
      }
      // The Admin's Draft assignments are a cache of this version (#1325 PR 3e-1), so they move with it
      // (`moveCheckoutAssignments()`, every plan of the cart since #4471 stage 2): left `in_cart`, the
      // Member card's plan rows read In Cart beside a PS status of Pending Payment.
      return submitForPayment(tx, gymId, Number(set.id), null,
        { actor: actorOf(req).name, source: opts.member ? 'member' : 'admin' });
    }));
    if (moved.kind === 'amount_changed') return res.status(409).json(amountChangedBody(moved.amount));
    if (moved.kind !== 'ok') return res.status(409).json({ error: moved.kind });
  }
  if (!opts.member) {
    // #3609 / #4121: staff sending the cart to the Members App only leave it awaiting the member's
    // decision — no Billing Event, no payment request, no provider call. The member's Pay
    // (`POST /me/payment-requests` → `createProductSetCheckout()`) creates the initial event and its
    // first attempt, once.
    recordAudit(req, { action: 'save_and_pay', entityType: 'product_set', entityId: set.id, next: { status: 'pending_payment' } });
    return res.status(201).json({
      product_set_id: Number(set.id), status: 'pending_payment',
      payment_request_id: null, billing_event_id: null, checkout_url: null, amount: charge.amount,
    });
  }
  const { rows: m } = await db.query<{ email: string | null }>('SELECT email FROM members WHERE id = ? AND gym_id = ?', [set.owner_member_id, gymId]);
  const checkout = await createProductSetCheckout({
    gymId, productSetId: Number(set.id), memberId: Number(set.owner_member_id),
    memberEmail: m[0]?.email ?? '', startsAt, charge, actor: actorOf(req).name,
    // #1480: the member paying is the caller, so their own language may decide the page.
    requestLocale: opts.member ? getRequestLocale(req) : null,
  });
  recordAudit(req, {
    action: 'save_and_pay', entityType: 'product_set', entityId: set.id,
    next: { status: 'pending_payment', source: 'members_app' },
  });
  res.status(201).json({
    product_set_id: Number(set.id), status: 'pending_payment',
    payment_request_id: checkout.paymentRequestId, billing_event_id: checkout.billingEventId,
    checkout_url: checkout.checkoutUrl, amount: charge.amount,
  });
}
productSetsRouter.post('/:id/save-and-pay', requireModuleWrite('PAYMENTS'),
  confirmationRoute('save_and_pay', (req, res) => saveAndPayHandler(req, res), 'productSetId'));

/** A refusal thrown to roll its transaction back (`{ kind }`) becomes the 409 it names; anything else goes on. */
function refusalOfError(err: any): { kind: string } | Promise<never> {
  if (!err?.kind) return Promise.reject(err);
  logConvertedError(err, `409 ${err.kind}`);
  return { kind: String(err.kind) };
}

/** The free commit of a Draft that owes nothing today (`member`: #2496 stage 5's audit source). */
async function activateHandler(req: any, res: any, opts: { member?: boolean } = {}) {
  const { gymId } = getTenantContext(req);
  const set = await loadSet(gymId, req.params.id);
  if (!set) return res.status(404).json({ error: 'ProductSet not found' });
  if (set.status !== 'in_cart') return res.status(409).json({ error: 'not_committable', status: set.status });
  if (Number(set.stale) === 1) return res.status(410).json({ error: 'draft_expired' });

  // #1537: the same delta Save & Pay would charge, so a replacement that adds
  // nothing owed activates here instead of being asked for a plan's first cycle.
  const { charge } = await commitCharge(gymId, set);
  if (charge && charge.amount > 0) {
    return res.status(409).json({ error: 'payment_required', amount: charge.amount, message: 'An initial payment is owed; use save-and-pay.' });
  }

  // #3284 stage 4: a cart staff waived down to €0.00 is not a free one — its waived first period is
  // recorded as the initial event (with a `waive` attempt) before activation, so it is never charged.
  if (isWaivedToZero(charge)) {
    const waived = await confirmationStage('commit_waived_initial_payment',
      () => db.transaction((tx) => commitWaivedInitialPayment(tx, { gymId, set, actor: actorOf(req).name })))
      .catch(refusalOfError);
    if (waived.kind === 'amount_changed') return res.status(409).json(amountChangedBody((waived as any).amount));
    if (waived.kind !== 'ok') return res.status(409).json({ error: waived.kind });
    const done = waived as { billingEventId: number; eventsCreated: number };
    recordAudit(req, {
      action: 'activate', entityType: 'product_set', entityId: set.id,
      next: { status: 'active', initial_payment: 'waived', ...(opts.member ? { source: 'members_app' } : {}) },
    });
    return res.json({ product_set_id: Number(set.id), status: 'active', events_created: done.eventsCreated, billing_event_id: done.billingEventId });
  }

  const out = await confirmationStage('activation_transaction',
    () => db.transaction((tx) => activateWithEvents(tx, { gymId, productSetId: Number(set.id), today: todayUtc(), actor: actorOf(req).name })));
  if (out.kind !== 'ok') return res.status(409).json({ error: out.kind });
  recordAudit(req, {
    action: 'activate', entityType: 'product_set', entityId: set.id,
    next: opts.member ? { status: 'active', source: 'members_app' } : { status: 'active' },
  });
  res.json({ product_set_id: Number(set.id), status: 'active', events_created: (out as any).eventsCreated ?? 0 });
}
productSetsRouter.post('/:id/activate', requireModuleWrite('PAYMENTS'),
  confirmationRoute('activate', (req, res) => activateHandler(req, res), 'productSetId'));

/**
 * #1664 — Save & Pay with the method staff chose in the confirmation modal.
 *
 *   members_app  the existing Save & Pay: Pending Payment + a hosted checkout
 *   cash / card  staff-confirmed money: the version, its first event and a
 *                completed `cash` / `card_terminal` attempt commit in ONE
 *                transaction and the version activates; no provider call
 *   monei        the member's stored token is charged for the first event; the
 *                version activates only when the provider SETTLES it
 *
 * Until this call the version is a Draft; a second submission finds it past
 * `draft` under the row lock and is refused, so it cannot pay twice.
 */
productSetsRouter.post('/:id/pay', requireModuleWrite('PAYMENTS'), confirmationRoute('save_and_pay_with_method', async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  try {
    const code = String(req.body?.method ?? '');
    const flow = payFlowFor(code);
    if (!flow) return res.status(400).json({ error: 'unsupported_payment_method' });
    const { rows: cat } = await db.query<{ id: number }>(
      "SELECT id FROM base_payment_methods WHERE code = ? AND status = 'active' AND deleted_at IS NULL", [code]);
    if (!cat[0]) return res.status(409).json({ error: 'payment_method_inactive' });

    if (flow.flow === 'members_app') return saveAndPayHandler(req, res);

    const set = await loadSet(gymId, req.params.id);
    if (!set) return res.status(404).json({ error: 'ProductSet not found' });
    if (set.status === 'in_cart' && Number(set.stale) === 1) return res.status(410).json({ error: 'draft_expired' });
    if (set.status !== 'in_cart') return res.status(409).json({ error: 'not_committable', status: set.status });
    const memberId = Number(set.owner_member_id);

    const { startsAt, charge } = await commitCharge(gymId, set);
    if (!charge || charge.amount <= 0) return res.status(409).json({ error: 'nothing_to_pay' });
    const actor = actorOf(req).name;
    const { rows: ct } = await db.query<{ id: number }>("SELECT id FROM charge_types WHERE code = 'membership_fee' LIMIT 1");
    const chargeTypeId = ct[0]?.id ?? null;

    let token: Awaited<ReturnType<typeof readCardCredentials>> = null;
    if (flow.flow === 'monei') {
      // #4688: read before anything is written.
      try {
        token = await readCardCredentials(db, { gymId, memberId }, 'save-and-pay', req.log);
      } catch (err) {
        if (err instanceof PaymentTokenUnreadable) return res.status(err.status).json({ error: err.code, message: err.message });
        throw err;
      }
      if (!token) return res.status(409).json({ error: 'monei_token_missing', message: 'This member does not have a Monei payment token.' });
    }

    const orderId = `PS-${String(gymId).slice(0, 8)}-${set.id}-${crypto.randomUUID().slice(0, 8)}`;
    const staged = await confirmationStage('confirm_cart', () => db.transaction(async (tx) => {
      const { rows: locked } = await tx.query<{ status: string }>(
        'SELECT status FROM product_sets WHERE id = ? AND gym_id = ? FOR UPDATE', [Number(set.id), gymId]);
      if (locked[0]?.status !== 'in_cart') return { kind: 'not_committable' as const, status: locked[0]?.status };
      const moved = await submitForPayment(tx, gymId, Number(set.id));
      if (moved.kind !== 'ok') return { kind: moved.kind };
      const eventId = await ensureInitialEvent(tx, { gymId, productSetId: Number(set.id), memberId, startsAt, charge, chargeTypeId, actor });
      const { rows: prev } = await tx.query<any>(
        'SELECT id, method, provider_status, provider_ref, status, attempt FROM payment_requests WHERE billing_event_id = ? FOR UPDATE', [eventId]);
      const guard = chargeGuard(prev.map((a: any): EarlierAttempt => ({
        id: Number(a.id), method: a.method, providerStatus: a.provider_status, providerRef: a.provider_ref, status: a.status,
      })));
      if (!guard.allowed) return { kind: 'charge_refused' as const, reason: guard.reason };
      const attempt = prev.reduce((m: number, a: any) => Math.max(m, Number(a.attempt)), 0) + 1;
      const done = flow.flow === 'manual';
      const { insertId } = await tx.query(
        `INSERT INTO payment_requests
           (gym_id, member_id, amount, currency, charge_type_id, billing_event_id, status, provider,
            provider_order, source, attempt, method, created_by, created_at${done ? ', completed_at' : ''})
         VALUES (?, ?, ?, 'EUR', ?, ?, ?, ?, ?, 'manual', ?, ?, ?, UTC_TIMESTAMP()${done ? ', UTC_TIMESTAMP()' : ''})`,
        [gymId, memberId, charge.amount.toFixed(2), chargeTypeId, eventId, done ? 'completed' : 'pending',
          token?.provider ?? 'monei', orderId, attempt, done ? flow.attemptMethod : 'provider', actor]);
      await recordPaymentAttempt(tx, insertId);
      await tx.query('UPDATE product_sets SET payment_request_id = ? WHERE id = ?', [insertId, Number(set.id)]);
      if (done) {
        const activated = await activateWithEvents(tx, { gymId, productSetId: Number(set.id), today: todayUtc(), actor });
        if (activated.kind !== 'ok') throw Object.assign(new Error(activated.kind), { kind: activated.kind });
      }
      return { kind: 'ok' as const, eventId, attemptId: Number(insertId) };
    }), { orderId }).catch(refusalOfError);
    if (staged.kind !== 'ok') return res.status(409).json({ error: staged.kind, ...(staged as any) });
    const { eventId, attemptId } = staged as { eventId: number; attemptId: number };
    noteConfirmation({ billingEventId: eventId, paymentRequestId: attemptId, orderId });

    if (flow.flow === 'manual') {
      // #3511: a payment taken at the desk gets its receipt and simplified invoice.
      ensurePaidEventDocumentsLater(gymId, eventId, req.log);
      recordAudit(req, { action: 'save_and_pay', entityType: 'product_set', entityId: set.id, next: { status: 'active', method: code } });
      return res.status(201).json({ product_set_id: Number(set.id), status: 'active', outcome: 'paid', billing_event_id: eventId, amount: charge.amount });
    }

    // Monei — the provider is called outside any transaction; the attempt row exists first.
    let outcome: 'paid' | 'failed' | 'pending' | 'unknown' = 'unknown';
    let answer: ExecuteRecurringResult | null = null;
    try {
      answer = await confirmationStage('charge_stored_card', async () => getPaymentProvider().executeRecurring({
        orderId, amount: toMinorUnits(charge.amount), currency: 'EUR',
        paymentToken: token!.paymentToken, sequenceId: token!.sequenceId,
        // #3727: the initial event's name (its purchase's, #3287) is MONEI's description.
        description: await paymentDescriptionForEvent(db, gymId, eventId, 'Membership'),
      }));
    } catch (err) {
      // #4126: the provider threw or never answered. The attempt stays pending with no provider
      // status — the charge may have been processed — and the error is recorded for staff.
      await recordProviderCallError({
        gymId, paymentRequestId: attemptId, billingEventId: eventId, orderId, err,
        secrets: [token!.paymentToken, token!.sequenceId], actor, context: 'save-and-pay', log: req.log,
      });
    }
    const result = answer;
    if (result) try {
      // #3289: only the provider's own status is stored; an answer with none is
      // still decided by its success flag.
      const raw = normaliseProviderStatus(result.providerStatus ?? null);
      const cls = classifyProviderStatus(raw ?? (result.success ? 'SUCCEEDED' : 'FAILED'));
      const settled = result.success === true && cls === 'settled';
      const internal = settled ? 'completed' : cls === 'in_flight' ? 'pending' : 'failed';
      const response = providerResponseOf(result);
      await confirmationStage('record_provider_answer', () => db.transaction(async (tx) => {
        await tx.query(
          `UPDATE payment_requests SET status = ?, provider_ref = ?, provider_status = ?, failure_code = ?, failure_message = ?,
                  completed_at = ${internal === 'completed' ? 'UTC_TIMESTAMP()' : 'NULL'}, modified_at = UTC_TIMESTAMP(), modified_by = ?
            WHERE id = ?`,
          [internal, result.providerRef ?? null, raw, response.code, response.message, actor, attemptId]);
        await syncBillingEventStatusesForRequests(tx, [attemptId]);
        if (internal === 'completed') {
          const a = await activateWithEvents(tx, { gymId, productSetId: Number(set.id), today: todayUtc(), actor });
          if (a.kind !== 'ok') throw new Error(a.kind);
        }
      }));
      outcome = internal === 'completed' ? 'paid' : internal === 'pending' ? 'pending' : 'failed';
      if (outcome === 'paid') ensurePaidEventDocumentsLater(gymId, eventId, req.log);
    } catch (err) {
      // The provider answered but recording its answer failed: the attempt stays pending —
      // an unknown outcome the charge guard treats as unresolved. Never reported as paid.
      req.log?.error({ ...failureFields(err, [token!.paymentToken, token!.sequenceId]), paymentRequestId: attemptId, billingEventId: eventId },
        'save-and-pay: recording the provider answer failed');
      outcome = 'unknown';
    }
    recordAudit(req, { action: 'save_and_pay', entityType: 'product_set', entityId: set.id, next: { status: outcome === 'paid' ? 'active' : 'pending_payment', method: code, outcome } });
    res.status(outcome === 'paid' ? 201 : 202).json({
      product_set_id: Number(set.id), status: outcome === 'paid' ? 'active' : 'pending_payment',
      outcome, billing_event_id: eventId, amount: charge.amount,
    });
  } catch (err) { next(err); }
}, 'productSetId'));

/**
 * A first payment taken in cash: recorded as a request of method `cash` (no
 * provider attempt) on the version's initial event, which settles it, and the
 * version is activated in the same transaction. Only a `pending_payment` set —
 * Save & Pay wrote the event — and only once.
 */
productSetsRouter.post('/:id/record-payment', requireModuleWrite('PAYMENTS'), confirmationRoute('record_payment', async (req, res) => {
  const { gymId } = getTenantContext(req);
  const set = await loadSet(gymId, req.params.id);
  if (!set) return res.status(404).json({ error: 'ProductSet not found' });
  if (set.status !== 'pending_payment') return res.status(409).json({ error: 'not_pending_payment', status: set.status });

  const { rows: ct } = await db.query<{ id: number }>("SELECT id FROM charge_types WHERE code = 'membership_fee' LIMIT 1");
  const out = await confirmationStage('record_cash_payment', () => db.transaction(async (tx) => {
    const { rows: ev } = await tx.query<{ id: number; amount: string }>(
      `SELECT be.id, be.amount FROM billing_events be
        WHERE be.gym_id = ? AND be.product_set_id = ? AND be.event_type = 'payment_recorded'
          AND be.cancelled_at IS NULL
          AND NOT EXISTS (SELECT 1 FROM payment_requests pr WHERE pr.billing_event_id = be.id AND pr.status = 'completed')
        ORDER BY be.id DESC LIMIT 1 FOR UPDATE`,
      [gymId, Number(set.id)]);
    if (!ev[0]) return { kind: 'no_open_event' as const };
    const { rows: prev } = await tx.query<{ n: number }>(
      'SELECT COALESCE(MAX(attempt), 0) AS n FROM payment_requests WHERE billing_event_id = ?', [ev[0].id]);
    const { insertId: cashAttemptId } = await tx.query(
      `INSERT INTO payment_requests
         (gym_id, member_id, amount, currency, charge_type_id, billing_event_id, status, provider,
          source, attempt, method, created_by, created_at, completed_at)
       VALUES (?, ?, ?, 'EUR', ?, ?, 'completed', 'monei', 'manual', ?, 'cash', ?, UTC_TIMESTAMP(), UTC_TIMESTAMP())`,
      [gymId, Number(set.owner_member_id), ev[0].amount, ct[0]?.id ?? null, ev[0].id,
        Number(prev[0]?.n ?? 0) + 1, actorOf(req).name]);
    await recordPaymentAttempt(tx, cashAttemptId);
    const activated = await activateWithEvents(tx, { gymId, productSetId: Number(set.id), today: todayUtc(), actor: actorOf(req).name });
    return { kind: activated.kind, billingEventId: Number(ev[0].id) };
  }));
  if (out.kind === 'no_open_event') return res.status(409).json({ error: 'no_open_event' });
  if (out.kind !== 'ok') return res.status(409).json({ error: out.kind });
  // #2648 stage 6: the paid event gets its simplified invoice (best-effort).
  ensurePaidEventDocumentsLater(gymId, out.billingEventId, req.log);
  recordAudit(req, { action: 'record_payment', entityType: 'product_set', entityId: set.id, next: { status: 'active', method: 'cash' } });
  res.json({ product_set_id: Number(set.id), status: 'active', billing_event_id: out.billingEventId });
}, 'productSetId'));

/**
 * Cancels an in-flight version. A Draft is deleted; a Pending Payment checkout
 * returns to Draft (its initial event and attempts removed) only while `canCancelPending()` says every attempt
 * is definitively unsuccessful or none was ever submitted (#1535): a submitted
 * attempt with no provider status is an unknown outcome and a paid one is
 * money received, so both answer `payment_unresolved` and nothing is touched.
 */
async function cancelCheckout(gymId: string, set: any) {
  if (set.status !== 'pending_payment') {
    return db.transaction((tx) => cancelInFlight(tx, gymId, Number(set.id)));
  }
  // #1991 stage 4: a cancelled checkout returns to the Draft it was saved from.
  return db.transaction((tx) => returnPendingToDraft(tx, gymId, Number(set.id)));
}

function cancelFailure(result: { kind: string; status?: string }) {
  if (result.kind === 'unresolved') {
    return { error: 'payment_unresolved', message: 'A payment for this ProductSet is still unresolved.' };
  }
  return { error: result.kind, status: result.status };
}

/**
 * #2747 — cancels a Pending Payment Product Set and keeps it as `cancelled`
 * (`product-set-cancellation.ts`). The provider is asked about any submitted
 * attempt first; a paid set answers `409 payment_settled`, an outcome still
 * unknown `409 payment_unresolved`. Idempotent: a cancelled set answers 200.
 */
async function cancelPendingSet(req: any, res: any, set: any, source: 'admin' | 'member') {
  const { gymId, userId } = getTenantContext(req);
  await reconcileSetPayments(gymId, Number(set.id), logger);
  const out = await db.transaction((tx) => cancelPendingProductSet(tx, gymId, Number(set.id), {
    actor: actorOf(req).name, actorUserId: userId ?? null, source,
  }));
  const failure = cancelPendingResponse(out);
  if (failure) return res.status(failure.status).json(failure.body);
  if (out.kind === 'cancelled') {
    recordAudit(req, { action: 'cancel', entityType: 'product_set', entityId: set.id,
      previous: { status: 'pending_payment' }, next: { status: 'cancelled', ...(source === 'member' ? { source: 'members_app' } : {}) } });
  }
  const fresh = await loadSet(gymId, set.id);
  res.json({ product_set_id: Number(set.id), status: fresh?.status ?? 'cancelled', cancelled_at: fresh?.cancelled_at ?? null });
}

productSetsRouter.post('/:id/cancel', requireModuleWrite('PAYMENTS'), async (req, res, next) => {
  try {
    const { gymId } = getTenantContext(req);
    const set = await loadSet(gymId, req.params.id);
    if (!set) return res.status(404).json({ error: 'ProductSet not found' });
    await cancelPendingSet(req, res, set, 'admin');
  } catch (err) { next(err); }
});

productSetsRouter.delete('/:id', requireModuleWrite('PAYMENTS'), async (req, res) => {
  const { gymId } = getTenantContext(req);
  const set = await loadSet(gymId, req.params.id);
  if (!set) return res.status(404).json({ error: 'ProductSet not found' });
  const result = await cancelCheckout(gymId, set);
  if (result.kind !== 'cancelled') return res.status(409).json(cancelFailure(result));
  recordAudit(req, { action: 'cancel', entityType: 'product_set', entityId: set.id });
  res.status(204).end();
});

/**
 * #1537 — the member's recurring-configuration Draft, created on the first
 * edit and the same row on every later one. Idempotent: no "create draft" step
 * exists, a Pending Payment version answers `409 in_flight` (never a second
 * Draft, never a second charge); unresolved Billing Events never block it (#3599, #3846).
 */
productSetsRouter.post('/draft', requireModuleWrite('PAYMENTS'), async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  const memberId = Number(req.body?.member_id);
  if (!Number.isInteger(memberId) || memberId <= 0) return res.status(400).json({ error: 'member_id is required' });
  try {
    const { rows: memberRows } = await db.query('SELECT id FROM members WHERE id = ? AND gym_id = ? AND deleted_at IS NULL', [memberId, gymId]);
    if (memberRows.length === 0) return res.status(404).json({ error: 'Member not found' });

    // #3599: unresolved Billing Events never block editing the cart.
    const out = await db.transaction((tx) => ensureRecurringDraft(tx, {
      gymId, memberId, actor: actorOf(req), today: todayUtc(), staff: true,
    }));
    if (out.kind === 'in_flight') {
      return res.status(409).json({ error: 'in_flight', product_set_id: out.productSetId, status: out.status });
    }
    if (out.created) {
      recordAudit(req, { action: 'create', entityType: 'product_set', entityId: out.productSetId, next: { auto_draft: true } });
    }
    const row = await loadSet(gymId, out.productSetId);
    res.status(out.created ? 201 : 200).json({ ...shape(row), created: out.created });
  } catch (err) { next(err); }
});

/**
 * #3632 — the plan snapshots and recurring lines (by line id, `source_id`) that the running
 * version links: the set this one was cloned from and the owner's Active set, never the set
 * itself. A cart linking one of them holds it unchanged.
 */
async function carriedOverSnapshots(gymId: string, set: any): Promise<{ plans: Set<number>; lines: Set<number> }> {
  const { rows: running } = await db.query<any>(
    `SELECT id FROM product_sets
      WHERE gym_id = ? AND id <> ? AND (id = ? OR (owner_member_id = ? AND status = 'active'))`,
    [gymId, Number(set.id), set.previous_product_set_id ?? 0, Number(set.owner_member_id)]);
  const ids = running.map((r: any) => Number(r.id));
  const plans = new Set<number>();
  const lines = new Set<number>();
  if (ids.length === 0) return { plans, lines };
  const marks = ids.map(() => '?').join(',');
  const { rows: pRows } = await db.query<any>(
    `SELECT j.plan_snapshot_id FROM product_set_plan_snapshots j
       JOIN product_sets ps ON ps.id = j.product_set_id
      WHERE ps.gym_id = ? AND j.product_set_id IN (${marks})`, [gymId, ...ids]);
  for (const r of pRows) plans.add(Number(r.plan_snapshot_id));
  const { rows: lRows } = await db.query<any>(
    `SELECT s.source_id FROM product_set_periodical_snapshots lnk
       JOIN product_periodical_snapshots s ON s.id = lnk.product_periodical_snapshot_id
      WHERE s.gym_id = ? AND lnk.product_set_id IN (${marks}) AND s.source_id IS NOT NULL`, [gymId, ...ids]);
  for (const r of lRows) lines.add(Number(r.source_id));
  return { plans, lines };
}

/**
 * #1537 — "Review your changes": the differences between the Active version and
 * this Draft, and what committing it asks for today. Read-only — it writes no
 * Billing Event, request or version, and it takes its amount from the very
 * function `save-and-pay` charges from. `amount_due: null` with an `error` means
 * it could not be established reliably and the screen must not offer Confirm.
 */
async function reviewHandler(req: any, res: any, next: any) {
  const { gymId } = getTenantContext(req);
  try {
    const set = await loadSet(gymId, req.params.id);
    if (!set) return res.status(404).json({ error: 'ProductSet not found' });
    if (set.status !== 'in_cart' && set.status !== 'pending_payment') {
      return res.status(409).json({ error: 'not_committable', status: set.status });
    }
    if (set.status === 'in_cart' && Number(set.stale) === 1) return res.status(410).json({ error: 'draft_expired' });

    // One engine assignment per Membership Plan of each version (#2446 stage 4): a
    // version holding several plans lists, prices and diffs every one of them.
    const after = await loadProductSetSimulationAssignments(gymId, Number(set.id));
    const previous = set.previous_product_set_id != null
      ? await loadProductSetSimulationAssignments(gymId, Number(set.previous_product_set_id))
      : [];
    const before = previous.length > 0 ? previous : null;
    if (after.length === 0) return res.status(404).json({ error: 'ProductSet not found' });
    const changes = diffConfigurations(before, after);

    let amountDue: number | null = null;
    let lines: any[] = [];
    let error: string | null = null;
    // #3307 stage 5 — a version awaiting payment states the Initial Payment Save & Pay persisted
    // (its initial Billing Event and lines), never a re-price: its Summary keeps showing what the
    // member is asked to pay.
    const persisted = set.status === 'pending_payment'
      ? await loadPendingInitialPayment(gymId, Number(set.id)) : null;
    if (persisted) {
      amountDue = persisted.amount;
      lines = persisted.lines;
    } else try {
      // #3846: the member's other unresolved Billing Events neither block nor un-price the cart.
      const { charge } = await commitCharge(gymId, set);
      amountDue = charge ? Math.round(charge.amount * 100) / 100 : 0;
      lines = (charge?.lines ?? []).map(chargeLineView);
      if (!Number.isFinite(amountDue) || amountDue < 0) { amountDue = null; error = 'amount_unavailable'; }
    } catch {
      amountDue = null;
      error = 'amount_unavailable';
    }

    const paymentMethods = await loadPaymentMethodOptions(gymId, Number(set.owner_member_id), getRequestLocale(req));
    const netTotal = lines.reduce((n, l) => n + (l.amount_excl_tax ?? l.amount), 0);

    const forecastPrices = (a: SimulationAssignment | null): RecurringFinalPrices | null => {
      if (!a) return null;
      try {
        const sim = computeAssignmentBillingEventSimulation({ assignment: a, dynamicHorizon: true });
        return sim.available ? recurringFinalPrices(sim.dates) : null;
      } catch { return null; }
    };
    // Each item is priced off the forecast of the assignment it belongs to.
    const afterPrices = after.map(forecastPrices);
    const beforePrices = (before ?? []).map(forecastPrices);
    const summary = summaryItems(before, after).map(({ source, ...i }) => {
      const l = lines.find((x) => x.item_name === i.name);
      return {
        ...i,
        promotions: i.promotions.length > 0 ? i.promotions : l?.promotion_name ? [l.promotion_name] : [],
        initial_amount: i.state === 'in_cart' && l ? l.amount : null,
        final_price: itemFinalPrice(i, (i.state === 'cancelling' ? beforePrices : afterPrices)[source] ?? null),
      };
    });

    // #2860 — the Summary's two sections: the commit charge broken down line by
    // line (its total is `amount_due` itself), and what the Draft contracts, for
    // whom and how often, with no amount. The contract is the version's own
    // plans, recurring lines and cart purchases as the member's view reads them.
    const contractView = await loadMemberProductSetView(gymId, {
      id: Number(set.id), status: String(set.status),
      previous_product_set_id: set.previous_product_set_id != null ? Number(set.previous_product_set_id) : null,
    });
    // #2949 stage 6: the owner's standalone one-time purchases the same checkout pays (stage 5)
    // are contracted too — one-time, for the owner unless assigned to a family member.
    const standalone = await cartPurchasesForCharge(db, gymId, Number(set.id));
    const contractPurchases = [
      ...await loadSetPurchases(db, gymId, Number(set.id)),
      ...standalone.map((p) => ({
        product_name: p.product_name, units: null, billing_frequency: null,
        assigned_member_id: p.assigned_member_id, member_id: Number(set.owner_member_id),
      })),
    ];
    const memberIds = [...new Set([
      ...contractView.lines.map((l) => l.assigned_member_id),
      ...contractPurchases.map((p) => p.assigned_member_id ?? p.member_id),
    ].filter((id): id is number => id != null))];
    const memberNames = new Map<number, string | null>();
    if (memberIds.length > 0) {
      const { rows: mRows } = await db.query<any>(
        `SELECT id, name FROM members WHERE gym_id = ? AND id IN (${memberIds.map(() => '?').join(',')})`,
        [gymId, ...memberIds]);
      for (const r of mRows) memberNames.set(Number(r.id), r.name ?? null);
    }

    // #3007 stage 2(b): the plans the owner marked as pending cancellation are part of what this commit
    // does; nothing is charged for them.
    const { rows: cancelling } = await db.query<any>(
      `SELECT pa.anchor_plan_snapshot_id AS user_membership_id, ${planNameSql('mp')} AS plan_name
         FROM plan_snapshots pa LEFT JOIN membership_plans mp ON mp.id = pa.membership_plan_id
        WHERE pa.gym_id = ? AND pa.member_id = ? AND pa.status = 'to_be_canceled' AND pa.anchor_plan_snapshot_id IS NOT NULL
        GROUP BY pa.anchor_plan_snapshot_id, mp.id`,
      [gymId, Number(set.owner_member_id)]);
    const { rows: reactivating } = await db.query<any>(
      `SELECT pa.anchor_plan_snapshot_id AS user_membership_id, ${planNameSql('mp')} AS plan_name
         FROM plan_snapshots pa LEFT JOIN membership_plans mp ON mp.id = pa.membership_plan_id
        WHERE pa.gym_id = ? AND pa.member_id = ? AND pa.status = 'to_be_reactivated' AND pa.anchor_plan_snapshot_id IS NOT NULL
        GROUP BY pa.anchor_plan_snapshot_id, mp.id`,
      [gymId, Number(set.owner_member_id)]);
    // #3358: and the plans it cancels today instead of at their period end.
    const { rows: cancellingNow } = await db.query<any>(
      `SELECT pa.anchor_plan_snapshot_id AS user_membership_id, ${planNameSql('mp')} AS plan_name
         FROM plan_snapshots pa LEFT JOIN membership_plans mp ON mp.id = pa.membership_plan_id
        WHERE pa.gym_id = ? AND pa.member_id = ? AND pa.status = 'to_be_canceled_immediately' AND pa.anchor_plan_snapshot_id IS NOT NULL
        GROUP BY pa.anchor_plan_snapshot_id, mp.id`,
      [gymId, Number(set.owner_member_id)]);
    // #3358 stage 2 — and the recurring Product lines this commit cancels today instead of at their
    // End Date: the Draft's own copy of a line whose end date it brought forward (its source's is
    // later). A plain removal is already a `removed` change of the diff.
    const linesCancellingNow = await loadLinesCancellingNow(gymId, Number(set.id));
    // #3632 — what the running version already holds: the plan snapshots and recurring lines it
    // links are the very ones this cart links when it carries them over unchanged (an edit owns a
    // copy, `ownPlanSnapshot()` / `ownRecurringLine()`), so the Summary leaves them out.
    const carried = await carriedOverSnapshots(gymId, set);
    // #3358 stage 3 — the centers a member loses once the whole Draft commits (warning only).
    const centerWarnings = cancellingNow.length > 0
      ? await centerAccessWarnings(gymId, Number(set.owner_member_id), Number(set.id)) : [];
    res.json({
      center_access_warnings: centerWarnings,
      lines_to_cancel_immediately: linesCancellingNow.map((r: any) => ({ line_id: Number(r.line_id), product_name: r.product_name ?? null })),
      plans_to_cancel_immediately: cancellingNow.map((r: any) => ({ user_membership_id: Number(r.user_membership_id), plan_name: r.plan_name ?? null })),
      plans_to_reactivate: reactivating.map((r: any) => ({ user_membership_id: Number(r.user_membership_id), plan_name: r.plan_name ?? null })),
      plans_to_cancel: cancelling.map((r: any) => ({ user_membership_id: Number(r.user_membership_id), plan_name: r.plan_name ?? null })),
      initial_payment: initialPaymentBreakdown(lines, amountDue),
      contracted_items: contractedItems({
        plans: contractView.plans.map((p) => ({ ...p, unchanged: carried.plans.has(p.plan_snapshot_id) })),
        lines: contractView.lines.map((l) => ({ ...l, unchanged: carried.lines.has(l.id) })),
        purchases: contractPurchases,
      }, memberNames),
      // #3439 — the plans this commit cancels today, each with its included Products nested under it.
      immediate_cancellations: immediateCancellationItems(contractView.plans),
      payment_methods: paymentMethods,
      net_total: Math.round(netTotal * 100) / 100,
      tax_total: amountDue != null ? Math.round((amountDue - netTotal) * 100) / 100 : null,
      product_set_id: Number(set.id),
      status: String(set.status),
      has_previous: set.previous_product_set_id != null,
      changes,
      // The engine's own initial-charge line (matched by item name) gives a draft item its
      // discount and the amount asked today; the recurring final price is the item's
      // first ordinary charge in its own version's forecast (#2446 stage 3). Nothing
      // is priced here.
      summary_items: summary,
      financial_summary: financialSummary(summary, lines, amountDue),
      amount_due: amountDue,
      payment_required: amountDue != null && amountDue > 0,
      immediate_lines: lines,
      currency: 'EUR',
      error,
    });
  } catch (err) { next(err); }
}
productSetsRouter.get('/:id/review', localizeCatalogueNames(), reviewHandler);

/**
 * #3358 stage 2 — the recurring Product lines a cart cancels today instead of at their End Date: the
 * Draft's own copy of a line whose end date it brought forward (its source's is later). The review
 * lists them and, since #3487, the member's cart read counts them as changes.
 */
async function loadLinesCancellingNow(gymId: string, productSetId: number): Promise<any[]> {
  const { rows } = await db.query<any>(
    `SELECT s.product_name AS product_name, s.source_id AS line_id
       FROM product_set_periodical_snapshots lnk
       JOIN product_periodical_snapshots s ON s.id = lnk.product_periodical_snapshot_id
       JOIN product_periodical_snapshots src ON src.id = s.copied_from_periodical_snapshot_id
      WHERE lnk.product_set_id = ? AND s.gym_id = ?
        AND s.ends_at IS NOT NULL AND src.ends_at IS NOT NULL AND s.ends_at < src.ends_at`,
    [productSetId, gymId]);
  return rows;
}


// #3284 stage 2 — staff waive / revert one Initial Payment line of an In Cart set (Admin only: the
// Members App's `/me/product-sets` router has no such route).
productSetsRouter.post('/:id/initial-payment/waive', requireModuleWrite('PAYMENTS'),
  (req, res, next) => initialPaymentChoiceHandler(req, res, next, 'waive', true));
productSetsRouter.post('/:id/initial-payment/revert-waive', requireModuleWrite('PAYMENTS'),
  (req, res, next) => initialPaymentChoiceHandler(req, res, next, 'waive', false));
// #4696 — staff choose to collect now a line that starts in the future, or undo it.
productSetsRouter.post('/:id/initial-payment/prepay', requireModuleWrite('PAYMENTS'),
  (req, res, next) => initialPaymentChoiceHandler(req, res, next, 'prepay', true));
productSetsRouter.post('/:id/initial-payment/revert-prepay', requireModuleWrite('PAYMENTS'),
  (req, res, next) => initialPaymentChoiceHandler(req, res, next, 'prepay', false));

productSetsRouter.use('/:id', productSetDraftRouter);

/** The member's own versions — never named by the request (#1036). */
export const meProductSetsRouter = Router();
meProductSetsRouter.get('/', async (req, res) => {
  const ctx = getTenantContext(req);
  let memberId: number;
  try { memberId = await resolveMemberId(ctx.gymId, ctx); } catch { return res.json([]); }
  // #4309 stage 2: a family Viewer also reads the Family Owner's committed versions.
  const viewOwnerId = await familyViewOwnerId(db, ctx.gymId, memberId);
  const { rows } = await db.query<any>(
    `SELECT ps.*, ${setCartExpiredSql('ps')} AS stale, ${setCartExpiresAtSql('ps')} AS cart_expires_at
       FROM product_sets ps
      WHERE ps.gym_id = ?
        AND (ps.owner_member_id = ?
             OR ps.owner_member_id = ?
             OR ps.owner_member_id IN (
                  SELECT ps2.owner_member_id FROM plan_snapshot_beneficiaries b
                    JOIN product_set_plan_snapshots j2 ON j2.plan_snapshot_id = b.plan_snapshot_id
                    JOIN product_sets ps2 ON ps2.id = j2.product_set_id
                   WHERE b.gym_id = ? AND b.member_id = ?))
      ORDER BY ps.id DESC`,
    [ctx.gymId, memberId, viewOwnerId ?? 0, ctx.gymId, memberId]);
  // #2663: `own` says whose version a row is, so the Members App prefers the
  // member's own version over a family version they are only covered by.
  res.json(rows.filter((r) => r.status !== 'in_cart' || Number(r.owner_member_id) === memberId)
    .map((r) => ({ ...shape(r), own: Number(r.owner_member_id) === memberId })));
});

/**
 * #1535 — the member cancels their own unpaid checkout. The member is the
 * session's (never named by the request) and must own the version; the same
 * guard as the Admin's decides, so a payment whose outcome is unknown or that
 * settled is never discarded (`409 payment_unresolved`).
 */
/**
 * #3309 — the member cancels the payment of their own Pending Payment Product Set
 * (never another member's: 404). The attempt is cancelled and the purchase goes
 * back to In Cart (`returnCancelledCheckoutToCart()`), so the member can pay again;
 * the same provider read-back and guard as #2747 come first. Idempotent: a set
 * already back in the cart answers 200 with nothing changed.
 */
meProductSetsRouter.post('/:id/cancel', async (req, res, next) => {
  try {
    const owned = await ownedSet(req, res);
    if (!owned) return;
    const { gymId } = getTenantContext(req);
    const setId = Number(owned.set.id);
    await reconcileSetPayments(gymId, setId, logger);
    const out = await db.transaction((tx) => returnCancelledCheckoutToCart(tx, gymId, setId, { actor: actorOf(req).name }));
    if (out.kind === 'returned' || out.kind === 'already_in_cart') {
      if (out.kind === 'returned') {
        recordAudit(req, { action: 'cancel_payment', entityType: 'product_set', entityId: setId,
          previous: { status: 'pending_payment' }, next: { status: 'in_cart', source: 'members_app' } });
      }
      return res.json({ product_set_id: setId, status: 'in_cart' });
    }
    const failure = cancelPendingResponse(out.kind === 'not_found' ? { kind: 'not_found' } : out)!;
    res.status(failure.status).json(failure.body);
  } catch (err) { next(err); }
});

meProductSetsRouter.delete('/:id', async (req, res) => {
  const ctx = getTenantContext(req);
  let memberId: number;
  try { memberId = await resolveMemberId(ctx.gymId, ctx); } catch { return res.status(404).json({ error: 'ProductSet not found' }); }
  const set = await loadSet(ctx.gymId, req.params.id);
  if (!set || Number(set.owner_member_id) !== memberId) return res.status(404).json({ error: 'ProductSet not found' });
  if (awaitsStaffSetup(set)) return refuseStaffDraft(res);
  const result = await cancelCheckout(ctx.gymId, set);
  if (result.kind !== 'cancelled') return res.status(409).json(cancelFailure(result));
  recordAudit(req, { action: 'cancel', entityType: 'product_set', entityId: set.id });
  res.status(204).end();
});



/**
 * #2496 stage 1 — the member's own Draft Product Set, built through the very
 * writers the Admin uses. The member is the session's, never the request's, and
 * a version that is not their own Draft is a 404. The member-facing surface is
 * deliberately narrower than the Admin's: only Products the member may be
 * shown (`memberProductCatalogueSql()`), a quantity, and nothing that names a
 * price, a fee, a discount or another member.
 */
async function ownedSet(req: any, res: any): Promise<{ memberId: number; set: any } | null> {
  const ctx = getTenantContext(req);
  let memberId: number;
  try { memberId = await resolveMemberId(ctx.gymId, ctx); } catch { res.status(404).json({ error: 'ProductSet not found' }); return null; }
  const set = await loadSet(ctx.gymId, req.params.id);
  if (!set || Number(set.owner_member_id) !== memberId) { res.status(404).json({ error: 'ProductSet not found' }); return null; }
  return { memberId, set };
}

/** #2895: the answer to a member's write on a Draft staff are still setting up. */
function refuseStaffDraft(res: any) {
  res.status(409).json({
    error: AWAITING_STAFF_SETUP,
    message: 'Your gym is still preparing this change. It can be paid here once the gym makes it available.',
  });
}

/**
 * #2895 — `ownedSet()` for a write: a Draft staff created by assigning a plan
 * (`awaitsStaffSetup()`) is the member's to read, never to pay, discard or
 * change, so every write refuses it with `409 awaiting_staff_setup`.
 */
async function writableOwnedSet(req: any, res: any): Promise<{ memberId: number; set: any } | null> {
  const owned = await ownedSet(req, res);
  if (!owned) return null;
  if (awaitsStaffSetup(owned.set)) { refuseStaffDraft(res); return null; }
  return owned;
}

meProductSetsRouter.post('/draft', async (req, res, next) => {
  const ctx = getTenantContext(req);
  try {
    let memberId: number;
    try { memberId = await resolveMemberId(ctx.gymId, ctx); } catch { return res.status(404).json({ error: 'Member not found' }); }
    // #2770: only the Family Owner starts a Draft to add Plans or Products to.
    if (await refuseUnlessMayAdd(res, ctx.gymId, memberId)) return;
    // #3305: a cart staff are still preparing is not opened for the member to add to.
    if (await refuseIfStaffPreparesCart(res, ctx.gymId, memberId)) return;
    const out = await db.transaction((tx) => ensureRecurringDraft(tx, {
      gymId: ctx.gymId, memberId, actor: actorOf(req), today: todayUtc(),
    }));
    if (out.kind === 'in_flight') {
      // #2895: a Draft staff are still setting up is not a change awaiting the member's payment.
      const inFlight = await loadSet(ctx.gymId, out.productSetId);
      if (inFlight && awaitsStaffSetup(inFlight)) return refuseStaffDraft(res);
      return res.status(409).json({ error: 'in_flight', product_set_id: out.productSetId, status: out.status });
    }
    if (out.created) {
      recordAudit(req, { action: 'create', entityType: 'product_set', entityId: out.productSetId, next: { auto_draft: true, source: 'members_app' } });
    }
    const row = await loadSet(ctx.gymId, out.productSetId);
    res.status(out.created ? 201 : 200).json({ ...shape(row), created: out.created });
  } catch (err) { next(err); }
});

/**
 * #2496 stage 2 — the member's own version, read from its frozen line
 * snapshots: each Product line with its picture and description, its frozen
 * figures and its applied Promotions, what the Draft added, inherited or
 * removed, and the Draft's server-side countdown. Read-only; never named by
 * the request.
 */
meProductSetsRouter.get('/:id', localizeCatalogueNames(), async (req, res, next) => {
  try {
    const owned = await readableSet(req, res);
    if (!owned) return;
    const { gymId } = getTenantContext(req);
    // #4712: each plan and Product with the latest payment made for it, when the caller may read it.
    const view = await withLastPayments(gymId, owned.memberId, await loadMemberProductSetView(gymId, {
      id: Number(owned.set.id), status: String(owned.set.status),
      previous_product_set_id: owned.set.previous_product_set_id != null ? Number(owned.set.previous_product_set_id) : null,
    }, { memberId: owned.memberId, ownerMemberId: Number(owned.set.owner_member_id), familyViewer: owned.familyViewer }));
    // #2746: the one-time Products in the cart, and what the cart holds, for the owner only.
    const isOwner = Number(owned.set.owner_member_id) === owned.memberId;
    const purchaseRows = isOwner ? (await loadSetPurchases(db, gymId, Number(owned.set.id))).map(({ snapshot_id, snapshot_table, member_id, validity_days, ...p }) => p) : [];
    // #3154: each one-time Product's applied Promotions (its own frozen applications), with their
    // descriptions, so the cart can show them beside the Product and open their detail modal.
    const purchasePromotions = await loadAppliedPromotionLists(gymId, purchaseRows.map((p) => p.id));
    await withPromotionDescriptions(gymId, [...purchasePromotions.values()]);
    const purchases = purchaseRows.map((p) => ({ ...p, promotions: purchasePromotions.get(p.id) ?? [] }));
    // #2746 stage 3: a version awaiting payment says what the cart's Pay charges —
    // the initial event Save & Pay wrote, never a figure re-priced for the read.
    // #4121: a version staff handed to the Members App has no initial event until the member's Pay,
    // so its figure is the one that Pay charges (`commitCharge()`, the commit's own pricing).
    const pending_amount = isOwner && owned.set.status === 'pending_payment'
      ? (await loadPendingInitialAmount(gymId, Number(owned.set.id))
        ?? (await commitCharge(gymId, owned.set)).charge?.amount ?? null)
      : null;
    // #2949 stage 6: the owner's standalone one-time purchases this version's checkout pays or
    // is paying (stage 5) — linked to no Product Set, so outside `purchases` and `cart`.
    const cart_purchases = isOwner && (owned.set.status === 'in_cart' || owned.set.status === 'pending_payment')
      ? (await cartPurchasesForCharge(db, gymId, Number(owned.set.id))).map((p) => ({
        id: p.id, product_id: p.product_id, product_name: p.product_name, product_type: p.product_type,
        amount: p.amount, list_price: p.list_price, currency: p.currency, assigned_member_id: p.assigned_member_id,
      }))
      : [];
    res.json({
      ...shape(owned.set), ...view, purchases,
      // #3487: what the cart adds, and what else it changes (plans it cancels or reactivates, lines it
      // removes or cancels today) — a cart holding only changes is still the member's active cart.
      cart: {
        ...cartCounts({ plans: view.plans, lines: view.lines, purchases }),
        changes: isOwner ? cartChangeCount({
          status: String(owned.set.status), plans: view.plans, removed_lines: view.removed_lines,
          lines_cancelling_now: owned.set.status === 'in_cart' || owned.set.status === 'pending_payment'
            ? (await loadLinesCancellingNow(gymId, Number(owned.set.id))).length : 0,
        }) : 0,
      },
      pending_amount,
      cart_purchases,
      // #2895: a Draft staff are still setting up — readable, not payable or editable here.
      awaiting_staff_setup: awaitsStaffSetup(owned.set),
    });
  } catch (err) { next(err); }
});

/**
 * #2746 stage 3 — the amount a Pending Payment version is being paid for: its
 * latest live initial `payment_recorded` event (the figure every attempt on it,
 * the member's Pay now included, charges). `null` when it has none.
 */
async function loadPendingInitialAmount(gymId: string, productSetId: number): Promise<number | null> {
  const { rows } = await db.query<{ amount: string | number }>(
    `SELECT be.amount FROM billing_events be
      WHERE be.gym_id = ? AND be.product_set_id = ? AND be.event_type = 'payment_recorded'
        AND be.cancelled_at IS NULL
      ORDER BY be.id DESC LIMIT 1`,
    [gymId, productSetId]);
  return rows[0] ? Number(rows[0].amount) : null;
}

/**
 * #2663 — the read of `GET /me/product-sets/:id` also answers a covered family
 * member for a committed version (never a Draft, which stays the owner's, as
 * `GET /me/product-sets` already lists it), so *My Plans* and *My Products* can
 * show a beneficiary the family's version. It reads only: every write keeps
 * `ownedSet()`, and the view itself narrows what a non-owner sees.
 */
async function readableSet(req: any, res: any): Promise<{ memberId: number; set: any; familyViewer?: boolean } | null> {
  const ctx = getTenantContext(req);
  let memberId: number;
  try { memberId = await resolveMemberId(ctx.gymId, ctx); } catch { res.status(404).json({ error: 'ProductSet not found' }); return null; }
  const set = await loadSet(ctx.gymId, req.params.id);
  if (!set) { res.status(404).json({ error: 'ProductSet not found' }); return null; }
  if (Number(set.owner_member_id) === memberId) return { memberId, set };
  if (set.status !== 'in_cart') {
    const { rows } = await db.query<any>(
      `SELECT 1 FROM product_set_plan_snapshots j
         JOIN plan_snapshot_beneficiaries b ON b.plan_snapshot_id = j.plan_snapshot_id
        WHERE j.product_set_id = ? AND b.gym_id = ? AND b.member_id = ? LIMIT 1`,
      [Number(set.id), ctx.gymId, memberId]);
    if (rows.length > 0) return { memberId, set };
    // #4309 stage 2: a family Viewer reads every committed version of their Family Owner, whole
    // (every plan and line), as the owner reads it — the route still answers no cart or amount.
    if (set.status !== 'pending_payment'
        && (await familyViewOwnerId(db, ctx.gymId, memberId)) === Number(set.owner_member_id)) {
      return { memberId, set, familyViewer: true };
    }
  }
  res.status(404).json({ error: 'ProductSet not found' });
  return null;
}

meProductSetsRouter.get('/:id/review', localizeCatalogueNames(), async (req, res, next) => {
  if (!(await ownedSet(req, res))) return;
  return reviewHandler(req, res, next);
});

/**
 * #2496 stage 5 — the member commits their own Draft: the Admin's Save & Pay
 * (Pending Payment, the initial Billing Event with its lines, one hosted
 * checkout) or, when nothing is owed today, the Admin's free activation. Same
 * handlers, same `commitCharge()` figure the review showed; the member is the
 * session's and must own the Draft, and the body names nothing.
 */
meProductSetsRouter.post('/:id/save-and-pay', savedMethodChoiceOfCaller, confirmationRoute('member_save_and_pay', async (req, res, next) => {
  try {
    if (!(await writableOwnedSet(req, res))) return;
    return await saveAndPayHandler(req, res, { member: true });
  } catch (err) { next(err); }
}, 'productSetId'));

meProductSetsRouter.post('/:id/activate', confirmationRoute('member_activate', async (req, res, next) => {
  try {
    if (!(await writableOwnedSet(req, res))) return;
    return await activateHandler(req, res, { member: true });
  } catch (err) { next(err); }
}, 'productSetId'));

meProductSetsRouter.get('/:id/billing-event-simulation', async (req, res, next) => {
  if (!(await ownedSet(req, res))) return;
  return simulationHandler(req, res, next);
});

meProductSetsRouter.post('/:id/services', async (req, res, next) => {
  const owned = await writableOwnedSet(req, res);
  if (!owned) return;
  if (await refuseUnlessMayAdd(res, getTenantContext(req).gymId, owned.memberId)) return;
  const { gymId } = getTenantContext(req);
  const productId = Number(req.body?.product_id);
  if (!Number.isInteger(productId) || productId <= 0) return res.status(400).json({ error: 'product_id must be a positive integer' });
  const { rows } = await db.query(
    `SELECT p.id FROM products p WHERE p.id = ? AND p.gym_id = ? AND ${memberProductCatalogueSql('p')}`,
    [productId, gymId, ...memberProductCatalogueParams()]);
  if (rows.length === 0) return res.status(404).json({ error: 'Product not found' });
  // Only a Product and a quantity: a start date is the Draft's own.
  const body = { product_id: productId, quantity: req.body?.quantity };
  // #2496 stage 3: "recurring" is the Product's billing frequency, the staff
  // purchase's own rule and the catalogue's `addable_to_draft`, so a Sessions
  // package billed monthly is a recurring line here too.
  return editDraft(req, res, 'update', (tx, d) => addService(tx, d, body, { recurringByFrequency: true }), next, { add_service: body, source: 'members_app' });
});

meProductSetsRouter.put('/:id/services/:serviceId', async (req, res, next) => {
  if (!(await writableOwnedSet(req, res))) return;
  return editDraft(req, res, 'update', (tx, d) => setServiceQuantity(tx, d, Number(req.params.serviceId), req.body?.quantity), next,
    { service_quantity: { service: Number(req.params.serviceId), quantity: req.body?.quantity }, source: 'members_app' });
});

meProductSetsRouter.delete('/:id/services/:serviceId', async (req, res, next) => {
  if (!(await writableOwnedSet(req, res))) return;
  return editDraft(req, res, 'update', (tx, d) => removeService(tx, d, Number(req.params.serviceId)), next,
    { remove_service: Number(req.params.serviceId), source: 'members_app' });
});

/**
 * #2496 stage 4 — Add Plan on the member's shared Draft: the member's first
 * Membership Plan joins the Draft their Products are on, so the selection is one
 * purchase. Judged by the very checks the immediate plan purchase runs
 * (`judgeMemberPlanChoice()`); written by `addMemberPlanToDraft()` under the
 * Draft's lock. The body names a plan, its Promotions and its declined optional
 * benefits — never a price, a fee or another member.
 */
meProductSetsRouter.post('/:id/plans', async (req, res, next) => {
  const owned = await writableOwnedSet(req, res);
  if (!owned) return;
  if (await refuseUnlessMayAdd(res, getTenantContext(req).gymId, owned.memberId)) return;
  const { gymId } = getTenantContext(req);
  const planId = Number(req.body?.membership_plan_id);
  if (!Number.isInteger(planId) || planId <= 0) return res.status(400).json({ error: 'membership_plan_id must be a positive integer' });
  const promotionIds = parseIds(req.body?.promotion_ids);
  if (promotionIds === null) return res.status(400).json({ error: 'promotion_ids must be an array of positive integers' });
  try {
    const choice = await judgeMemberPlanChoice(gymId, owned.memberId, planId, promotionIds, req.body?.declined_benefits);
    if ('error' in choice) return res.status(choice.status).json(choice.body);
    const picked = await judgeMemberBeneficiaries(gymId, owned.memberId, planId, req.body?.beneficiary_member_ids);
    if ('status' in picked) return res.status(picked.status).json(picked.body);
    const actor = actorOf(req)?.name ?? null;
    return editDraft(req, res, 'update', (tx, d) => addMemberPlanToDraft(tx, d, {
      membershipPlanId: planId, beneficiaryIds: picked.ids,
      membershipFeePrice: choice.eff.plan_price_id != null ? choice.eff.price : null,
      declinedBenefits: choice.declinedResult.declined,
      promotionIds, actor, startsAt: choice.startsAt,
      confirmRequiredProducts: req.body?.confirm_required_products === true,
    }), next, { add_plan: planId, promotion_ids: promotionIds, declined_benefits: choice.declinedResult.declined, source: 'members_app' });
  } catch (err) { next(err); }
});

meProductSetsRouter.delete('/:id/plans/:planSnapshotId', async (req, res, next) => {
  if (!(await writableOwnedSet(req, res))) return;
  const snapshotId = Number(req.params.planSnapshotId);
  if (!Number.isInteger(snapshotId) || snapshotId <= 0) return res.status(404).json({ error: 'not_found' });
  return editDraft(req, res, 'update', (tx, d) => removeMemberPlanFromDraft(tx, d, snapshotId), next,
    { remove_plan: snapshotId, source: 'members_app' });
});


/**
 * #2746 stage 1 — a one-time Product (a Sessions package included) joins the member's own Draft:
 * written as a `draft` purchase by the very path a staff draft takes (`resolveDraftPurchase()`:
 * the member catalogue, One per Member, the family assignee, every Promotion re-resolved and
 * priced by `priceProductPurchase()`), then linked to the Draft (`set-purchases.ts`) under its
 * lock. Nothing is charged: the Draft's own Save & Pay charges it. The body names a Product, its
 * Promotions and who it is for — never a price or a discount.
 */
meProductSetsRouter.post('/:id/purchases', async (req, res, next) => {
  const owned = await writableOwnedSet(req, res);
  if (!owned) return;
  if (await refuseUnlessMayAdd(res, getTenantContext(req).gymId, owned.memberId)) return;
  const { gymId } = getTenantContext(req);
  const body = req.body ?? {};
  const productId = Number(body.product_id);
  if (!Number.isInteger(productId) || productId <= 0) return res.status(400).json({ error: 'product_id must be a positive integer' });
  if (namesDirectAdjustment(body)) {
    return res.status(403).json({ error: 'direct_discount_not_allowed', message: 'A direct discount can only be applied by an Admin' });
  }
  const promotionIds = body.promotion_ids == null ? [] : parseIds(body.promotion_ids);
  if (promotionIds === null) return res.status(400).json({ error: 'promotion_ids must be an array of positive integers' });
  // #3020 stage 5: how many (a Sessions Product: packages), 1 when absent.
  const quantity = parsePurchaseQuantity(body.quantity);
  if (quantity == null) return res.status(400).json({ error: 'quantity must be a whole number from 1 to 99' });
  try {
    const { rows: m } = await db.query<{ name: string; email: string; billing_frequency: string | null }>(
      `SELECT m.name, m.email, p.billing_frequency FROM members m
         LEFT JOIN products p ON p.id = ? AND p.gym_id = m.gym_id
        WHERE m.gym_id = ? AND m.id = ?`, [productId, gymId, owned.memberId]);
    if (!m[0]) return res.status(404).json({ error: 'Member not found' });
    // A recurring Product is a line of the Draft (`POST …/services`), never a one-time purchase.
    if (isDraftAddable({ billing_frequency: m[0].billing_frequency })) {
      return res.status(400).json({ error: 'recurring_product', message: 'A recurring Product is added through /services' });
    }
    if ((await loadSetPurchases(db, gymId, Number(owned.set.id))).some((p) => p.product_id === productId)) {
      return res.status(409).json({ error: 'already_in_cart', message: 'This Product is already in the cart' });
    }
    const input = {
      gymId, memberId: owned.memberId, memberName: m[0].name, memberEmail: m[0].email, productId,
      promotionIds, assignedMemberInput: body.assigned_member_id, quantity,
    };
    const resolved = await resolveDraftPurchase(input);
    return editDraft(req, res, 'update', async (tx, d) => {
      const purchaseId = await writeDraftPurchase(tx, input, resolved);
      await linkPurchaseToSet(tx, gymId, purchaseId, Number(d.id));
      await refreshSetCart(tx, gymId, Number(d.id));
      return { ok: true as const, purchase_id: purchaseId, amount: resolved.snapshot.amount, currency: resolved.snapshot.currency };
    }, next, { add_purchase: productId, promotion_ids: promotionIds, source: 'members_app' });
  } catch (err: any) {
    if (err instanceof PurchaseRefused) {
      const { status, ...out } = purchaseBlockResponse(err.block);
      return res.status(status).json(out);
    }
    if (err instanceof PricingRefused) {
      const { status, ...out } = pricingRefusalResponse(err.refusal);
      return res.status(status).json(out);
    }
    if (err instanceof PromotionRefused) {
      return res.status(409).json({ error: 'promotion_not_applicable', message: 'This promotion is no longer available for this product' });
    }
    if (err instanceof AssigneeRefused) return res.status(400).json({ error: err.code, message: err.message });
    if (err?.status) return res.status(err.status).json({ error: err.message });
    next(err);
  }
});

/** #2746 stage 1 — removes one one-time Product from the member's Draft, leaving every other item. */
meProductSetsRouter.delete('/:id/purchases/:purchaseId', async (req, res, next) => {
  if (!(await writableOwnedSet(req, res))) return;
  const { gymId } = getTenantContext(req);
  const purchaseId = Number(req.params.purchaseId);
  if (!Number.isInteger(purchaseId) || purchaseId <= 0) return res.status(404).json({ error: 'not_found' });
  return editDraft(req, res, 'update', async (tx, d) => {
    if (!(await removeSetPurchase(tx, gymId, Number(d.id), purchaseId))) {
      throw Object.assign(new Error('not_found'), { status: 404 });
    }
    await refreshSetCart(tx, gymId, Number(d.id));
    return { ok: true as const, removed_purchase: purchaseId };
  }, next, { remove_purchase: purchaseId, source: 'members_app' });
});
