import { MAX_COVERED_CYCLES } from './product-set-configuration';
import { deleteProductApplication } from './product-promotion-writer';
import { ensurePlanPromotionRequiredLines } from './plan-promotion-required-lines';
import { refreshSetCart } from './purchases';
import { Router, Response } from 'express';
import { nameSimulatedEvents } from './billing-event-name';
import { syncPlanSnapshot } from './plan-snapshot-sync';
import { PlanNotNamedError, planSnapshotSharedSql } from './plan-snapshot-lines';
import { db } from '../infra/db';
import { refuseWhilePurchasePending } from './pending-purchase-guard';
import { getTenantContext, requireModuleWrite } from '../infra/tenantContext';
import { recordAudit } from '../infra/audit';
import { computeAssignmentBillingEventSimulation, sharedCycleHorizon } from '../domain/assignmentBillingEventSimulation';
import { advanceBillingDate } from '../domain/billingDate';
import { versionLinesEndAt, type SimulationAssignment } from '../domain/billingSimulation';
import { emptyBillingEventSimulation } from '../domain/billingEventSimulation';
import { composeDraftSimulation, toBillingEventLine, type DraftSimulationInput } from '../domain/draftBillingSimulation';
import { commitCharge } from './product-set-checkout';
import { ProductBenefitCategory } from '../domain/productClassification';
import { resolveRequestActor } from '../domain/auditActor';
import { currentPlanPrice, planAssignabilityError } from './user-memberships';
import { judgeMemberBeneficiaries } from './member-plan-beneficiaries';
import { resolveDeclinedBenefits } from './declined-plan-benefits';
import { loadOptionalPlanOffers } from './optional-plan-offers';
import { applyPromotionToProductSet, validatePromotionSelection } from './membership-promotions';
import { type CoveredDate, loadPendingReactivationAssignments, loadProductSetSimulationAssignments } from './plan-snapshot-assignments';
import { pendingCancellationEndDates } from './plan-pending-cancellation';
import { loadPlanSnapshotConfiguration } from './assigned-plan-snapshot';
import { mergeBillingEventForecasts } from './me-billing-forecast';
import { loadSetPurchases } from './set-purchases';
import { cartPurchasesForCharge } from './cart-checkout';
import { IN_CART_PURCHASE_STATUS, PENDING_PURCHASE_STATUS } from '../domain/memberProductPurchase';
import {
  DraftRefusal, LockedDraft, addCoveredMember, addService, isRefusal, loadBenefitSection, lockDraft,
  addStaffPlanToDraft, namedPlanTarget, removeStaffPlanFromDraft, requestedPlan,
  removeCoveredMember, removeService, cancelServiceImmediately, setBillingDuration, setServiceQuantity, setFeeBenefit, setNegotiatedFee, writeBenefitSection,
} from './product-set-draft';

/**
 * #1325 PR 4 — the Draft's configuration API, mounted under `/product-sets/:id`.
 *
 *   GET    /benefits/:category            a section as frozen
 *   PUT    /benefits/:category            replace-all, `{ items: [{ product_id, quantity }] }`
 *   PUT    /billing-duration              Free / Paid / Bonus / Pre-paid periods, auto renew
 *   PUT    /fee                           a negotiated Membership Fee (reason required)
 *   PUT    /fee-benefit                   the Personal Membership Fee Benefit
 *   POST   /services, PUT /services/:serviceId (quantity), DELETE /services/:serviceId
 *   POST   /services/:serviceId/cancel-immediately   end a line cancelling at period end today (#3358)
 *   POST   /promotions, DELETE /promotions/:applicationId
 *   POST   /members, DELETE /members/:memberId
 *   POST   /plans, DELETE /plans/:planSnapshotId        a further plan of the cart (#2966)
 *   GET/PUT /plans/:planSnapshotId/benefits/:category, PUT …/billing-duration, …/fee, …/fee-benefit
 *                                  one plan's configuration, by its snapshot id (#2966 stage 9)
 *   GET    /plans/:planSnapshotId           that plan's whole configuration, for its editor (#2966 stage 10)
 *   GET    /billing-event-simulation      the Billing Event Forecast of the Draft
 *
 * Every write locks the Draft, refuses a committed or expired one, refreshes its
 * two-hour expiry and is audited against the `product_set`. A committed version
 * is never edited: a change is a new version.
 */

export const productSetDraftRouter = Router({ mergeParams: true });

const CATEGORIES: ProductBenefitCategory[] = ['session', 'oneoff', 'periodical'];

function refuse(res: Response, r: DraftRefusal) {
  switch (r.kind) {
    case 'not_found': return res.status(404).json({ error: 'not_found' });
    case 'not_a_draft': return res.status(409).json({ error: 'not_a_draft', status: r.status, message: 'Only a Draft can be edited; a committed version is changed through a new version.' });
    case 'expired': return res.status(410).json({ error: 'draft_expired' });
    case 'invalid': return res.status(400).json({ error: r.message });
    case 'conflict': return res.status(r.status ?? 409).json({ error: r.error, message: r.message });
  }
}

const isRef = (o: any): o is DraftRefusal => o != null && typeof o.kind === 'string' && !('ok' in o);

/** The plan snapshot a set-level request names (`plan_snapshot_id`), absent when it names none; a bad id is a 404. */
const namedPlan = (raw: unknown): number | undefined => (raw == null || raw === '' ? undefined : Number(raw));

/** Runs `fn` on the locked Draft in one transaction and answers uniformly. */
export async function edit(req: any, res: Response, action: string,
  fn: (tx: any, draft: LockedDraft) => Promise<{ ok: true; [k: string]: unknown } | DraftRefusal>,
  next: (err: unknown) => void, detail?: Record<string, unknown>) {
  const { gymId } = getTenantContext(req);
  const id = Number((req.params as any).id);
  if (!Number.isInteger(id) || id <= 0) return res.status(404).json({ error: 'not_found' });
  try {
    const out = await db.transaction(async (tx) => {
      const draft = await lockDraft(tx, gymId, id);
      if (isRefusal(draft)) return draft;
      const result = await fn(tx, draft);
      if (isRef(result)) throw Object.assign(new Error('refused'), { refusal: result });
      await syncPlanSnapshot(tx, gymId, id);
      return result;
    }).catch((err) => {
      if (err?.refusal) return err.refusal as DraftRefusal;
      throw err;
    });
    if (isRef(out)) return refuse(res, out);
    recordAudit(req, { action, entityType: 'product_set', entityId: id, next: detail ?? out });
    return res.json({ product_set_id: id, ...out });
  } catch (err: any) {
    if (err?.status && err.body) return res.status(err.status).json(err.body);
    if (err?.body) return res.status(err.status).json(err.body);
    if (err?.status) return res.status(err.status).json({ error: err.message });
    return next(err);
  }
}

productSetDraftRouter.get('/benefits/:category', async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  const category = req.params.category as ProductBenefitCategory;
  if (!CATEGORIES.includes(category)) return res.status(404).json({ error: 'unknown section' });
  try {
    const { rows } = await db.query('SELECT id FROM product_sets WHERE id = ? AND gym_id = ?', [Number((req.params as any).id), gymId]);
    if (!rows[0]) return res.status(404).json({ error: 'not_found' });
    res.json(await loadBenefitSection(gymId, Number((req.params as any).id), category));
  } catch (err) {
    // #4881 stage 2: a set holding several plans has no section of its own; the plan is named.
    if (err instanceof PlanNotNamedError) return res.status(err.status).json(err.body);
    next(err);
  }
});

productSetDraftRouter.put('/benefits/:category', requireModuleWrite('PAYMENTS'), (req, res, next) => {
  const category = req.params.category as ProductBenefitCategory;
  if (!CATEGORIES.includes(category)) return res.status(404).json({ error: 'unknown section' });
  return edit(req, res, 'update', async (tx, draft) => {
    const r = await writeBenefitSection(tx, draft, category, req.body?.items);
    return isRef(r) ? r : { ok: true as const, section: category };
  }, next, { [`${category}_benefits`]: req.body?.items });
});

productSetDraftRouter.put('/billing-duration', requireModuleWrite('PAYMENTS'), (req, res, next) =>
  edit(req, res, 'update', (tx, d) => setBillingDuration(tx, d, req.body), next, { billing_duration: req.body }));

productSetDraftRouter.put('/fee', requireModuleWrite('PAYMENTS'), (req, res, next) =>
  edit(req, res, 'update', (tx, d) => setNegotiatedFee(tx, d, req.body), next, { negotiated_fee: req.body }));

productSetDraftRouter.put('/fee-benefit', requireModuleWrite('PAYMENTS'), (req, res, next) =>
  edit(req, res, 'update', (tx, d) => setFeeBenefit(tx, d, req.body), next, { personal_fee_benefit: req.body }));

productSetDraftRouter.post('/services', requireModuleWrite('PAYMENTS'), (req, res, next) =>
  edit(req, res, 'update', (tx, d) => addService(tx, d, req.body), next, { add_service: req.body }));

productSetDraftRouter.delete('/services/:serviceId', requireModuleWrite('PAYMENTS'), (req, res, next) =>
  edit(req, res, 'update', (tx, d) => removeService(tx, d, Number(req.params.serviceId)), next,
    { remove_service: Number(req.params.serviceId) }));

// #3358 stage 2 — Cancel Immediately: the Draft's copy of a line cancelling at its period end ends today.
productSetDraftRouter.post('/services/:serviceId/cancel-immediately', requireModuleWrite('PAYMENTS'), (req, res, next) =>
  edit(req, res, 'update', (tx, d) => cancelServiceImmediately(tx, d, Number(req.params.serviceId)), next,
    { cancel_service_immediately: Number(req.params.serviceId) }));

productSetDraftRouter.put('/services/:serviceId', requireModuleWrite('PAYMENTS'), (req, res, next) =>
  edit(req, res, 'update', (tx, d) => setServiceQuantity(tx, d, Number(req.params.serviceId), req.body?.quantity), next,
    { service_quantity: { service: Number(req.params.serviceId), quantity: req.body?.quantity } }));

productSetDraftRouter.post('/members', requireModuleWrite('PAYMENTS'), (req, res, next) =>
  edit(req, res, 'update', (tx, d) => addCoveredMember(tx, d, Number(req.body?.member_id), { planSnapshotId: namedPlan(req.body?.plan_snapshot_id) }), next,
    { add_member: req.body?.member_id }));

productSetDraftRouter.delete('/members/:memberId', requireModuleWrite('PAYMENTS'), (req, res, next) =>
  edit(req, res, 'update', (tx, d) => removeCoveredMember(tx, d, Number(req.params.memberId), { planSnapshotId: namedPlan(req.query.plan_snapshot_id) }), next,
    { remove_member: Number(req.params.memberId) }));

/**
 * #2966 stage 2 — staff adds a Membership Plan to the member's in-cart ProductSet. The plan is a
 * plan snapshot of the set (addressed by its snapshot id), never a competing version and never an
 * assignment of its own; everything already on the Draft is preserved. Body: `membership_plan_id`,
 * optional `starts_at` (default the Draft's), `membership_fee_price`, `declined_benefits`,
 * `owner_is_beneficiary`, and since stage 6 `beneficiary_member_ids` (which then decides whether the
 * owner is one), and since stage 7 `promotion_ids`, judged against the added plan and applied onto its
 * own plan snapshot as Draft references (confirmed with the others at Save & Pay).
 */
productSetDraftRouter.post('/plans', requireModuleWrite('PAYMENTS'), async (req, res, next) => {
  try {
    const { gymId } = getTenantContext(req);
    const planId = Number(req.body?.membership_plan_id);
    if (!Number.isInteger(planId) || planId <= 0) return res.status(400).json({ error: 'membership_plan_id must be a positive integer' });
    if (req.body?.owner_is_beneficiary !== undefined && typeof req.body.owner_is_beneficiary !== 'boolean') {
      return res.status(400).json({ error: 'owner_is_beneficiary must be a boolean' });
    }
    const planError = await planAssignabilityError(gymId, planId, 'staff');
    if (planError) return res.status(planError.status).json({ error: planError.error });
    const promotionIds = req.body?.promotion_ids ?? [];
    if (!Array.isArray(promotionIds) || promotionIds.some((id: unknown) => !Number.isInteger(Number(id)) || Number(id) <= 0)) {
      return res.status(400).json({ error: 'promotion_ids must be an array of positive integers' });
    }
    const { rows } = await db.query<any>('SELECT starts_at, owner_member_id FROM product_sets WHERE id = ? AND gym_id = ?', [Number(req.params.id), gymId]);
    if (!rows[0]) return res.status(404).json({ error: 'not_found' });
    // #3355 stage 1: no plan joins a cart while the owner's previous purchase awaits payment.
    if (await refuseWhilePurchasePending(db, gymId, Number(rows[0].owner_member_id), res)) return;
    // #2966 stage 6: the beneficiaries staff picked, judged by the assignment's own rule against the
    // cart owner's family; absent keeps the pre-stage-6 behaviour (`owner_is_beneficiary`).
    const judged = await judgeMemberBeneficiaries(gymId, Number(rows[0].owner_member_id), planId, req.body?.beneficiary_member_ids);
    if ('status' in judged) return res.status(judged.status).json(judged.body);
    // #2966 stage 7: the Promotions staff picked are judged against the added plan, by the rule the
    // assignment uses, and applied onto its own plan snapshot (references, confirmed at Save & Pay).
    const selectionError = promotionIds.length > 0
      ? await validatePromotionSelection(gymId, planId, promotionIds.map(Number), Number(rows[0].owner_member_id))
      : null;
    if (selectionError) return res.status(selectionError.status ?? 400).json({ error: selectionError.error });
    const draftStart = rows[0].starts_at instanceof Date ? rows[0].starts_at.toISOString().slice(0, 10) : String(rows[0].starts_at).slice(0, 10);
    const startsAt = req.body?.starts_at ? String(req.body.starts_at).slice(0, 10) : draftStart;
    const eff = await currentPlanPrice(planId, gymId);
    if (!eff) return res.status(404).json({ error: 'Plan not found' });
    const declined = await resolveDeclinedBenefits(gymId, planId, req.body?.declined_benefits);
    if (declined.error !== undefined) return res.status(400).json({ error: declined.error });
    const feeGiven = req.body?.membership_fee_price != null && req.body.membership_fee_price !== '';
    const fee = feeGiven ? Number(req.body.membership_fee_price) : (eff.plan_price_id != null ? eff.price : null);
    if (feeGiven && (!Number.isFinite(fee) || (fee as number) < 0)) return res.status(400).json({ error: 'membership_fee_price must be a non-negative number' });
    const actor = resolveRequestActor(getTenantContext(req));
    return edit(req, res, 'update', async (tx, d) => {
      const added = await addStaffPlanToDraft(tx, d, {
        membershipPlanId: planId, membershipFeePrice: fee, startsAt,
        ownerIsBeneficiary: req.body?.owner_is_beneficiary !== false, declinedBenefits: declined.declined, actor,
        beneficiaryIds: judged.ids,
      });
      if (!('ok' in added)) return added;
      // #3651: the chosen Promotions' mandatory Products the added plan does not include are added
      // to its snapshot once staff confirmed them; unconfirmed, the 409 rolls the whole add back.
      await ensurePlanPromotionRequiredLines(tx, {
        gymId, planSnapshotId: added.plan_snapshot_id, promotionIds: [...new Set(promotionIds.map(Number))] as number[],
        confirmed: req.body?.confirm_required_products === true,
      });
      // A refusal throws with its own status and rolls the whole add back: the plan is never added
      // without what staff picked.
      for (const promotionId of promotionIds.map(Number)) {
        await applyPromotionToProductSet(tx, gymId, actor, d.id, promotionId, { planSnapshotId: added.plan_snapshot_id });
      }
      return added;
    }, next, { add_plan: planId, promotion_ids: promotionIds.map(Number) });
  } catch (err) { next(err); }
});

productSetDraftRouter.delete('/plans/:planSnapshotId', requireModuleWrite('PAYMENTS'), (req, res, next) => {
  const snapshotId = Number(req.params.planSnapshotId);
  if (!Number.isInteger(snapshotId) || snapshotId <= 0) return res.status(404).json({ error: 'not_found' });
  return edit(req, res, 'update', (tx, d) => removeStaffPlanFromDraft(tx, d, snapshotId), next, { remove_plan: snapshotId });
});

/*
 * #2966 stage 9 — the configuration of one plan of the cart, addressed by its plan snapshot id
 * (the owner's contract: the set id names the cart, the snapshot id the plan within it). The same
 * writers and the same contract as the set-level routes above, which edit the set's only plan and answer
 * `409 plan_required` when it holds several (#4881 stage 2);
 * a plan shared with or inherited from a running version answers `409 plan_not_editable`, and one
 * the set does not hold `404`.
 */
const snapshotParam = (req: any): number => Number(req.params.planSnapshotId);

/*
 * #2966 stage 10 — one plan of the cart as its Admin editor reads it: the configuration in the
 * Assigned Plan snapshot's shape (`loadPlanSnapshotConfiguration()`), and whether the routes below
 * would take an edit of it: the set is still in the cart and the plan is the set's own (the same
 * `namedPlanTarget()` the writers ask, unlocked here because nothing is written).
 */
productSetDraftRouter.get('/plans/:planSnapshotId', async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  const setId = Number((req.params as any).id);
  const snapshotId = snapshotParam(req);
  if (!Number.isInteger(setId) || setId <= 0 || !Number.isInteger(snapshotId) || snapshotId <= 0) {
    return res.status(404).json({ error: 'not_found' });
  }
  try {
    const { rows } = await db.query<{ status: string }>(
      'SELECT status FROM product_sets WHERE id = ? AND gym_id = ?', [setId, gymId]);
    if (!rows[0]) return res.status(404).json({ error: 'not_found' });
    const target = await namedPlanTarget(db as any, { id: setId, gym_id: gymId } as LockedDraft, snapshotId);
    if (isRef(target) && target.kind === 'not_found') return res.status(404).json({ error: 'not_found' });
    const snapshot = await loadPlanSnapshotConfiguration(gymId, snapshotId);
    const editable = rows[0].status === 'in_cart' && !isRef(target);
    // #4158: the plan's Optional Products the cart's copy does not hold, drawn with their toggle off.
    const { rows: planRows } = await db.query<{ membership_plan_id: number | null }>(
      'SELECT membership_plan_id FROM plan_snapshots WHERE id = ? AND gym_id = ?', [snapshotId, gymId]);
    res.json({
      product_set_id: setId,
      plan_snapshot_id: snapshotId,
      editable,
      snapshot: {
        ...snapshot,
        optional_offers: await loadOptionalPlanOffers(gymId, planRows[0]?.membership_plan_id, snapshot, editable),
      },
    });
  } catch (err) { next(err); }
});

productSetDraftRouter.get('/plans/:planSnapshotId/benefits/:category', async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  const category = req.params.category as ProductBenefitCategory;
  if (!CATEGORIES.includes(category)) return res.status(404).json({ error: 'unknown section' });
  const snapshotId = snapshotParam(req);
  if (!Number.isInteger(snapshotId) || snapshotId <= 0) return res.status(404).json({ error: 'not_found' });
  try {
    const rows = await loadBenefitSection(gymId, Number((req.params as any).id), category, snapshotId);
    if (rows == null) return res.status(404).json({ error: 'not_found' });
    res.json(rows);
  } catch (err) { next(err); }
});

productSetDraftRouter.put('/plans/:planSnapshotId/benefits/:category', requireModuleWrite('PAYMENTS'), (req, res, next) => {
  const category = req.params.category as ProductBenefitCategory;
  if (!CATEGORIES.includes(category)) return res.status(404).json({ error: 'unknown section' });
  const planSnapshotId = snapshotParam(req);
  return edit(req, res, 'update', async (tx, draft) => {
    const r = await writeBenefitSection(tx, draft, category, req.body?.items, { planSnapshotId });
    return isRef(r) ? r : { ok: true as const, section: category, plan_snapshot_id: planSnapshotId };
  }, next, { plan_snapshot_id: planSnapshotId, [`${category}_benefits`]: req.body?.items });
});

productSetDraftRouter.put('/plans/:planSnapshotId/billing-duration', requireModuleWrite('PAYMENTS'), (req, res, next) => {
  const planSnapshotId = snapshotParam(req);
  return edit(req, res, 'update', (tx, d) => setBillingDuration(tx, d, req.body, { planSnapshotId }), next,
    { plan_snapshot_id: planSnapshotId, billing_duration: req.body });
});

productSetDraftRouter.put('/plans/:planSnapshotId/fee', requireModuleWrite('PAYMENTS'), (req, res, next) => {
  const planSnapshotId = snapshotParam(req);
  return edit(req, res, 'update', (tx, d) => setNegotiatedFee(tx, d, req.body, { planSnapshotId }), next,
    { plan_snapshot_id: planSnapshotId, negotiated_fee: req.body });
});

productSetDraftRouter.put('/plans/:planSnapshotId/fee-benefit', requireModuleWrite('PAYMENTS'), (req, res, next) => {
  const planSnapshotId = snapshotParam(req);
  return edit(req, res, 'update', (tx, d) => setFeeBenefit(tx, d, req.body, { planSnapshotId }), next,
    { plan_snapshot_id: planSnapshotId, personal_fee_benefit: req.body });
});

productSetDraftRouter.post('/promotions', requireModuleWrite('PAYMENTS'), (req, res, next) => {
  const { gymId } = getTenantContext(req);
  const promotionId = Number(req.body?.promotion_id);
  if (!Number.isInteger(promotionId) || promotionId <= 0) return res.status(400).json({ error: 'promotion_id must be a positive integer' });
  return edit(req, res, 'update', async (tx, draft) => {
    // #4881 stage 2: judged against, and applied onto, the plan the request names (else the set's only one).
    const planSnapshotId = await requestedPlan(tx, draft, namedPlan(req.body?.plan_snapshot_id));
    if (isRef(planSnapshotId)) return planSnapshotId;
    const { rows: plan } = await tx.query('SELECT membership_plan_id FROM plan_snapshots WHERE id = ? AND gym_id = ?', [planSnapshotId, gymId]);
    if (planSnapshotId == null || plan[0]?.membership_plan_id == null) return { kind: 'invalid' as const, message: 'A ProductSet without a Membership Plan takes no Promotion' };
    const selectionError = await validatePromotionSelection(gymId, Number(plan[0].membership_plan_id), [promotionId], draft.owner_member_id);
    if (selectionError) return { kind: 'invalid' as const, message: selectionError.error };
    try {
      const applied = await applyPromotionToProductSet(tx, gymId, resolveRequestActor(getTenantContext(req)), draft.id, promotionId, { planSnapshotId });
      await refreshSetCart(tx, gymId, draft.id);
      return { ok: true as const, application_id: applied.application_id };
    } catch (err: any) {
      if (err?.status) return { kind: 'invalid' as const, message: err.message };
      throw err;
    }
  }, next, { apply_promotion: promotionId });
});

productSetDraftRouter.delete('/promotions/:applicationId', requireModuleWrite('PAYMENTS'), (req, res, next) =>
  edit(req, res, 'update', async (tx, draft) => {
    // A Draft has charged nothing, so removing an application deletes it (and
    // its grant snapshots, by the FK) — there is no history to preserve yet.
    // #3026 stage 3d-3c: a Product application is its line's Product snapshot row.
    const onLine = await deleteProductApplication(tx, draft.gym_id, draft.id, Number(req.params.applicationId));
    // #3026 stage 3d-1: a Plan application's id is its plan snapshot row's, so it names its plan by itself
    // (#4881 stage 2): any plan the Draft holds as its own. One another version links is never written.
    if (!onLine) {
      const { rowCount: onSnapshot } = await tx.query(
        `DELETE pps FROM plan_promotion_snapshots pps
           JOIN product_set_plan_snapshots j ON j.plan_snapshot_id = pps.plan_snapshot_id AND j.entitlement_only = 0
          WHERE pps.id = ? AND pps.gym_id = ? AND j.product_set_id = ?
            AND NOT ${planSnapshotSharedSql('pps.plan_snapshot_id', 'j.product_set_id')}`,
        [Number(req.params.applicationId), draft.gym_id, draft.id]);
      if (onSnapshot === 0) return { kind: 'not_found' as const };
    }
    await refreshSetCart(tx, draft.gym_id, draft.id);
    return { ok: true as const };
  }, next, { remove_promotion: Number(req.params.applicationId) }));

/**
 * A forecast without the dates whose period already holds an obligation (#3114 stage 3, #3507);
 * nothing is re-priced.
 *
 * The commit persists the rolling window (`materialiseScheduledEvents()`): the next
 * `MAX_COVERED_CYCLES` positive billing dates from today whose event is `scheduled` (#4920). A date
 * whose period is still scheduled uses up its slot; one held in any other status (the period paid
 * today, on a billing date) does not, and the forecast lists only the dates of that window it generates.
 */
export function withoutCoveredDates<T extends {
  dates: Array<{ date: string; total: number; lines?: ReadonlyArray<{ proration?: unknown }> }>; total: number;
}>(
  sim: T, coveredDates: readonly CoveredDate[], cycles: number = MAX_COVERED_CYCLES,
): T {
  if (coveredDates.length === 0) return sim;
  const covered = new Set(coveredDates.map((c) => c.date));
  const held = new Set(coveredDates.filter((c) => !c.scheduled).map((c) => c.date));
  // A prorated first stretch (every line prorated) is a stub, never a cycle of the schedule: like
  // `selectGlobalWindow()` it holds no slot of the window, so a plan that started between two
  // schedule dates still forecasts the two regular dates the commit generates.
  const isStub = (d: T['dates'][number]) => (d.lines?.length ?? 0) > 0 && d.lines!.every((l) => l.proration);
  const windowDates = sim.dates.filter((d) => d.total > 0 && !isStub(d) && !held.has(d.date)).map((d) => d.date).sort().slice(0, cycles);
  const window = new Set(windowDates);
  const last = windowDates[windowDates.length - 1];
  const dates = sim.dates.filter((d) => !covered.has(d.date)
    && (isStub(d) || (d.total > 0 ? window.has(d.date) : last != null && d.date <= last)));
  return { ...sim, dates, total: Math.round(dates.reduce((n, d) => n + d.total, 0) * 100) / 100 };
}

/**
 * The forecast of one Product Set version, from today: every Membership Plan of the
 * version through the engine on its own, merged by date. `null` when the version has
 * no plan or recurring line to project. Shared by the version's own simulation and
 * the Member card's Payments History and Forecast (#3311).
 */
export async function productSetForecast(gymId: string, id: number) {
  // #2899: every Membership Plan of the version, each through the engine on its own and merged
  // by date — the loader `planScheduledEvents()` persists from, so a Draft that adds a plan beside
  // a running one forecasts both rather than whichever plan the one-plan loader happened to read.
  const loaded = await loadProductSetSimulationAssignments(gymId, id);
  if (loaded.length === 0) return null;
  // #3725: a plan the owner marked `to_be_canceled` in this uncommitted cart bills only through the
  // end date the commit will give it (`pendingCancellationEndDates()`, the one cancellation rule the
  // commit and the #3302 preview use); the committed version keeps billing it open-ended.
  const cancelEnds = await pendingCancellationEndsForForecast(gymId, id);
  const ending = loaded.map((a) => {
    const endsOn = a.planInstanceKey != null ? cancelEnds.get(Number(a.planInstanceKey)) : undefined;
    return endsOn == null ? a : { ...a, endsAt: a.endsAt != null && a.endsAt < endsOn ? a.endsAt : endsOn };
  });
  // #4881 stage 3: the version's recurring lines stop with its last plan, so cancelling one of several
  // plans never takes them off the forecast, whichever plan it is.
  const servicesEndAt = versionLinesEndAt(ending.map((a) => a.endsAt));
  const assignments = ending.map((a) => (a.servicesEndAt === undefined ? a : { ...a, servicesEndAt }));
  // #3030: one shared horizon — two complete cycles of the plan with the longest cycle.
  // #3114 stage 3: a plan the owner marked `to_be_reactivated` bills again once the cart is
  // committed — open-ended, on its own schedule — on every period the commit will generate: the
  // periods that already hold an obligation are never generated again (#3507).
  const reactivating = await loadPendingReactivationAssignments(gymId, id);
  const sharedHorizonUntil = sharedCycleHorizon([...assignments, ...reactivating.map((r) => r.assignment)]);
  // #4920: a future period held in another status gives its slot to a later date, which the commit
  // generates: the plan is projected a whole window past the last one (`withoutCoveredDates()` caps it).
  const today = new Date().toISOString().slice(0, 10);
  const horizonFor = (a: SimulationAssignment, coveredDates: readonly CoveredDate[]): string | null => {
    const lastHeld = coveredDates.filter((c) => !c.scheduled && c.date >= today).map((c) => c.date).sort().at(-1);
    if (lastHeld == null || a.recurringInterval == null || a.recurringUnit == null) return sharedHorizonUntil;
    const past = advanceBillingDate(lastHeld, MAX_COVERED_CYCLES * a.recurringInterval, a.recurringUnit);
    return sharedHorizonUntil != null && sharedHorizonUntil > past ? sharedHorizonUntil : past;
  };
  return mergeBillingEventForecasts([
    ...assignments.map((assignment) =>
      computeAssignmentBillingEventSimulation({ assignment, dynamicHorizon: true, sharedHorizonUntil })),
    ...reactivating.map(({ assignment, coveredDates }) => withoutCoveredDates(
      computeAssignmentBillingEventSimulation({
        assignment, dynamicHorizon: true, sharedHorizonUntil: horizonFor(assignment, coveredDates),
      }), coveredDates)),
  ]);
}

/** #3725 — the end dates of this uncommitted cart's pending cancellations, keyed by assignment (anchor) id. */
async function pendingCancellationEndsForForecast(gymId: string, id: number): Promise<Map<number, string>> {
  const { rows } = await db.query<any>('SELECT status FROM product_sets WHERE id = ? AND gym_id = ?', [id, gymId]);
  const status = rows[0]?.status;
  if (status !== 'in_cart' && status !== 'pending_payment') return new Map();
  return pendingCancellationEndDates(db as any, { gymId, productSetId: id, today: new Date().toISOString().slice(0, 10) });
}

export async function simulationHandler(req: any, res: any, next: any) {
  const { gymId } = getTenantContext(req);
  try {
    const id = Number((req.params as any).id);
    const base = await productSetForecast(gymId, id);
    if (!base) return res.status(404).json({ error: 'not_found' });

    // #1867 stage 2 — the Draft's complete schedule: the initial payment (what
    // committing asks for today, the figure Save & Pay charges) and the member's
    // one-offs still to be paid. Only an uncommitted version has either.
    const { rows } = await db.query<any>(
      `SELECT id, status, owner_member_id, previous_product_set_id, starts_at
         FROM product_sets WHERE id = ? AND gym_id = ?`, [id, gymId]);
    const set = rows[0];
    if (!set || (set.status !== 'in_cart' && set.status !== 'pending_payment')) return res.json(await nameSimulatedEvents(db, gymId, base));

    let initial: DraftSimulationInput['initial'] = null;
    try {
      const { startsAt, charge } = await commitCharge(gymId, set);
      if (charge && charge.simulationLines.length > 0) {
        initial = {
          date: charge.billingDate ?? startsAt, lines: charge.simulationLines.map(toBillingEventLine),
          coveredDates: charge.coveredDates, futureSettled: charge.futureSettled,
        };
      }
    } catch { initial = null; }

    // #3031: only what the current cart carries — this Draft's own purchases and the owner's standalone
    // In Cart ones (`cartPurchasesForCharge()`, the Summary's and Save & Pay's rule), never every
    // draft / pending purchase of the member. When the initial payment was computed it already holds
    // each of them exactly once (`commitCharge()`), so they are listed separately only as a fallback.
    const oneOffs: Array<{ product_id: number | null; name: string; amount: number; list_price: number | null }> = [];
    if (!initial) {
      const cart = [
        ...(await loadSetPurchases(db, gymId, id)).filter((p) => p.status === IN_CART_PURCHASE_STATUS || p.status === PENDING_PURCHASE_STATUS),
        ...(await cartPurchasesForCharge(db, gymId, id)),
      ];
      const seen = new Set<number>();
      for (const p of cart) {
        if (seen.has(p.id)) continue;
        seen.add(p.id);
        oneOffs.push({ product_id: p.product_id, name: p.product_name, amount: Number(p.amount), list_price: p.list_price });
      }
    }

    res.json(await nameSimulatedEvents(db, gymId, composeDraftSimulation({ base, initial, oneOffs, today: new Date().toISOString().slice(0, 10) })));
  } catch (err) { next(err); }
}
productSetDraftRouter.get('/billing-event-simulation', simulationHandler);

export { emptyBillingEventSimulation };
