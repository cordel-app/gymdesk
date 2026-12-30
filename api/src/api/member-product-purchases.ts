// #1521 stage 2 — a staff member buying a Product *for* a member, from the
// Members → Products tab.
//
//   GET  /members/:memberId/product-purchases/catalogue
//   POST /members/:memberId/product-purchases/quote
//   POST /members/:memberId/product-purchases
//
// It adds no rule of its own: the catalogue is the gym's active Products
// (`staffProductCatalogueSql()`), the Promotions are the member path's loader,
// the price is `priceProductPurchase()`, a one-time Product goes through
// `startProductPurchase()` and a recurring one becomes a Draft ProductSet
// (`startRecurringPurchaseDraft()`) that only Save & Pay activates.
//
// Two rules are this router's: the **direct discount is the Admin's alone**
// (a gym `admin` or the platform superadmin acting as one — never another
// role, whatever its Members write access), and every answer is re-resolved
// server-side from the Product's id, so the UI is never the enforcement.

import { localizeCatalogueNames } from './catalogue-names';
import { confirmationRoute } from '../infra/cartConfirmation';
import { lockPurchase, updatePurchase } from './purchase-writer';
import { closeDelivery, closeDeliveryOnCancel, loadDeliveryHistory, openDeliveryRemaining, recordDelivery } from './merchandise-deliveries';
import { expireCarts } from './cart-expiry';
import { MEMBER_PURCHASE_SNAPSHOTS_SQL, memberPurchaseSnapshotParams } from './purchase-snapshots';
import { Router } from 'express';
import { attachProductTranslations } from './product-translations';
import { currentRequestLocale } from '../infra/requestChannel';
import { BASE_LOCALE } from '../infra/locale';
import { db } from '../infra/db';
import { refuseWhilePurchasePending } from './pending-purchase-guard';
import { getTenantContext, requireModuleWrite } from '../infra/tenantContext';
import { recordAudit } from '../infra/audit';
import { resolveRequestActor } from '../domain/auditActor';
import {
  PRODUCT_COLUMNS,
  PricingRefused,
  PromotionRefused,
  PurchaseRefused,
  grossPrice,
  deletePurchaseDraft,
  replacePurchaseDraft,
  saveProductPurchaseDraft,
  startProductPurchase,
} from './me-products';
import { loadAppliedPromotionLists, loadPromotionOffersDetailed } from './member-product-promotions';
import { loadMissingMandatoryProducts } from './promotion-required-products';
import { lineApplications } from './product-promotion-writer';
import { shapeMemberProduct, staffProductCatalogueSql } from '../domain/memberProductCatalogue';
import { isRecurringFrequency } from '../domain/productClassification';
import {
  priceProductPurchase,
  pricingRefusalResponse,
  vatPortion,
} from '../domain/productPurchasePricing';
import { purchaseBlockResponse, parsePurchaseQuantity, parseRecurringStartDate } from '../domain/memberProductPurchase';
import { editRecurringPurchaseLine, ensureRecurringDraft, startRecurringPurchaseDraft, BillingFrequencyDiffers } from './recurring-purchase-draft';
import { cancelServiceImmediately, isRefusal, lockDraft, removeService } from './product-set-draft';
import { DateTime } from 'luxon';
import { endDateOnCancel } from '../domain/productValidity';
import { resolveTimeZone } from '../domain/homeDashboard';
import { recurringLineCancellationEnd } from './cancellation-entitlement';
import { AssigneeRefused, loadEligibleAssignees, resolveAssignedMember } from './product-assignee';
import {
  parseDirectAdjustmentInput, sameDirectAdjustment, toDirectAdjustment, type DirectAdjustment,
} from '../domain/lineDirectAdjustment';
import { CartCheckoutRefused, cartChargeLine, cartTotal, deleteStandaloneCartPurchases, loadCartPurchases, startCartCheckout } from './cart-checkout';
import { chargeLineView, contractedItems, initialPaymentBreakdown } from '../domain/checkoutSummary';
import { purchaseView } from '../domain/purchaseView';
import { getRequestLocale } from '../infra/locale';
import { resolvePayerFor } from './payer-resolution';
import { loadPaymentMethodOptions } from './payment-method-options';

export const memberProductPurchasesRouter = Router({ mergeParams: true });

const todayUtc = () => new Date().toISOString().slice(0, 10);

function memberIdOf(req: any): number {
  return parseInt(String(req.params.memberId), 10);
}

async function loadMember(gymId: string, memberId: number) {
  if (!Number.isInteger(memberId) || memberId <= 0) return null;
  const { rows } = await db.query<{ id: number; name: string; email: string | null }>(
    'SELECT id, name, email FROM members WHERE id = ? AND gym_id = ? AND deleted_at IS NULL',
    [memberId, gymId],
  );
  return rows[0] ?? null;
}

/**
 * #4339 — the request's Direct Adjustment, judged against what the line already stores (`stored`,
 * `null` for a new line): not mentioned keeps it, an explicit none clears it, anything invalid is a
 * 400. Only an Admin (Gym Manager) may *change* it (`403 direct_discount_not_allowed`), so another
 * role may still save a quantity on a line an Admin adjusted. The retired `direct_discount_percent`
 * (stage 3) is a 400 (`parseDirectAdjustmentInput()`).
 */
function directAdjustmentFrom(
  req: any, res: any, stored: DirectAdjustment | null = null,
): { adjustment: DirectAdjustment | null; mentioned: boolean } | null {
  const body = req.body ?? {};
  let mentioned = false;
  let next: DirectAdjustment | null = stored;
  const parsed = parseDirectAdjustmentInput(body);
  if (parsed.error) {
    res.status(400).json({ error: 'invalid_direct_adjustment', message: parsed.error });
    return null;
  }
  if (!parsed.keep) { mentioned = true; next = parsed.adjustment ?? null; }
  if (!sameDirectAdjustment(next, stored) && getTenantContext(req).role !== 'admin') {
    res.status(403).json({
      error: 'direct_discount_not_allowed',
      message: 'A direct adjustment can only be applied by an Admin',
    });
    return null;
  }
  return { adjustment: next, mentioned };
}

function promotionIdsFrom(req: any, res: any): number[] | null {
  const raw = (req.body ?? {}).promotion_ids;
  if (raw == null) return [];
  if (!Array.isArray(raw) || !raw.every((v) => Number.isInteger(Number(v)) && Number(v) > 0)) {
    res.status(400).json({ error: 'Invalid promotion_ids' });
    return null;
  }
  return raw.map(Number);
}

/** One Product the staff selector may offer, with what is on offer for it. */
async function staffCatalogue(gymId: string, memberId: number, associate?: ReadonlySet<number>) {
  const { rows } = await db.query<any>(
    `SELECT ${PRODUCT_COLUMNS}
       FROM products p
       LEFT JOIN tax_rates tr ON tr.id = p.tax_rate_id
      WHERE p.gym_id = ? AND ${staffProductCatalogueSql('p')}
      ORDER BY p.name ASC`,
    [gymId],
  );
  const items = rows
    .map((row: any) => ({
      ...shapeMemberProduct(row, grossPrice(row)),
      tax_rate_percent: row.tax_rate_percent == null ? null : Number(row.tax_rate_percent),
      // #2609: a shared Product is the family's and takes no assigned member.
      sharing_type: row.sharing_type ?? 'individual',
    }))
    // A Product with no price has nothing to charge or to simulate.
    .filter((item) => item.price_incl_tax != null && item.price_incl_tax > 0);
  const { offers, skipped } = await loadPromotionOffersDetailed(gymId, memberId, items.map((item) => ({
    id: item.id, type: item.type, billing_frequency: item.billing_frequency, price_incl_tax: item.price_incl_tax,
  })), { associate });
  return items.map((item) => ({
    ...item,
    recurring: isRecurringFrequency(item.billing_frequency),
    promotions: offers.get(item.id) ?? [],
    // #1655 — hidden only by the new-members-only rule; explanatory, never applicable.
    unavailable_promotions: skipped.get(item.id) ?? [],
  }));
}

/**
 * #2609 — the family members a Product bought for this member may be assigned to:
 * the member's family (themself included), or `[]` when they belong to none, in
 * which case the Admin shows no selector and the purchase is theirs.
 */
memberProductPurchasesRouter.get('/assignees', async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  const memberId = memberIdOf(req);
  try {
    const member = await loadMember(gymId, memberId);
    if (!member) return res.status(404).json({ error: 'Member not found' });
    // #3732 — a member with no family row is a family of one: the selector still names them.
    const family = await loadEligibleAssignees(db, gymId, memberId);
    res.json({ members: family.length > 0 ? family : [{ member_id: memberId, name: member.name, is_owner: true }] });
  } catch (err) { next(err); }
});

memberProductPurchasesRouter.get('/catalogue', async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  const memberId = memberIdOf(req);
  try {
    if (!(await loadMember(gymId, memberId))) return res.status(404).json({ error: 'Member not found' });
    // #4363: each option carries its Name in the staff member's language
    // (`display_name`, the translation else the base name), as the plan list does.
    const items = await attachProductTranslations('product', await staffCatalogue(gymId, memberId), currentRequestLocale() ?? BASE_LOCALE);
    res.json({ items });
  } catch (err) { next(err); }
});

/**
 * The price the purchase would be charged, and nothing else: it persists
 * nothing and creates no Draft, which is also what the Admin's form shows
 * *before* Save.
 */
memberProductPurchasesRouter.post('/quote', async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  const memberId = memberIdOf(req);
  try {
    if (!(await loadMember(gymId, memberId))) return res.status(404).json({ error: 'Member not found' });
    const productId = Number((req.body ?? {}).product_id);
    if (!Number.isInteger(productId) || productId <= 0) return res.status(400).json({ error: 'product_id is required' });
    const discount = directAdjustmentFrom(req, res);
    if (!discount) return;
    const promotionIds = promotionIdsFrom(req, res);
    if (!promotionIds) return;

    const item = (await staffCatalogue(gymId, memberId)).find((i) => i.id === productId);
    if (!item) return res.status(404).json({ error: 'Product not found' });
    const chosen = promotionIds.map((id) => item.promotions.find((o) => o.promotion_id === id) ?? null);
    if (chosen.some((o) => o === null)) {
      return res.status(409).json({ error: 'promotion_not_applicable', message: 'This promotion is not available for this product' });
    }
    const priced = priceProductPurchase({
      listPrice: item.price_incl_tax,
      promotions: chosen.map((o) => ({
        promotion_id: o!.promotion_id, promotion_name: o!.promotion_name, action: o!.action,
        value: o!.value, duration_cycles: o!.duration_cycles, stackable: o!.stackable,
      })),
      directAdjustment: discount.adjustment,
    });
    if (!priced.ok) {
      const { status, ...body } = pricingRefusalResponse(priced.refusal);
      return res.status(status).json(body);
    }
    // #2374 — mandatory Products of the chosen Promotions still to be added (never optional ones).
    const requiredProducts = await loadMissingMandatoryProducts(gymId, memberId, item.id, promotionIds);
    res.json({
      required_products: requiredProducts,
      product_id: item.id,
      product_name: item.name,
      recurring: item.recurring,
      billing_frequency: item.billing_frequency,
      currency: item.currency,
      tax_included: item.tax_included,
      tax_rate_percent: item.tax_rate_percent,
      tax_amount: vatPortion(priced.price.final_price, item.tax_rate_percent),
      ...priced.price,
    });
  } catch (err) { next(err); }
});

type RequiredProductPlan = { productId: number; promotionIds: number[] };

/**
 * #2374 — a Promotion's missing *mandatory* Products, decided before anything is written: none,
 * a refusal (`promotion_requires_products` until the staff member confirmed; a Promotion the
 * catalogue does not offer for one of them), or the Products to add with it. Optional ones are
 * never added. #3168: the add path and both edit routes ask this one rule.
 */
async function planRequiredProducts(
  gymId: string, memberId: number, productId: number, promotionIds: readonly number[], confirmed: boolean,
  heldOnSelected: ReadonlySet<number> = new Set(),
): Promise<{ kind: 'add'; plans: RequiredProductPlan[] } | { kind: 'refuse'; status: number; body: any }> {
  const missing = await loadMissingMandatoryProducts(gymId, memberId, productId, promotionIds);
  if (missing.length === 0) return { kind: 'add', plans: [] };
  if (!confirmed) return { kind: 'refuse', status: 409, body: { error: 'promotion_requires_products', products: missing } };
  // #3636: a required Product whose grant is *No promotion* still takes the Promotion, as an
  // association with its price unchanged.
  const catalogue = await staffCatalogue(gymId, memberId, new Set(promotionIds));
  // #3636: the selected Product's own Promotions are judged first, so a refusal there adds no
  // required Product. On it an association is acceptable only where the line already holds it.
  const selected = catalogue.find((i) => i.id === productId);
  const selectedOk = promotionIds.every((id) => selected?.promotions.some(
    (o) => o.promotion_id === id && (o.action !== 'no_benefit' || heldOnSelected.has(id))));
  if (!selectedOk) {
    return { kind: 'refuse', status: 409, body: { error: 'promotion_not_applicable', message: 'This promotion is not available for this product' } };
  }
  const plans: RequiredProductPlan[] = [];
  for (const m of missing) {
    const item = catalogue.find((i) => i.id === m.id);
    const applicable = promotionIds.filter((id) => item?.promotions.some((o) => o.promotion_id === id));
    if (!item || applicable.length === 0) {
      return { kind: 'refuse', status: 409, body: { error: 'promotion_not_applicable', message: `This promotion is not available for ${m.name}` } };
    }
    plans.push({ productId: m.id, promotionIds: applicable });
  }
  return { kind: 'add', plans };
}

/** Adds the planned required Products through the add path itself (in the cart); the first refusal is answered. */
async function addRequiredProducts(req: any, plans: RequiredProductPlan[]): Promise<{ status: number; body: any } | null> {
  for (const plan of plans) {
    const sub = Object.create(req);
    sub.body = { product_id: plan.productId, promotion_ids: plan.promotionIds, draft: true };
    // #3636: the add path records these Promotions even where the grant is *No promotion*.
    const cap = captureRes();
    await createPurchase(sub, cap.res, (e: unknown) => { throw e; }, true);
    if (cap.out.status >= 400) return { status: cap.out.status, body: cap.out.body };
  }
  return null;
}

/** A `res` stand-in so a required Product can be created through the same handler (#2374). */
function captureRes() {
  const out: { status: number; body: any } = { status: 200, body: undefined };
  const res: any = {
    status(code: number) { out.status = code; return res; },
    json(body: any) { out.body = body; return res; },
  };
  return { res, out };
}

memberProductPurchasesRouter.post('/', requireModuleWrite('MEMBERS'), (req, res, next) => createPurchase(req, res, next, false));

async function createPurchase(req: any, res: any, next: any, isRequiredExtra: boolean) {
  const tenantCtx = getTenantContext(req);
  const { gymId } = tenantCtx;
  const memberId = memberIdOf(req);
  try {
    const member = await loadMember(gymId, memberId);
    if (!member) return res.status(404).json({ error: 'Member not found' });
    // #3355 stage 1: no new purchase while one awaits payment (a required extra rides on a request
    // that already passed this check).
    if (!isRequiredExtra && await refuseWhilePurchasePending(db, gymId, memberId, res)) return;
    const productId = Number((req.body ?? {}).product_id);
    if (!Number.isInteger(productId) || productId <= 0) return res.status(400).json({ error: 'product_id is required' });
    const discount = directAdjustmentFrom(req, res);
    if (!discount) return;
    const promotionIds = promotionIdsFrom(req, res);
    if (!promotionIds) return;
    // #3020 stage 5: a one-time Product's quantity (a Sessions Product: packages). A recurring
    // Product reads `quantity` further down, as a line's quantity, so it is only judged here for one-time.
    const oneTimeQuantity = parsePurchaseQuantity((req.body ?? {}).quantity);

    // #2374 — a Promotion's missing *mandatory* Products are added with it, after the
    // staff member confirmed; optional ones are never added. Everything is validated
    // before the first row is written.
    if (!isRequiredExtra) {
      const required = await planRequiredProducts(gymId, memberId, productId, promotionIds, (req.body ?? {}).confirm_required_products === true);
      if (required.kind === 'refuse') return res.status(required.status).json(required.body);
      const failed = await addRequiredProducts(req, required.plans);
      if (failed) return res.status(failed.status).json(failed.body);
    }

    const actorName = resolveRequestActor(tenantCtx) ?? member.name;
    // #2609: the family member the Product is for (absent = this member).
    const assignedMemberInput = (req.body ?? {}).assigned_member_id;
    const { rows: productRows } = await db.query<any>(
      `SELECT p.id, p.billing_frequency FROM products p
        WHERE p.gym_id = ? AND p.id = ? AND ${staffProductCatalogueSql('p')}`,
      [gymId, productId],
    );
    if (!productRows[0]) return res.status(404).json({ error: 'Product not found' });

    if (!isRecurringFrequency(productRows[0].billing_frequency)) {
      if (oneTimeQuantity == null) return res.status(400).json({ error: 'quantity must be a whole number from 1 to 99' });
      // #1657 stage 2 — Save: the purchase persists as a `draft`, unpaid.
      if ((req.body ?? {}).draft === true) {
        const saved = await saveProductPurchaseDraft({
          gymId,
          memberId,
          memberName: member.name,
          memberEmail: member.email ?? '',
          productId,
          promotionIds,
          directAdjustment: discount.adjustment,
          staff: { actorName },
          assignedMemberInput,
          quantity: oneTimeQuantity,
          associatePromotionIds: isRequiredExtra ? promotionIds : undefined,
        });
        recordAudit(req, {
          action: 'create', entityType: 'member', entityId: memberId,
          next: { product_purchase_draft: saved.purchaseId, product_id: productId, direct_adjustment: discount.adjustment, assigned_member_id: assignedMemberInput ?? null },
        });
        return res.status(201).json({ kind: 'one_time_draft', purchaseId: saved.purchaseId, amount: saved.amount, currency: saved.currency });
      }
      const result = await startProductPurchase({
        gymId,
        memberId,
        memberName: member.name,
        memberEmail: member.email ?? '',
        productId,
        promotionIds,
        directAdjustment: discount.adjustment,
        staff: { actorName },
        assignedMemberInput,
        quantity: oneTimeQuantity,
      });
      recordAudit(req, {
        action: 'create', entityType: 'member', entityId: memberId,
        next: { product_purchase: result.purchaseId, product_id: productId, direct_adjustment: discount.adjustment, assigned_member_id: assignedMemberInput ?? null },
      });
      return res.status(201).json({ kind: 'one_time', ...result });
    }

    // Recurring: a Draft ProductSet through the existing workflow.
    const catalogue = await staffCatalogue(gymId, memberId, isRequiredExtra ? new Set(promotionIds) : undefined);
    const item = catalogue.find((i) => i.id === productId);
    if (!item) return res.status(404).json({ error: 'Product not found' });
    const chosen = promotionIds.map((id) => item.promotions.find((o) => o.promotion_id === id) ?? null);
    if (chosen.some((o) => o === null)) {
      return res.status(409).json({ error: 'promotion_not_applicable', message: 'This promotion is not available for this product' });
    }
    // The same pure rule prices (and so refuses) the stack before anything is written.
    const priced = priceProductPurchase({
      listPrice: item.price_incl_tax,
      promotions: chosen.map((o) => ({
        promotion_id: o!.promotion_id, promotion_name: o!.promotion_name, action: o!.action,
        value: o!.value, duration_cycles: o!.duration_cycles, stackable: o!.stackable,
      })),
      directAdjustment: discount.adjustment,
    });
    if (!priced.ok) {
      const { status, ...body } = pricingRefusalResponse(priced.refusal);
      return res.status(status).json(body);
    }

    // Resolved here so a refusal carries its code; `addService()` asks the same rule again.
    const assignedMemberId = await resolveAssignedMember(db, gymId, memberId, productId, assignedMemberInput);

    // #3101: the units of the new line, 1 when the request names none.
    const rawQuantity = (req.body ?? {}).quantity;
    const recurringQuantity = rawQuantity == null || rawQuantity === '' ? 1 : Number(rawQuantity);
    if (!Number.isInteger(recurringQuantity) || recurringQuantity < 1 || recurringQuantity > 999) {
      return res.status(400).json({ error: 'quantity must be a positive integer' });
    }

    const today = todayUtc();
    // #4861: the date the line starts on, past or future; today when the request names none.
    const startsAt = parseRecurringStartDate((req.body ?? {}).starts_at);
    if (startsAt === undefined) {
      return res.status(400).json({ error: 'invalid_start_date', message: 'starts_at must be a valid YYYY-MM-DD date' });
    }

    // A refusal is a returned value, which `db.transaction` would commit: the
    // line added before a refused Promotion would stay in the Draft while the
    // request reports failure. Any outcome but `ok` rolls the whole add back.
    class DraftRefusal extends Error { constructor(public out: any) { super('draft refused'); } }
    let out: any;
    try {
      out = await db.transaction(async (tx) => {
        const r = await startRecurringPurchaseDraft(tx, {
          gymId, memberId, productId, promotionIds, directAdjustment: discount.adjustment,
          confirmFrequencyChange: (req.body ?? {}).confirm_billing_frequency === true,
          actor: { name: actorName }, today, assignedMemberId, staff: true, quantity: recurringQuantity, startsAt,
        });
        if (r.kind !== 'ok') throw new DraftRefusal(r);
        return r;
      });
    } catch (e: any) {
      if (e instanceof DraftRefusal) out = e.out; else throw e;
    }
    if (out.kind === 'in_flight') {
      return res.status(409).json({ error: 'in_flight', product_set_id: out.productSetId, status: out.status });
    }
    if (out.kind === 'conflict') return res.status(409).json({ error: out.error, message: out.message });
    if (out.kind === 'invalid') return res.status(400).json({ error: out.message });
    if (out.kind !== 'ok') return res.status(409).json({ error: out.kind });

    recordAudit(req, {
      action: 'create', entityType: 'product_set', entityId: out.productSetId,
      next: { recurring_purchase_product_id: productId, quantity: recurringQuantity, starts_at: startsAt ?? today, direct_adjustment: discount.adjustment, assigned_member_id: assignedMemberId },
    });
    res.status(201).json({ kind: 'recurring_draft', product_set_id: out.productSetId, price: priced.price });
  } catch (err: any) {
    if (err instanceof PurchaseRefused) {
      const { status, ...body } = purchaseBlockResponse(err.block);
      return res.status(status).json(body);
    }
    if (err instanceof PricingRefused) {
      const { status, ...body } = pricingRefusalResponse(err.refusal);
      return res.status(status).json(body);
    }
    if (err instanceof PromotionRefused) {
      return res.status(409).json({ error: 'promotion_not_applicable', message: 'This promotion is not available for this product' });
    }
    if (err instanceof BillingFrequencyDiffers) {
      return res.status(409).json({ error: 'billing_frequency_differs', existing: err.existing, incoming: err.incoming, existing_items: err.existingItems, incoming_item: err.incomingItem });
    }
    if (err instanceof AssigneeRefused) return res.status(400).json({ error: err.code, message: err.message });
    if (err?.status === 404) return res.status(404).json({ error: err.message });
    next(err);
  }
}

/**
 * #2856 — `⋮ → Edit` / `⋮ → Delete` on a recurring line of the member's open
 * Draft Product Set. Edit changes the line's quantity, direct discount and
 * Promotions (`editRecurringPurchaseLine()`); every Promotion is re-checked
 * against the same offers and the same pricing rule the add path uses, so an
 * edit can choose nothing an add could not. Delete is the Draft's own outright
 * removal (`removeService()`): a Draft has charged nothing, so the line's
 * snapshot is hard-deleted (a line the Active version also links is only
 * unlinked from the Draft). Neither ever writes a committed version.
 */
function draftEditRefusal(res: any, out: any) {
  if (out.kind === 'no_draft' || out.kind === 'not_found') return res.status(404).json({ error: 'Draft line not found' });
  if (out.kind === 'expired') return res.status(410).json({ error: 'draft_expired' });
  if (out.kind === 'not_a_draft') return res.status(409).json({ error: 'not_a_draft' });
  if (out.kind === 'conflict') return res.status(409).json({ error: out.error, message: out.message });
  if (out.kind === 'invalid') return res.status(400).json({ error: out.message });
  return res.status(409).json({ error: out.kind });
}

memberProductPurchasesRouter.put('/recurring/:lineId', requireModuleWrite('MEMBERS'), async (req, res, next) => {
  const tenantCtx = getTenantContext(req);
  const { gymId } = tenantCtx;
  const memberId = memberIdOf(req);
  const lineId = parseInt(String(req.params.lineId), 10);
  try {
    const member = await loadMember(gymId, memberId);
    if (!member) return res.status(404).json({ error: 'Member not found' });
    if (!Number.isInteger(lineId) || lineId <= 0) return res.status(404).json({ error: 'Draft line not found' });
    const body = req.body ?? {};
    const { rows: lineRows } = await db.query<any>(
      `SELECT s.product_id, ps.id AS product_set_id,
              s.direct_adjustment_action, s.direct_adjustment_value FROM product_sets ps
         JOIN product_set_periodical_snapshots lnk ON lnk.product_set_id = ps.id
         JOIN product_periodical_snapshots s ON s.id = lnk.product_periodical_snapshot_id
        WHERE ps.gym_id = ? AND ps.owner_member_id = ? AND ps.status = 'in_cart' AND s.source_id = ?`,
      [gymId, memberId, lineId]);
    if (!lineRows[0]) return res.status(404).json({ error: 'Draft line not found' });
    const productId = Number(lineRows[0].product_id);
    // #4339: judged against what the line stores, so a quantity-only save by another role keeps it.
    const stored = toDirectAdjustment(lineRows[0].direct_adjustment_action, lineRows[0].direct_adjustment_value);
    const discount = directAdjustmentFrom(req, res, stored);
    if (!discount) return;
    const hasPromotions = Object.prototype.hasOwnProperty.call(body, 'promotion_ids');
    const promotionIds = hasPromotions ? promotionIdsFrom(req, res) : undefined;
    if (promotionIds === null) return;
    const quantity = body.quantity == null || body.quantity === '' ? undefined : Number(body.quantity);

    let requiredPlans: RequiredProductPlan[] = [];
    if (promotionIds && promotionIds.length > 0) {
      if (new Set(promotionIds).size !== promotionIds.length) {
        return res.status(400).json({ error: 'duplicate_promotion', message: 'This promotion is already applied to this product.' });
      }
      // #3636: a Promotion the line already holds stays acceptable as an association.
      const held = new Set((await lineApplications(db, gymId, Number(lineRows[0].product_set_id), lineId))
        .filter((a) => a.status === 'applied').map((a) => a.promotion_id));
      // #3168 — confirmed, the required Products are added with the edit (after its checks below).
      const required = await planRequiredProducts(gymId, memberId, productId, promotionIds, body.confirm_required_products === true, held);
      if (required.kind === 'refuse') return res.status(required.status).json(required.body);
      requiredPlans = required.plans;
      const catalogue = await staffCatalogue(gymId, memberId, held);
      const item = catalogue.find((i) => i.id === productId);
      const chosen = promotionIds.map((id) => item?.promotions.find((o) => o.promotion_id === id) ?? null);
      if (!item || chosen.some((o) => o === null)) {
        return res.status(409).json({ error: 'promotion_not_applicable', message: 'This promotion is not available for this product' });
      }
      const priced = priceProductPurchase({
        listPrice: item.price_incl_tax,
        promotions: chosen.map((o) => ({
          promotion_id: o!.promotion_id, promotion_name: o!.promotion_name, action: o!.action,
          value: o!.value, duration_cycles: o!.duration_cycles, stackable: o!.stackable,
        })),
        directAdjustment: discount.adjustment,
      });
      if (!priced.ok) {
        const { status, ...rest } = pricingRefusalResponse(priced.refusal);
        return res.status(status).json(rest);
      }
    }

    const requiredFailed = await addRequiredProducts(req, requiredPlans);
    if (requiredFailed) return res.status(requiredFailed.status).json(requiredFailed.body);

    const actorName = resolveRequestActor(tenantCtx) ?? member.name;
    class Refused extends Error { constructor(public out: any) { super('draft refused'); } }
    let out: any;
    try {
      out = await db.transaction(async (tx) => {
        const r = await editRecurringPurchaseLine(tx, {
          gymId, memberId, lineId, quantity, promotionIds,
          directAdjustment: discount.mentioned ? discount.adjustment : undefined,
          // #3732 — the Assigned to member, judged as the add path judges it; absent keeps it.
          assignedMemberInput: Object.prototype.hasOwnProperty.call(body, 'assigned_member_id') ? body.assigned_member_id : undefined,
          actor: { name: actorName },
        });
        if (r.kind !== 'ok') throw new Refused(r);
        return r;
      });
    } catch (e: any) {
      if (e instanceof Refused) return draftEditRefusal(res, e.out);
      if (e instanceof AssigneeRefused) return res.status(400).json({ error: e.code, message: e.message });
      throw e;
    }
    recordAudit(req, {
      action: 'update', entityType: 'product_set', entityId: out.productSetId,
      next: {
        edit_recurring_line: out.lineId, quantity, promotion_ids: promotionIds,
        ...(discount.mentioned ? { direct_adjustment: discount.adjustment } : {}),
        ...(Object.prototype.hasOwnProperty.call(body, 'assigned_member_id') ? { assigned_member_id: body.assigned_member_id } : {}),
      },
    });
    res.json({ product_set_id: out.productSetId, line_id: out.lineId });
  } catch (err) { next(err); }
});

/**
 * #3358 stage 2 — Cancel Immediately for a recurring Product line whose cancellation is already
 * committed (`active_cancel_at_period_end`): the owner's In Cart Draft (opened or reused, as every
 * staff Product change does) takes its own copy of the line with today as its end date, so the
 * line reads `to_be_canceled_immediately` until Save & Pay commits the version and nothing is
 * charged or refunded here. A line that is not cancelling, or one already ending today, is a 409.
 */
memberProductPurchasesRouter.post('/recurring/:lineId/cancel-immediately', requireModuleWrite('MEMBERS'), async (req, res, next) => {
  const tenantCtx = getTenantContext(req);
  const { gymId } = tenantCtx;
  const memberId = memberIdOf(req);
  const lineId = parseInt(String(req.params.lineId), 10);
  try {
    const member = await loadMember(gymId, memberId);
    if (!member) return res.status(404).json({ error: 'Member not found' });
    if (!Number.isInteger(lineId) || lineId <= 0) return res.status(404).json({ error: 'Draft line not found' });
    const actorName = resolveRequestActor(tenantCtx) ?? member.name;
    class Refused extends Error { constructor(public out: any) { super('draft refused'); } }
    let out: { productSetId: number; endsAt: string };
    try {
      out = await db.transaction(async (tx) => {
        const draft = await ensureRecurringDraft(tx, {
          gymId, memberId, actor: { name: actorName }, today: todayUtc(), staff: true,
        });
        if (draft.kind !== 'ok') throw new Refused(draft);
        const locked = await lockDraft(tx, gymId, draft.productSetId);
        if (isRefusal(locked)) throw new Refused(locked);
        const r = await cancelServiceImmediately(tx, locked, lineId);
        if ('kind' in r) throw new Refused(r);
        return { productSetId: locked.id, endsAt: r.ends_at };
      });
    } catch (e: any) {
      if (e instanceof Refused) {
        if (e.out.kind === 'in_flight') {
          return res.status(409).json({ error: 'in_flight', product_set_id: e.out.productSetId, status: e.out.status });
        }
        return draftEditRefusal(res, e.out);
      }
      throw e;
    }
    recordAudit(req, {
      action: 'update', entityType: 'product_set', entityId: out.productSetId,
      next: { cancel_recurring_line_immediately: lineId, ends_at: out.endsAt },
    });
    res.json({ product_set_id: out.productSetId, line_id: lineId, ends_at: out.endsAt });
  } catch (err) { next(err); }
});

memberProductPurchasesRouter.delete('/recurring/:lineId', requireModuleWrite('MEMBERS'), async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  const memberId = memberIdOf(req);
  const lineId = parseInt(String(req.params.lineId), 10);
  try {
    const member = await loadMember(gymId, memberId);
    if (!member) return res.status(404).json({ error: 'Member not found' });
    if (!Number.isInteger(lineId) || lineId <= 0) return res.status(404).json({ error: 'Draft line not found' });
    class Refused extends Error { constructor(public out: any) { super('draft refused'); } }
    let draftId: number;
    try {
      draftId = await db.transaction(async (tx) => {
        const { rows } = await tx.query<any>(
          `SELECT id FROM product_sets WHERE gym_id = ? AND owner_member_id = ? AND status = 'in_cart'
            ORDER BY id DESC LIMIT 1`, [gymId, memberId]);
        if (!rows[0]) throw new Refused({ kind: 'no_draft' });
        const locked = await lockDraft(tx, gymId, Number(rows[0].id));
        if (isRefusal(locked)) throw new Refused(locked);
        const r = await removeService(tx, locked, lineId);
        if ('kind' in r) throw new Refused(r);
        return locked.id;
      });
    } catch (e: any) {
      if (e instanceof Refused) return draftEditRefusal(res, e.out);
      throw e;
    }
    recordAudit(req, { action: 'update', entityType: 'product_set', entityId: draftId, next: { remove_recurring_line: lineId } });
    res.json({ product_set_id: draftId, deleted: true });
  } catch (err) { next(err); }
});

/**
 * #3508 — the end date a recurring Product line would take if it were cancelled today, for the
 * cancellation confirmation (the plan's `GET /user-memberships/:id/cancellation-preview`, one
 * entity over): the last day of its last paid period when that is still ahead, else today, from
 * `recurringLineCancellationEnd()`, the rule `removeService()` saves. Read-only. `lineId` is the
 * committed line's id (the negative row id the Products list carries), of one of this member's sets.
 */
memberProductPurchasesRouter.get('/recurring/:lineId/cancellation-preview', requireModuleWrite('MEMBERS'), async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  const memberId = memberIdOf(req);
  const lineId = parseInt(String(req.params.lineId), 10);
  try {
    if (!(await loadMember(gymId, memberId))) return res.status(404).json({ error: 'Member not found' });
    if (!Number.isInteger(lineId) || lineId <= 0) return res.status(404).json({ error: 'Line not found' });
    const out = await db.transaction(async (tx) => {
      const { rows } = await tx.query<any>(
        `SELECT s.schedule_id
           FROM product_periodical_snapshots s
          WHERE s.gym_id = ? AND s.source_id = ?
            AND EXISTS (SELECT 1 FROM product_set_periodical_snapshots lnk
                          JOIN product_sets ps ON ps.id = lnk.product_set_id
                         WHERE lnk.product_periodical_snapshot_id = s.id AND ps.gym_id = s.gym_id
                           AND ps.owner_member_id = ?)
          ORDER BY s.id LIMIT 1`, [gymId, lineId, memberId]);
      if (!rows[0]) return null;
      const scheduleId = rows[0].schedule_id != null ? Number(rows[0].schedule_id) : null;
      return { ends_on: await recurringLineCancellationEnd(tx, gymId, scheduleId, todayUtc()) };
    });
    if (!out) return res.status(404).json({ error: 'Line not found' });
    res.json(out);
  } catch (err) { next(err); }
});

/**
 * #2965 — the Summary of a cart holding only standalone purchases (no Draft Product Set carries
 * them; when one does, its `GET /product-sets/:id/review` already lists them): what `POST /checkout`
 * would charge, line by line, and what it contracts. Read-only — no Billing Event, payment request
 * or purchase is written (bar #2962's expiry, which every cart read applies).
 */
memberProductPurchasesRouter.get('/cart-summary', localizeCatalogueNames(), async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  const memberId = memberIdOf(req);
  try {
    if (!(await loadMember(gymId, memberId))) return res.status(404).json({ error: 'Member not found' });
    await expireCarts({ gymId, ownerMemberId: memberId });
    const cart = await loadCartPurchases(db, gymId, memberId);
    const amountDue = cartTotal(cart);
    const memberIds = [...new Set(cart.map((p) => p.assigned_member_id ?? memberId))];
    const names = new Map<number, string | null>();
    if (memberIds.length > 0) {
      const { rows } = await db.query<any>(
        `SELECT id, name FROM members WHERE gym_id = ? AND id IN (${memberIds.map(() => '?').join(',')})`,
        [gymId, ...memberIds]);
      for (const r of rows) names.set(Number(r.id), r.name ?? null);
    }
    // #3270: the purchase the cart's lines belong to (its name basis and status), for the heading.
    const purchaseId = cart.find((p) => p.purchase_id != null)?.purchase_id ?? null;
    let purchase = null;
    if (purchaseId != null) {
      const { rows } = await db.query<any>(
        'SELECT id AS purchase_id, name AS purchase_name, status AS purchase_status FROM purchases WHERE id = ? AND gym_id = ?',
        [purchaseId, gymId]);
      purchase = rows[0] ? purchaseView(rows[0]) : null;
    }
    // #3733 — the shared payment modal reads this Summary as it reads a Draft's review: the same
    // methods and reasons (the payer's stored token is the one a Monei charge would use, #2123),
    // each purchase as a contracted change, and whether a payment is owed.
    const payer = await resolvePayerFor(db, gymId, memberId);
    const paymentMethods = await loadPaymentMethodOptions(gymId, payer.payerMemberId ?? memberId, getRequestLocale(req));
    res.json({
      purchase,
      purchase_ids: cart.map((p) => p.id),
      payment_methods: paymentMethods,
      changes: cart.map((p) => ({ kind: 'added', line: { name: p.product_name, quantity: p.quantity } })),
      payment_required: amountDue > 0,
      error: null,
      initial_payment: initialPaymentBreakdown(cart.map((p) => chargeLineView(cartChargeLine(p).line)), amountDue),
      contracted_items: contractedItems({
        plans: [], lines: [],
        purchases: cart.map((p) => ({
          product_name: p.product_name, units: null, billing_frequency: null,
          assigned_member_id: p.assigned_member_id, member_id: memberId,
        })),
      }, names),
      amount_due: amountDue,
      currency: cart[0]?.currency ?? 'EUR',
    });
  } catch (err) { next(err); }
});

/**
 * #2949 stage 4 — pays the member's standalone cart purchases (the `in_cart` one-time Products no
 * Product Set carries) together: one Billing Event, one payment request (`startCartCheckout()`).
 * `purchase_ids` narrows it to the ones named; without it, every one in the cart is paid.
 */
memberProductPurchasesRouter.post('/checkout', requireModuleWrite('MEMBERS'), confirmationRoute('staff_cart_checkout', async (req, res, next) => {
  const tenantCtx = getTenantContext(req);
  const { gymId } = tenantCtx;
  const memberId = memberIdOf(req);
  // #3733 — the method staff chose in the shared payment modal; absent is the Members App checkout.
  const methodRaw = (req.body ?? {}).method;
  if (methodRaw != null && typeof methodRaw !== 'string') return res.status(400).json({ error: 'unsupported_payment_method' });
  const raw = (req.body ?? {}).purchase_ids;
  let purchaseIds: number[] | null = null;
  if (raw != null) {
    if (!Array.isArray(raw) || !raw.every((v: unknown) => Number.isInteger(Number(v)) && Number(v) > 0)) {
      return res.status(400).json({ error: 'purchase_ids must be an array of positive integers' });
    }
    purchaseIds = raw.map(Number);
  }
  try {
    const member = await loadMember(gymId, memberId);
    if (!member) return res.status(404).json({ error: 'Member not found' });
    // #3274: a purchase in a cart past its two hours is deleted with the cart, never paid for.
    await expireCarts({ gymId, ownerMemberId: memberId });
    const result = await startCartCheckout({
      gymId, memberId, memberEmail: member.email ?? '',
      actorName: resolveRequestActor(tenantCtx) ?? member.name,
      purchaseIds, requestLocale: getRequestLocale(req), method: methodRaw ?? null,
      // #3845: a cart a Promotion or discount took to €0.00 is confirmed, not refused.
      completeWhenFree: true,
      // #4121: Members App is a hand-off — the member's Pay writes the Billing Event and the payment.
      handOff: true,
    });
    recordAudit(req, {
      action: 'update', entityType: 'member', entityId: memberId,
      next: {
        cart_checkout: result.billingEventId, product_purchases: result.purchaseIds,
        method: methodRaw ?? 'members_app', outcome: result.outcome,
      },
    });
    res.status(result.outcome === 'pending' || result.outcome === 'unknown' ? 202 : 201).json(result);
  } catch (err: any) {
    if (err instanceof CartCheckoutRefused) return res.status(err.status).json({ error: err.code, message: err.message });
    next(err);
  }
}, 'memberId'));

/**
 * #3554 — Cancel a cart of standalone one-time Products (no Draft Product Set carries them): every
 * one of the member's `in_cart` standalone purchases is deleted through the writer the Draft's own
 * Cancel uses (`deleteStandaloneCartPurchases()`, #2967), and the emptied cart with them. Nothing
 * confirmed is touched and no payment attempt, Billing Event or charge is written. A cart holding a
 * Draft is cancelled through `DELETE /product-sets/:id`, which takes these purchases with it, so
 * this route refuses one (`409 cart_has_draft`) rather than leave the Draft behind.
 */
memberProductPurchasesRouter.delete('/cart', requireModuleWrite('MEMBERS'), async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  const memberId = memberIdOf(req);
  try {
    if (!(await loadMember(gymId, memberId))) return res.status(404).json({ error: 'Member not found' });
    await expireCarts({ gymId, ownerMemberId: memberId });
    const out = await db.transaction(async (tx) => {
      const { rows } = await tx.query<{ id: number }>(
        `SELECT id FROM product_sets WHERE gym_id = ? AND owner_member_id = ? AND status = 'in_cart' LIMIT 1`,
        [gymId, memberId]);
      if (rows[0]) return { draftId: Number(rows[0].id), deleted: 0 };
      return { draftId: null, deleted: await deleteStandaloneCartPurchases(tx, gymId, memberId) };
    });
    if (out.draftId != null) return res.status(409).json({ error: 'cart_has_draft', product_set_id: out.draftId });
    if (out.deleted === 0) return res.status(404).json({ error: 'Cart not found' });
    recordAudit(req, {
      action: 'delete', entityType: 'member', entityId: memberId,
      previous: { product_purchase_cart: out.deleted },
    });
    res.json({ deleted: out.deleted });
  } catch (err) { next(err); }
});

/**
 * #1657 stage 2 — pay a saved draft: it is re-resolved and re-priced through the
 * same loader as a fresh purchase (a Promotion that lapsed refuses it, leaving
 * the draft untouched) and promoted to the pending purchase in one transaction.
 */
memberProductPurchasesRouter.post('/:purchaseId/pay', requireModuleWrite('MEMBERS'), async (req, res, next) => {
  const tenantCtx = getTenantContext(req);
  const { gymId } = tenantCtx;
  const memberId = memberIdOf(req);
  const purchaseId = parseInt(String(req.params.purchaseId), 10);
  try {
    const member = await loadMember(gymId, memberId);
    if (!member) return res.status(404).json({ error: 'Member not found' });
    if (!Number.isInteger(purchaseId) || purchaseId <= 0) return res.status(404).json({ error: 'Draft not found' });
    // #3274: a purchase in a cart past its two hours is deleted with the cart, never paid for.
    const expired = await expireCarts({ gymId, ownerMemberId: memberId });
    if (expired.lines.some((e) => e.id === purchaseId)) {
      return res.status(410).json({ error: 'purchase_expired', message: 'This product was in the cart for more than two hours and has expired' });
    }
    const { rows } = await db.query<any>(
      // #2126 stage 3c: the saved draft is read from the Product snapshot tables (`source_id` is the purchase id).
      `SELECT id, product_id, direct_adjustment_action, direct_adjustment_value, assigned_member_id, quantity FROM (
         SELECT source_id AS id, product_id, direct_adjustment_action, direct_adjustment_value,
                assigned_member_id, quantity, gym_id, member_id, status
           FROM product_session_snapshots
         UNION ALL
         SELECT source_id AS id, product_id, direct_adjustment_action, direct_adjustment_value,
                assigned_member_id, quantity, gym_id, member_id, status
           FROM product_oneoff_snapshots
       ) p WHERE id = ? AND gym_id = ? AND member_id = ? AND status = 'in_cart'`,
      [purchaseId, gymId, memberId],
    );
    const draft = rows[0];
    if (!draft) return res.status(404).json({ error: 'Draft not found' });
    const applied = (await loadAppliedPromotionLists(gymId, [purchaseId])).get(purchaseId) ?? [];
    const result = await startProductPurchase({
      gymId,
      memberId,
      memberName: member.name,
      memberEmail: member.email ?? '',
      productId: Number(draft.product_id),
      promotionIds: applied.map((p) => p.promotion_id),
      directAdjustment: toDirectAdjustment(draft.direct_adjustment_action, draft.direct_adjustment_value),
      staff: { actorName: resolveRequestActor(tenantCtx) ?? member.name },
      fromDraftId: purchaseId,
      // #3020 stage 5: the draft's quantity carries over to the paid purchase.
      quantity: Number(draft.quantity ?? 1),
      // #2609: the draft's assignee carries over to the paid purchase.
      assignedMemberInput: draft.assigned_member_id ?? null,
      // #3636: an association the draft holds (a *No promotion* grant) carries over too.
      associatePromotionIds: applied.map((p) => p.promotion_id),
    });
    recordAudit(req, {
      action: 'update', entityType: 'member', entityId: memberId,
      next: { product_purchase: result.purchaseId, from_draft: purchaseId, product_id: Number(draft.product_id) },
    });
    res.status(201).json({ kind: 'one_time', ...result });
  } catch (err: any) {
    if (err instanceof PurchaseRefused) {
      const { status, ...body } = purchaseBlockResponse(err.block);
      return res.status(status).json(body);
    }
    if (err instanceof PricingRefused) {
      const { status, ...body } = pricingRefusalResponse(err.refusal);
      return res.status(status).json(body);
    }
    if (err instanceof PromotionRefused) {
      return res.status(409).json({ error: 'promotion_not_applicable', message: 'This promotion is not available for this product' });
    }
    if (err instanceof AssigneeRefused) return res.status(400).json({ error: err.code, message: err.message });
    if (err?.status === 404) return res.status(404).json({ error: err.message });
    next(err);
  }
});

/**
 * #3070 — Edit of a saved one-time draft: its Promotions, direct discount and assignee. The offer is
 * re-resolved and re-priced as a fresh Save does and the draft replaced atomically
 * (`replacePurchaseDraft()`); the Product itself is fixed. Only an `in_cart` row of this member.
 */
memberProductPurchasesRouter.put('/:purchaseId', requireModuleWrite('MEMBERS'), async (req, res, next) => {
  const tenantCtx = getTenantContext(req);
  const { gymId } = tenantCtx;
  const memberId = memberIdOf(req);
  const purchaseId = parseInt(String(req.params.purchaseId), 10);
  try {
    const member = await loadMember(gymId, memberId);
    if (!member) return res.status(404).json({ error: 'Member not found' });
    if (!Number.isInteger(purchaseId) || purchaseId <= 0) return res.status(404).json({ error: 'Draft not found' });
    const promotionIds = promotionIdsFrom(req, res);
    if (!promotionIds) return;
    const expired = await expireCarts({ gymId, ownerMemberId: memberId });
    if (expired.lines.some((e) => e.id === purchaseId)) {
      return res.status(410).json({ error: 'purchase_expired', message: 'This product was in the cart for more than two hours and has expired' });
    }
    const { rows } = await db.query<any>(
      `SELECT id, product_id, assigned_member_id, quantity, direct_adjustment_action, direct_adjustment_value FROM (
         SELECT source_id AS id, product_id, assigned_member_id, quantity, direct_adjustment_action, direct_adjustment_value,
                gym_id, member_id, status FROM product_session_snapshots
         UNION ALL
         SELECT source_id AS id, product_id, assigned_member_id, quantity, direct_adjustment_action, direct_adjustment_value,
                gym_id, member_id, status FROM product_oneoff_snapshots
       ) p WHERE id = ? AND gym_id = ? AND member_id = ? AND status = 'in_cart'`,
      [purchaseId, gymId, memberId],
    );
    const draft = rows[0];
    if (!draft) return res.status(404).json({ error: 'Draft not found' });
    // #4339: absent keeps the stored adjustment; only an Admin may change it.
    const discount = directAdjustmentFrom(req, res,
      toDirectAdjustment(draft.direct_adjustment_action, draft.direct_adjustment_value));
    if (!discount) return;
    const body = req.body ?? {};
    // #3020 stage 5: the quantity may be edited while the purchase is in the cart; absent keeps it.
    const quantity = body.quantity === undefined ? Number(draft.quantity ?? 1) : parsePurchaseQuantity(body.quantity);
    if (quantity == null) return res.status(400).json({ error: 'quantity must be a whole number from 1 to 99' });
    // #3168 — a Promotion newly ticked on the line that requires other Products: refused until the
    // staff member confirmed, then those Products are added to the cart with the edit (the add
    // path's own rule). A Promotion the line already held is not asked about again.
    const held = new Set(((await loadAppliedPromotionLists(gymId, [purchaseId])).get(purchaseId) ?? []).map((p: any) => Number(p.promotion_id)));
    const added = promotionIds.filter((id) => !held.has(id));
    const required = await planRequiredProducts(gymId, memberId, Number(draft.product_id), added, body.confirm_required_products === true);
    if (required.kind === 'refuse') return res.status(required.status).json(required.body);
    const requiredFailed = await addRequiredProducts(req, required.plans);
    if (requiredFailed) return res.status(requiredFailed.status).json(requiredFailed.body);
    const saved = await replacePurchaseDraft({
      gymId,
      memberId,
      memberName: member.name,
      memberEmail: member.email ?? '',
      productId: Number(draft.product_id),
      promotionIds,
      directAdjustment: discount.adjustment,
      staff: { actorName: resolveRequestActor(tenantCtx) ?? member.name },
      assignedMemberInput: body.assigned_member_id !== undefined ? body.assigned_member_id : (draft.assigned_member_id ?? null),
      quantity,
      // #3636: a Promotion the draft already holds (an association included) stays acceptable.
      associatePromotionIds: [...held],
    }, purchaseId);
    if (!saved) return res.status(404).json({ error: 'Draft not found' });
    recordAudit(req, {
      action: 'update', entityType: 'member', entityId: memberId,
      previous: { product_purchase_draft: purchaseId },
      next: { product_purchase_draft: saved.purchaseId, product_id: Number(draft.product_id), direct_adjustment: discount.adjustment, quantity },
    });
    res.json({ kind: 'one_time_draft', ...saved });
  } catch (err: any) {
    if (err instanceof PurchaseRefused) {
      const { status, ...b } = purchaseBlockResponse(err.block);
      return res.status(status).json(b);
    }
    if (err instanceof PricingRefused) {
      const { status, ...b } = pricingRefusalResponse(err.refusal);
      return res.status(status).json(b);
    }
    if (err instanceof PromotionRefused) {
      return res.status(409).json({ error: 'promotion_not_applicable', message: 'This promotion is not available for this product' });
    }
    if (err instanceof AssigneeRefused) return res.status(400).json({ error: err.code, message: err.message });
    if (err?.status === 404) return res.status(404).json({ error: err.message });
    next(err);
  }
});

/** #1657 stage 2 — Cancel: a hard delete of this member's own draft, nothing else. */
memberProductPurchasesRouter.delete('/:purchaseId', requireModuleWrite('MEMBERS'), async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  const memberId = memberIdOf(req);
  const purchaseId = parseInt(String(req.params.purchaseId), 10);
  try {
    if (!(await loadMember(gymId, memberId))) return res.status(404).json({ error: 'Member not found' });
    if (!Number.isInteger(purchaseId) || purchaseId <= 0) return res.status(404).json({ error: 'Draft not found' });
    const removed = await deletePurchaseDraft(gymId, memberId, purchaseId);
    if (!removed) return res.status(404).json({ error: 'Draft not found' });
    recordAudit(req, {
      action: 'delete', entityType: 'member', entityId: memberId,
      previous: { product_purchase_draft: purchaseId },
    });
    res.json({ id: purchaseId, deleted: true });
  } catch (err) { next(err); }
});

/**
 * #1693 — POST /members/:memberId/product-purchases/:id/cancel
 *
 * Records the cancellation day of a completed (`active`) one-time purchase. It
 * never moves `valid_until`: the member keeps what they paid for through the end
 * date; a purchase with no defined validity ends the day it is cancelled.
 * Idempotent — a repeat returns the stored dates untouched. `status` is not
 * changed (`cancelled` there means the payment never completed).
 */
memberProductPurchasesRouter.post('/:id/cancel', requireModuleWrite('MEMBERS'), async (req, res, next) => {
  const tenantCtx = getTenantContext(req);
  const { gymId } = tenantCtx;
  const memberId = memberIdOf(req);
  const id = parseInt(String(req.params.id), 10);
  if (!Number.isInteger(memberId) || memberId <= 0 || !Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ error: 'Invalid id' });
  }
  try {
    const member = await loadMember(gymId, memberId);
    if (!member) return res.status(404).json({ error: 'Member not found' });
    const result = await db.transaction(async (tx) => {
      // #2126 stage 3q / 5b — the purchase is locked first (a repeat cancel waits
      // here); what the route decides on — status, validity, cancellation day —
      // is then read from the Product snapshot tables.
      if (!(await lockPurchase(tx, gymId, memberId, id))) return { status: 404 as const };
      const { rows } = await tx.query<any>(
        `SELECT mp.status, DATE_FORMAT(mp.valid_until, '%Y-%m-%d') AS valid_until,
                DATE_FORMAT(mp.cancelled_on, '%Y-%m-%d') AS cancelled_on, g.time_zone
           FROM ${MEMBER_PURCHASE_SNAPSHOTS_SQL} mp JOIN gyms g ON g.id = mp.gym_id
          WHERE mp.id = ?`,
        [...memberPurchaseSnapshotParams(gymId, memberId), id],
      );
      const row = rows[0];
      if (!row) return { status: 404 as const };
      if (row.status !== 'active') return { status: 409 as const };
      if (row.cancelled_on) return { status: 200 as const, changed: false, row };
      // #4206: a paid Merchandise purchase still awaiting delivery is cancelled only with the staff
      // member's confirmation that its remaining units will not be delivered; its delivery is
      // then Closed in the same transaction (nothing about its payment moves).
      const remaining = await openDeliveryRemaining(tx, gymId, memberId, id);
      if (remaining != null && req.body?.confirm_close_delivery !== true) {
        return { status: 'confirm' as const, remaining };
      }
      const today = DateTime.now().setZone(resolveTimeZone(row.time_zone)).toISODate()!;
      const validUntil = endDateOnCancel(row.valid_until, today);
      const actor = resolveRequestActor(tenantCtx) ?? member.name;
      await updatePurchase(
        tx, gymId, id, { cancelledOn: today, validUntil }, actor, { whenNotCancelled: true });
      const undelivered = remaining == null ? null : await closeDeliveryOnCancel(tx, gymId, memberId, id, actor);
      return {
        status: 200 as const, changed: true,
        row: { cancelled_on: today, valid_until: validUntil, delivery_status: undelivered == null ? undefined : 'closed', undelivered },
      };
    });
    if (result.status === 404) return res.status(404).json({ error: 'Purchase not found' });
    if (result.status === 409) return res.status(409).json({ error: 'not_active', message: 'Only a completed purchase can be cancelled' });
    if (result.status === 'confirm') {
      return res.status(409).json({
        error: 'delivery_close_confirmation_required', code: 'delivery_close_confirmation_required',
        message: `${result.remaining} item(s) are still pending delivery; cancelling closes the delivery`,
        remaining_quantity: result.remaining,
      });
    }
    if (result.changed) {
      recordAudit(req, {
        action: 'cancel', entityType: 'member', entityId: memberId,
        next: {
          product_purchase: id, cancelled_on: result.row.cancelled_on, valid_until: result.row.valid_until,
          ...(result.row.delivery_status ? { delivery_status: 'closed', undelivered_quantity: result.row.undelivered } : {}),
        },
      });
    }
    res.json({
      id, cancelled_on: result.row.cancelled_on, valid_until: result.row.valid_until,
      ...('delivery_status' in result.row && result.row.delivery_status ? { delivery_status: result.row.delivery_status } : {}),
    });
  } catch (err) {
    next(err);
  }
});

/**
 * #4206 — GET /members/:memberId/product-purchases/:id/deliveries
 *
 * A Merchandise purchase's Delivery History (oldest first) with its summary: purchased, delivered
 * (the sum of its delivery entries) and remaining. 404 for a purchase that has no delivery.
 */
memberProductPurchasesRouter.get('/:id/deliveries', async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  const memberId = memberIdOf(req);
  const id = parseInt(String(req.params.id), 10);
  try {
    if (!(await loadMember(gymId, memberId))) return res.status(404).json({ error: 'Member not found' });
    if (!Number.isInteger(id) || id <= 0) return res.status(404).json({ error: 'Purchase not found' });
    const history = await loadDeliveryHistory(gymId, memberId, id);
    if (!history) return res.status(404).json({ error: 'No delivery for this purchase', code: 'not_deliverable' });
    res.json(history);
  } catch (err) { next(err); }
});

/**
 * #4206 — POST /members/:memberId/product-purchases/:id/deliveries
 *
 * Deliver: `{ mode: 'complete' | 'partial', quantity?, expected_delivered_quantity }`. Records one
 * delivery entry and moves the Delivery Status (`decideDelivery()`); a stale or repeated submission
 * (`expected_delivered_quantity` no longer the delivered quantity) is a 409 and records nothing.
 */
memberProductPurchasesRouter.post('/:id/deliveries', requireModuleWrite('MEMBERS'), async (req, res, next) => {
  const tenantCtx = getTenantContext(req);
  const { gymId } = tenantCtx;
  const memberId = memberIdOf(req);
  const id = parseInt(String(req.params.id), 10);
  try {
    const member = await loadMember(gymId, memberId);
    if (!member) return res.status(404).json({ error: 'Member not found' });
    if (!Number.isInteger(id) || id <= 0) return res.status(404).json({ error: 'Purchase not found' });
    const actor = resolveRequestActor(tenantCtx) ?? member.name;
    const body = req.body ?? {};
    const outcome = await db.transaction((tx) => recordDelivery(tx, gymId, memberId, id, {
      mode: body.mode, quantity: body.quantity, expected_delivered_quantity: body.expected_delivered_quantity,
    }, actor));
    if (!outcome.ok) return res.status(outcome.http).json({ error: outcome.message, code: outcome.code });
    recordAudit(req, {
      action: 'deliver', entityType: 'member', entityId: memberId,
      next: { product_purchase: id, ...outcome.summary },
    });
    res.status(201).json({ id, ...outcome.summary });
  } catch (err) { next(err); }
});

/**
 * #4206 — POST /members/:memberId/product-purchases/:id/delivery/close
 *
 * Close Delivery: `{ expected_delivered_quantity }`. Records a closure entry naming the units left
 * undelivered and sets the Delivery Status to Closed. Touches no payment, Billing Event or refund.
 */
memberProductPurchasesRouter.post('/:id/delivery/close', requireModuleWrite('MEMBERS'), async (req, res, next) => {
  const tenantCtx = getTenantContext(req);
  const { gymId } = tenantCtx;
  const memberId = memberIdOf(req);
  const id = parseInt(String(req.params.id), 10);
  try {
    const member = await loadMember(gymId, memberId);
    if (!member) return res.status(404).json({ error: 'Member not found' });
    if (!Number.isInteger(id) || id <= 0) return res.status(404).json({ error: 'Purchase not found' });
    const actor = resolveRequestActor(tenantCtx) ?? member.name;
    const outcome = await db.transaction((tx) =>
      closeDelivery(tx, gymId, memberId, id, req.body?.expected_delivered_quantity, actor));
    if (!outcome.ok) return res.status(outcome.http).json({ error: outcome.message, code: outcome.code });
    recordAudit(req, {
      action: 'close_delivery', entityType: 'member', entityId: memberId,
      next: { product_purchase: id, ...outcome.summary },
    });
    res.json({ id, ...outcome.summary });
  } catch (err) { next(err); }
});
