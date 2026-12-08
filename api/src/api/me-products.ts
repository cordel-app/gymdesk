import { startCheckoutDeadline } from './checkout-deadline';
import { resolvePayerFor } from './payer-resolution';
import { expireCarts } from './cart-expiry';
import { recordPaymentAttempt } from './payment-attempt';
import { originOf } from '../domain/itemOrigin';
import { insertPurchase, insertPurchasePromotion, deletePurchase, lockPurchase, updatePurchase } from './purchase-writer';
import { checkoutNameStillHolds, nameCheckoutFromContents, planCheckoutPurchase, splitOffCheckout } from './purchases';
import { DateTime } from 'luxon';
import { computeValidUntil } from '../domain/productValidity';
import { resolveTimeZone } from '../domain/homeDashboard';
import { SYSTEM_ACTOR } from '../domain/auditActor';
import { ownPurchaseEndDate, ownPurchaseState, pastOwnPurchaseEndDate, type OwnPurchaseState } from '../domain/memberOwnPurchases';
import { loadMemberPurchases } from './member-product-promotions';
import {
  MEMBER_PURCHASE_SNAPSHOTS_SQL, memberPurchaseSnapshotParams, purchaseSnapshotsSql, purchaseSnapshotParams,
} from './purchase-snapshots';
// #1121 stages 1 and 2 — the I/O half of the member's own Products: what
// `GET /me/products` answers, and what `POST /me/products/:id/purchase` does.
//
// The split is `me-billing-forecast.ts`' (#1123): the rules live in
// `domain/memberProductCatalogue.ts` (which Products a member may be shown) and
// `domain/memberProductPurchase.ts` (what buying one means), both pure and
// assertable, and this file is the queries, the provider call and the writes.
// There is deliberately nothing else in it — no second predicate, no ordering
// rule of its own and no price arithmetic:
//
//  - the **predicate** is the catalogue module's, and the purchase route reads
//    the Product through the very same fragment, because a member must not be
//    able to buy what they cannot be shown;
//  - the **price** is `computePriceFields()`' (`api/src/api/products.ts`), the
//    one gross-up every other surface quotes (#817: the arithmetic is the
//    server's, never a page's), with the stored amount as the fallback for a
//    gym that has configured no tax rate — exactly `grossBenefitUnitPrice()`'s
//    rule, for the same reason. It is also the figure that is charged and the
//    figure the purchase snapshot keeps;
//  - the **member is never named by the request** (#1036's rule): the routes
//    resolve the caller through `resolveMemberId()` and every statement here is
//    constrained on `(gym_id, member_id)`.

import { payerCheckoutUrl } from './checkout-url';
import { violatesOnePerMember } from './one-per-member';
import { resolveAssignedMember } from './product-assignee';
import crypto from 'crypto';
import { db, type Tx } from '../infra/db';
import { attachTranslations as attachServiceTranslations } from './professional-service-translations';
import { getPaymentProvider } from '../payments';
import { toMinorUnits } from '../payments/money';
import { withPurposeParam } from '../domain/storedCards';
import { computePriceFields } from './products';
import {
  type MemberProduct,
  memberProductCatalogueParams,
  memberProductCatalogueSql,
  shapeMemberProduct,
  staffProductCatalogueSql,
} from '../domain/memberProductCatalogue';
import {
  type PricingRefusal,
  priceProductPurchase,
} from '../domain/productPurchasePricing';
import {
  type ProductPurchaseFields,
  type PurchaseBlock,
  PENDING_PURCHASE_STATUS,
  IN_CART_PURCHASE_STATUS,
  PRODUCT_PURCHASE_SOURCE,
  describeProductPurchase,
  productPurchaseBlock,
  purchaseSnapshot,
} from '../domain/memberProductPurchase';
import {
  type AppliedPromotion,
  type MemberProductPromotionOffer,
} from '../domain/memberProductPromotion';
import {
  loadAppliedPromotions,
  loadPromotionOffers,
} from './member-product-promotions';
import { productPurchaseEventNameFor } from './billing-event-name';
import { recordBillingEventCreatedAudit } from './billing-event-audit';

/**
 * A catalogue row plus what this member has done about it (stage 2, §6) and
 * what their gym is currently offering on it (#1118 §4).
 *
 * `promotions` is what may still be applied; `applied_promotion` is the
 * snapshot of the one a live purchase was actually made under, read from
 * `member_products_oneoff_promotion_snapshot` and never from the live Promotion (§13).
 */
export interface PromotionMedia {
  description: string | null;
  image_url: string | null;
  image_full_url: string | null;
}
export type MemberCatalogueProduct = MemberProduct & ProductPurchaseFields & {
  /** #2609 stage 2 — `shared` Products are the family's and take no recipient. */
  sharing_type: string;
  promotions: (MemberProductPromotionOffer & PromotionMedia)[];
  applied_promotion: (AppliedPromotion & PromotionMedia) | null;
};

/**
 * #1189 stage 4 — narrow the catalogue to Products that grant sessions of the
 * named Professional Services (the ones a refused booking said would unlock it).
 * It only ever *narrows* the one catalogue predicate; it never widens it, so a
 * member still cannot be shown what they cannot buy.
 */
function professionalServiceFilterSql(ids: number[]): string {
  if (ids.length === 0) return '';
  const marks = ids.map(() => '?').join(', ');
  return `AND EXISTS (SELECT 1 FROM product_professional_services pps
                       WHERE pps.product_id = p.id AND pps.professional_service_id IN (${marks}))`;
}

/** The columns both reads project — the catalogue's own, plus its tax rate. */
export const PRODUCT_COLUMNS = `
  p.id, p.name, p.description, p.type, p.units,
  p.billing_frequency, p.amount, p.currency, p.charge_type_id,
  p.tax_behavior, p.validity_days, p.image_url, p.image_thumbnail_url, p.sharing_type,
  p.one_time_purchase,
  tr.rate_percent AS tax_rate_percent`;

/**
 * Every Product of the gym a member may be shown, in the order staff set in the
 * Admin's Products section (#3990, `products.position`), with the state of their
 * own purchases of each and the Promotions on offer for it.
 *
 * The purchase states are a second statement rather than a join with an
 * aggregate: a member has at most a handful of live purchases, so one indexed
 * read of their own rows is cheaper to understand than a `GROUP_CONCAT` over
 * the catalogue — and it keeps the catalogue query exactly what stage 1 wrote.
 * The offers (#1118 §4) are a third, for the same reason and because they are
 * `domain/memberProductPromotion.ts`' rule rather than the catalogue's: the
 * Products a member may see is still the one predicate stage 1 wrote, with no
 * knowledge of Promotions in it.
 */
export async function memberProductCatalogue(
  gymId: string,
  memberId: number,
  professionalServiceIds: number[] = [],
): Promise<MemberCatalogueProduct[]> {
  const [{ rows }, purchases] = await Promise.all([
    db.query<any>(
      `SELECT ${PRODUCT_COLUMNS}
       FROM products p
       LEFT JOIN tax_rates tr ON tr.id = p.tax_rate_id
       WHERE p.gym_id = ? AND ${memberProductCatalogueSql('p')}
       ${professionalServiceFilterSql(professionalServiceIds)}
       -- #3990: the order staff set in the Admin's Products section.
       ORDER BY p.position ASC, p.id ASC`,
      [gymId, ...memberProductCatalogueParams(), ...professionalServiceIds],
    ),
    loadLivePurchases(gymId, memberId),
  ]);

  const items = rows.map((row: any) => shapeMemberProduct(row, grossPrice(row)));
  const [offers, applied] = await Promise.all([
    loadPromotionOffers(gymId, memberId, items.map((item) => ({
      id: item.id,
      type: item.type,
      billing_frequency: item.billing_frequency,
      price_incl_tax: item.price_incl_tax,
    })), { memberFacing: true }),
    loadAppliedPromotions(
      gymId,
      [...purchases.values()].map((rowsForProduct) => rowsForProduct.map((r) => r.id)).flat(),
    ),
  ]);

  // #2424 — the Promotions' own picture and description, read from the live row
  // (an image is not part of what was agreed, so it is not in any snapshot).
  const promotionIds = new Set<number>();
  for (const list of offers.values()) for (const o of list) promotionIds.add(o.promotion_id);
  for (const a of applied.values()) promotionIds.add(a.promotion_id);
  const media = await loadPromotionMedia(gymId, [...promotionIds]);
  const withMedia = <T extends { promotion_id: number }>(p: T) => ({
    ...p,
    ...(media.get(p.promotion_id) ?? { description: null, image_url: null, image_full_url: null }),
  });

  return items.map((item, i) => {
    const own = purchases.get(item.id) ?? [];
    const purchase = describeProductPurchase(item, own.map((r) => r.status));
    // The live purchase this state is about, in `purchaseStateFor()`'s own
    // precedence — a checkout in flight outranks a completed purchase — so the
    // card cannot report one state and the Promotion of another.
    const live = own.find((r) => r.status === 'pending_payment')
      ?? own.find((r) => r.status === 'active')
      ?? null;
    return {
      ...item,
      ...purchase,
      // #2609 stage 2: a shared Product is the family's and offers no recipient choice.
      sharing_type: rows[i]?.sharing_type ?? 'individual',
      // A Product the member already holds or is paying for is not on offer
      // again: the Buy action is gone (§6), so an *Apply promotion* beside it
      // would act on nothing.
      promotions: (purchase.purchase_state === 'available' ? offers.get(item.id) ?? [] : []).map(withMedia),
      applied_promotion: live && applied.get(live.id) ? withMedia(applied.get(live.id)!) : null,
    };
  });
}

/**
 * #2905 — the Professional Services the Add Product catalogue may be narrowed
 * by: every service active for the gym (the rule `validateProfessionalServiceIds()`
 * applies to a new link) that at least one Product the member may be shown is
 * linked to. A service no visible Product grants is left out, since choosing it
 * could only answer an empty list. Read from the **unfiltered** catalogue, so the
 * options do not shrink while a filter is applied. Names are in the request's
 * locale, falling back to the base text (#2110).
 */
export async function memberProductServiceFilters(
  gymId: string,
  locale: string,
): Promise<Array<{ id: number; name: string }>> {
  const { rows } = await db.query<any>(
    `SELECT DISTINCT ps.id, ps.name, ps.description
       FROM professional_services ps
       JOIN product_professional_services pps ON pps.professional_service_id = ps.id
       JOIN products p ON p.id = pps.product_id
       LEFT JOIN gym_professional_services gps
         ON gps.professional_service_id = ps.id AND gps.gym_id = ?
      WHERE p.gym_id = ? AND ${memberProductCatalogueSql('p')}
        AND (ps.gym_id IS NULL OR ps.gym_id = ?) AND ps.deleted_at IS NULL
        AND COALESCE(gps.status, 'active') = 'active'`,
    [gymId, gymId, ...memberProductCatalogueParams(), gymId],
  );
  const localized = await attachServiceTranslations(
    rows.map((r: any) => ({ id: Number(r.id), name: String(r.name), description: r.description ?? null })),
    locale,
  );
  return localized
    .map((s) => ({ id: s.id, name: s.display_name }))
    .sort((a, b) => a.name.localeCompare(b.name, locale));
}

/** #2424 — a Promotion's description and pictures (thumbnail first, master for the preview). */
async function loadPromotionMedia(gymId: string, ids: number[]) {
  const out = new Map<number, { description: string | null; image_url: string | null; image_full_url: string | null }>();
  if (ids.length === 0) return out;
  const { rows } = await db.query<any>(
    `SELECT id, description, image_url, image_thumbnail_url FROM promotions
      WHERE gym_id = ? AND id IN (${ids.map(() => '?').join(',')})`,
    [gymId, ...ids],
  );
  for (const r of rows) {
    out.set(Number(r.id), {
      description: r.description ?? null,
      image_url: r.image_thumbnail_url ?? r.image_url ?? null,
      image_full_url: r.image_url ?? null,
    });
  }
  return out;
}

/**
 * Each live (non-cancelled) purchase this member holds, by Product.
 *
 * It carries the row ids as well as the statuses, because the catalogue reports
 * the Promotion a live purchase was made under beside its state (§5's "the
 * Promotion is shown as applied"), and that snapshot is keyed on the purchase.
 */
async function loadLivePurchases(
  gymId: string,
  memberId: number,
): Promise<Map<number, { id: number; status: string }[]>> {
  const { rows } = await db.query<{ id: number; product_id: number; status: string }>(
    // #2126 stage 3: read from the Product snapshot tables (a purchase is in exactly one of the
    // two); `source_id` is the purchase id the Promotion snapshot is keyed on.
    `SELECT id, product_id, status FROM (
       SELECT source_id AS id, product_id, status FROM product_session_snapshots
        WHERE gym_id = ? AND member_id = ? AND status IN ('pending_payment', 'active')
       UNION ALL
       SELECT source_id AS id, product_id, status FROM product_oneoff_snapshots
        WHERE gym_id = ? AND member_id = ? AND status IN ('pending_payment', 'active')
     ) p ORDER BY id DESC`,
    [gymId, memberId, gymId, memberId],
  );
  const byProduct = new Map<number, { id: number; status: string }[]>();
  for (const row of rows) {
    const key = Number(row.product_id);
    const list = byProduct.get(key) ?? [];
    list.push({ id: Number(row.id), status: row.status });
    byProduct.set(key, list);
  }
  return byProduct;
}

/** The VAT-inclusive price of one catalogue row, or `null` for an unpriced one. */
export function grossPrice(row: any): number | null {
  if (row.amount == null) return null;
  const { amount_incl_tax } = computePriceFields(row);
  return amount_incl_tax ?? Number(row.amount);
}

export interface StartPurchaseInput {
  gymId: string;
  memberId: number;
  memberName: string;
  memberEmail: string;
  productId: number;
  /** #1480: the member's own request language (the payer is the caller). */
  requestLocale?: string | null;
  /** #1118 §5 — the Promotion the member applied, if they applied one. */
  promotionId?: number | null;
  /**
   * #1521 — every Promotion applied, in the order they price the running
   * figure. Takes precedence over `promotionId`.
   */
  promotionIds?: number[];
  /**
   * #1521 — an Admin's direct discount, a percentage of the VAT-inclusive
   * price after Promotions. Only the staff route ever passes it.
   */
  directDiscountPercent?: number | null;
  /** #3020 stage 5 — how many (a Sessions Product: packages); absent = 1. The charge is the unit price times it. */
  quantity?: number;
  /**
   * #3636 — Promotions that may be recorded on this purchase even where their grant is
   * *No promotion* (price unchanged): a mandatory Product the Promotion adds, or a draft that
   * already holds such an association. Staff paths only.
   */
  associatePromotionIds?: readonly number[];
  /**
   * #1521 — the purchase is being made by staff for this member: the Product is
   * read through the staff catalogue and `actorName` is the creator recorded.
   */
  staff?: { actorName: string };
  /**
   * #1657 stage 2 — the staff draft this payment starts from. The draft is
   * deleted in the same transaction that writes the pending purchase, so it is
   * promoted rather than duplicated; it is never touched when the provider or
   * the pricing refuses.
   */
  fromDraftId?: number;
  /**
   * #2609 — the family member the Product is for, as the request named it (raw:
   * absent or `null` is the purchaser). Judged by `resolveAssignedMember()` inside
   * `resolvePurchase()`, so every path stores the same answer.
   */
  assignedMemberInput?: unknown;
}

export interface StartPurchaseResult {
  /** The `member_products_oneoff_snapshot` row created, pending its payment. */
  purchaseId: number;
  /** The hosted page the member types their card on; `null` when nothing is owed (`completed`). */
  checkoutUrl: string | null;
  amount: number;
  currency: string;
  /** #3082: a €0.00 purchase (a waived Product) is complete at once — no payment, no hosted page. */
  completed?: boolean;
}

/** Thrown for a Product this member may not buy; the route answers its body. */
export class PurchaseRefused extends Error {
  constructor(readonly block: PurchaseBlock) {
    super(block);
  }
}

/**
 * Thrown for a Promotion the member named that is no longer on offer for this
 * Product — expired, switched off, re-configured, or never theirs to apply.
 *
 * It is a refusal rather than a silent fall-back to the regular price, because
 * the member is looking at a Final price they chose: charging a different one
 * without saying so is the one outcome §8's "must always be able to see the
 * actual final price before completing the purchase" rules out.
 */
export class PromotionRefused extends Error {
  constructor() {
    super('promotion_not_applicable');
  }
}

/** #1521 — the stack of Promotions and discount the purchase asked for cannot be priced. */
export class PricingRefused extends Error {
  constructor(readonly refusal: PricingRefusal) {
    super(refusal);
  }
}

/** MySQL: ER_DUP_ENTRY — the pending-purchase key losing a race. */
const ER_DUP_ENTRY = 1062;

/** What a purchase is priced and frozen as, before anything is written. */
async function resolvePurchase(input: StartPurchaseInput, ignoreDraftId?: number) {
  const catalogueSql = input.staff ? staffProductCatalogueSql('p') : memberProductCatalogueSql('p');
  const catalogueParams = input.staff ? [] : memberProductCatalogueParams();
  const { rows } = await db.query<any>(
    `SELECT ${PRODUCT_COLUMNS}
     FROM products p
     LEFT JOIN tax_rates tr ON tr.id = p.tax_rate_id
     WHERE p.gym_id = ? AND p.id = ? AND ${catalogueSql}`,
    [input.gymId, input.productId, ...catalogueParams],
  );
  if (!rows[0]) {
    throw Object.assign(new Error('Product not found'), { status: 404 });
  }
  const row = rows[0];
  const item = shapeMemberProduct(row, grossPrice(row));
  const taxRate = row.tax_rate_percent == null ? null : Number(row.tax_rate_percent);
  const actorName = input.staff?.actorName ?? input.memberName;

  const pending = await hasPendingPurchase(input.gymId, input.memberId, input.productId);
  // #1657: staff hold at most one draft per Product; a payment started *from*
  // that draft is the one place it is expected.
  // #3274: a cart past its two hours is gone (as a whole) before its purchase can block a new one.
  if (input.staff) await expireCarts({ gymId: input.gymId, ownerMemberId: input.memberId });
  if (input.staff && (await hasDraftPurchase(input.gymId, input.memberId, input.productId, ignoreDraftId))) {
    throw new PurchaseRefused('draft_exists');
  }
  // #2607: a One per Member Product is refused while the member holds one (checked in the
  // statement that already scopes the gym; the row's own flag is read here, not trusted from the client).
  if (await violatesOnePerMember(db, input.gymId, input.memberId, input.productId)) {
    throw new PurchaseRefused('one_per_member');
  }
  // #1864: holding the Product already is no reason to refuse; each purchase is its own row.
  const block = productPurchaseBlock(item, pending);
  if (block) throw new PurchaseRefused(block);
  // #3625: a One-time purchase Product is bought once in total — a paid purchase (whatever its
  // validity or a later cancellation) refuses another; an unpaid or abandoned one does not.
  if (Boolean(row.one_time_purchase) && (await hasCompletedPurchase(input.gymId, input.memberId, input.productId))) {
    throw new PurchaseRefused('already_purchased');
  }
  // #2609: who the Product is for — the purchaser, or a member of their family; nothing for a shared one.
  const assignedMemberId = await resolveAssignedMember(db, input.gymId, input.memberId, input.productId, input.assignedMemberInput);

  // #1118 §5 / #1521 — what was applied, re-read and re-priced now. Every
  // Promotion is re-resolved through the loader that produced the offer, and
  // the whole stack is priced by the one pure module, so the charge is the
  // figure the quote showed or the purchase is refused.
  const promotionIds = input.promotionIds
    ?? (input.promotionId ? [input.promotionId] : []);
  const offers = promotionIds.length > 0
    ? (await loadPromotionOffers(input.gymId, input.memberId, [{
      id: item.id,
      type: item.type,
      billing_frequency: item.billing_frequency,
      price_incl_tax: item.price_incl_tax,
    }], {
      associate: new Set(input.associatePromotionIds ?? []),
      // #3620: a member's own purchase may apply only a Public Promotion.
      memberFacing: !input.staff,
    })).get(item.id) ?? []
    : [];
  const chosen: MemberProductPromotionOffer[] = [];
  for (const id of promotionIds) {
    const offer = offers.find((o) => o.promotion_id === id);
    if (!offer) throw new PromotionRefused();
    chosen.push(offer);
  }
  const priced = priceProductPurchase({
    listPrice: item.price_incl_tax,
    promotions: chosen.map((o) => ({
      promotion_id: o.promotion_id,
      promotion_name: o.promotion_name,
      action: o.action,
      value: o.value,
      duration_cycles: o.duration_cycles,
      stackable: o.stackable,
    })),
    directDiscountPercent: input.directDiscountPercent ?? null,
  });
  if (!priced.ok) throw new PricingRefused(priced.refusal);
  const price = priced.price;

  const snapshot = purchaseSnapshot({
    name: item.name,
    type: item.type,
    billing_frequency: item.billing_frequency,
    units: item.units,
    price_incl_tax: price.final_price,
    currency: item.currency,
    tax_rate_percent: taxRate,
    quantity: input.quantity ?? 1,
  });

  return { row, snapshot, price, actorName, assignedMemberId };
}

/**
 * #1657 stage 2 — staff **Save** of a one-time Product: the purchase row and
 * its Promotion snapshots in `draft`, with no payment request, no Billing
 * Event and no provider call. Priced and frozen exactly as a paid purchase is,
 * so the draft shows what Pay will charge; Pay re-resolves it anyway.
 */
export async function saveProductPurchaseDraft(
  input: StartPurchaseInput,
): Promise<{ purchaseId: number; amount: number; currency: string }> {
  const resolved = await resolveDraftPurchase(input);
  const purchaseId = await db.transaction((tx) => writeDraftPurchase(tx, input, resolved));
  return { purchaseId, amount: resolved.snapshot.amount, currency: resolved.snapshot.currency };
}

/**
 * #2746 stage 1 — the two halves of `saveProductPurchaseDraft()`, so a member's
 * cart can write the draft inside its Draft Product Set's own transaction: the
 * read and pricing (outside any transaction, the very `resolvePurchase()` a paid
 * purchase runs) and the write (the record, its snapshot and its Promotions).
 */
export async function resolveDraftPurchase(input: StartPurchaseInput, ignoreDraftId?: number) {
  return resolvePurchase(input, ignoreDraftId);
}

export async function writeDraftPurchase(
  tx: Tx,
  input: StartPurchaseInput,
  resolved: Awaited<ReturnType<typeof resolvePurchase>>,
): Promise<number> {
  const { row, snapshot, price, actorName, assignedMemberId } = resolved;
  const id = await insertPurchase(tx, {
    gymId: input.gymId, memberId: input.memberId, productId: input.productId, status: IN_CART_PURCHASE_STATUS,
    productName: snapshot.product_name, productType: snapshot.product_type,
    billingFrequency: snapshot.billing_frequency, units: snapshot.units,
    amount: snapshot.amount, unitAmount: snapshot.unit_amount, quantity: snapshot.quantity,
          currency: snapshot.currency, taxRatePercent: snapshot.tax_rate_percent,
    listPrice: price.list_price, directDiscountPercent: price.direct_discount_percent,
    directDiscountAmount: price.direct_discount_amount,
    // #1693: the validity agreed now; a staff draft's `/pay` re-resolves it anyway.
    validityDays: row.validity_days == null ? null : Number(row.validity_days),
    origin: originOf(!!input.staff), assignedMemberId, createdBy: actorName,
    paymentRequestId: null, billingEventId: null,
  });
  for (const step of price.promotions) {
    await insertPurchasePromotion(tx, input.gymId, id, snapshot.product_type, step);
  }
  return id;
}

/**
 * #1657 stage 2 — **Cancel** of a draft: a hard delete, restricted to this
 * member's own `draft` row so it can never reach a pending or paid purchase.
 */
export async function deletePurchaseDraft(
  gymId: string,
  memberId: number,
  purchaseId: number,
): Promise<boolean> {
  return db.transaction(async (tx) => {
    // #2126 stage 3r / 5b — the purchase is locked first (a repeat cancel waits
    // here); whether it is still a draft is then read from the snapshot.
    if (!(await lockPurchase(tx, gymId, memberId, purchaseId))) return false;
    const { rows } = await tx.query<{ id: number }>(
      `SELECT mp.id FROM ${MEMBER_PURCHASE_SNAPSHOTS_SQL} mp WHERE mp.id = ? AND mp.status = ?`,
      [...memberPurchaseSnapshotParams(gymId, memberId), purchaseId, IN_CART_PURCHASE_STATUS],
    );
    if (!rows[0]) return false;
    await deletePurchase(tx, gymId, purchaseId, { memberId, status: IN_CART_PURCHASE_STATUS });
    return true;
  });
}

/**
 * #3070 — **Edit** of a staff one-time draft: its Promotions, direct discount and assignee are
 * changed by re-resolving and re-pricing the offer exactly as a fresh Save does, and the draft is
 * replaced in one transaction (a refused offer leaves the old draft untouched). Only this member's
 * own `in_cart` row can be replaced, so a pending or paid purchase is never reachable. The
 * replacement is a new draft row, so its cart clock starts again.
 */
export async function replacePurchaseDraft(
  input: StartPurchaseInput,
  purchaseId: number,
): Promise<{ purchaseId: number; amount: number; currency: string } | null> {
  const resolved = await resolveDraftPurchase(input, purchaseId);
  return db.transaction(async (tx) => {
    if (!(await lockPurchase(tx, input.gymId, input.memberId, purchaseId))) return null;
    const { rows } = await tx.query<{ id: number }>(
      `SELECT mp.id FROM ${MEMBER_PURCHASE_SNAPSHOTS_SQL} mp WHERE mp.id = ? AND mp.status = ?`,
      [...memberPurchaseSnapshotParams(input.gymId, input.memberId), purchaseId, IN_CART_PURCHASE_STATUS],
    );
    if (!rows[0]) return null;
    await deletePurchase(tx, input.gymId, purchaseId, { memberId: input.memberId, status: IN_CART_PURCHASE_STATUS });
    const id = await writeDraftPurchase(tx, input, resolved);
    return { purchaseId: id, amount: resolved.snapshot.amount, currency: resolved.snapshot.currency };
  });
}

/** One draft of this Product for this member, other than `ignoreId`. */
async function hasDraftPurchase(
  gymId: string,
  memberId: number,
  productId: number,
  ignoreId?: number,
): Promise<boolean> {
  // #2126 stage 3f: read from the Product snapshot tables (stage 2's dual-write keeps them equal).
  const { rows } = await db.query<{ id: number }>(
    `SELECT mp.id FROM ${MEMBER_PURCHASE_SNAPSHOTS_SQL} mp
      WHERE mp.product_id = ? AND mp.status = ?
      LIMIT 2`,
    [...memberPurchaseSnapshotParams(gymId, memberId), productId, IN_CART_PURCHASE_STATUS],
  );
  return rows.some((r) => Number(r.id) !== ignoreId);
}

/**
 * Starts a purchase: the provider-side payment, the `payment_requests` row that
 * carries its page token, and the `member_products_oneoff_snapshot` row the webhook completes.
 *
 * Four things about it are the rule rather than the implementation.
 *
 *  - **The Product is read through the catalogue's own predicate**, so a
 *    `staff_only`, inactive or deleted Product is a 404 here exactly as it is
 *    absent there. Two spellings of "may this member see it" is how a member
 *    comes to buy something they were never offered.
 *  - **The amount is the quoted one.** `grossPrice()` is the same figure
 *    `GET /me/products` showed, converted once by `toMinorUnits()` at the
 *    provider boundary (CLAUDE.md: euros on our side, cents on theirs) — there
 *    is no second pricing path and nothing recomputes tax.
 *  - **The purchase row is written `pending_payment`, before the member pays.**
 *    A row created on the *return* from the hosted page would be lost whenever
 *    the member closed the tab, and a webhook retry would create a second one;
 *    created here, the webhook's own "already processed, skipping" guard plus
 *    `UNIQUE (payment_request_id)` make completion idempotent (#1118 §10).
 *  - **It commits both rows together.** A payment request with no purchase
 *    behind it would take the member's money for nothing identifiable, so the
 *    two INSERTs are one transaction and a lost race on the pending key
 *    (`ER_DUP_ENTRY`) is reported as the 409 the route would have answered.
 *  - **An applied Promotion is re-resolved here, not trusted from the client**
 *    (#1118 §5). The member names a `promotion_id`; this route asks
 *    `domain/memberProductPromotion.ts`' one rule again — through the very
 *    loader that produced the offer — and prices the charge from the answer, so
 *    a Promotion that expired or was re-configured between the quote and the
 *    Buy refuses the purchase instead of charging a price the gym no longer
 *    offers. The **snapshot is written in this same transaction** (§7): the
 *    application belongs to the purchase (§7 binds it to "the resulting
 *    purchase"), so there is nothing for it to hang off before one exists —
 *    which is also why tapping *Apply promotion* persists nothing and leaves no
 *    orphan rows behind every member who changes their mind.
 */
export async function startProductPurchase(
  input: StartPurchaseInput,
): Promise<StartPurchaseResult> {
  const { row, snapshot, price, actorName, assignedMemberId } = await resolvePurchase(input, input.fromDraftId);
  // #3288: the payment's description is the canonical name of the purchase it charges (planned
  // before either branch: the free one below names its purchase with it too).
  const checkoutPlan = await planCheckoutPurchase(db, input.gymId, input.fromDraftId == null ? [] : [input.fromDraftId]);

  // #3082: a Promotion that waives the Product leaves nothing to pay. The purchase completes in
  // this transaction: a paid Billing Event and no payment request, so no provider is called.
  if (!(snapshot.amount > 0)) {
    const payer = await resolvePayerFor(db, input.gymId, input.memberId);
    try {
      const purchaseId = await db.transaction(async (tx) => {
        // #3251: the checkout is the draft's purchase (a purchase of its own when its cart holds more).
        const cartId = input.fromDraftId == null ? null
          : await splitOffCheckout(tx, input.gymId, input.memberId, [input.fromDraftId], actorName, checkoutPlan.planned);
        // #3553: an Admin checkout of the whole cart takes the name planned from its line.
        if (cartId != null) await nameCheckoutFromContents(tx, input.gymId, cartId, { lineIds: [input.fromDraftId!] });
      if (cartId != null && !(await checkoutNameStillHolds(tx, input.gymId, cartId, checkoutPlan.name))) {
        throw Object.assign(new Error('The cart changed; read it again'), { status: 409, code: 'cart_changed' });
      }
        if (input.fromDraftId != null) {
          await deletePurchase(tx, input.gymId, input.fromDraftId, { memberId: input.memberId, status: IN_CART_PURCHASE_STATUS });
        }
        const eventName = await productPurchaseEventNameFor(
          tx, input.gymId, snapshot.product_name, new Date().toISOString().slice(0, 10));
        const { insertId: billingEventId } = await tx.query(
          `INSERT INTO billing_events
             (gym_id, member_id, payer_member_id, event_type, name, amount, charge_type_id, source, created_by)
           VALUES (?, ?, ?, 'product_purchase', ?, ?, ?, 'provider', ?)`,
          [input.gymId, input.memberId, payer.payerMemberId, eventName, '0.00', row.charge_type_id ?? null, actorName],
        );
        await recordBillingEventCreatedAudit(tx, input.gymId, Number(billingEventId));
        const id = await insertPurchase(tx, {
          gymId: input.gymId, memberId: input.memberId, productId: input.productId, status: PENDING_PURCHASE_STATUS,
          productName: snapshot.product_name, productType: snapshot.product_type,
          billingFrequency: snapshot.billing_frequency, units: snapshot.units,
          amount: snapshot.amount, unitAmount: snapshot.unit_amount, quantity: snapshot.quantity,
          currency: snapshot.currency, taxRatePercent: snapshot.tax_rate_percent,
          listPrice: price.list_price, directDiscountPercent: price.direct_discount_percent,
          directDiscountAmount: price.direct_discount_amount,
          validityDays: row.validity_days == null ? null : Number(row.validity_days),
          origin: originOf(!!input.staff), assignedMemberId, createdBy: actorName,
          paymentRequestId: null, billingEventId: Number(billingEventId), cartId,
        });
        for (const step of price.promotions) {
          await insertPurchasePromotion(tx, input.gymId, id, snapshot.product_type, step);
        }
        const { rows: gym } = await tx.query<any>('SELECT time_zone FROM gyms WHERE id = ?', [input.gymId]);
        const purchasedOn = DateTime.now().setZone(resolveTimeZone(gym[0]?.time_zone)).toISODate()!;
        await updatePurchase(
          tx, input.gymId, id,
          {
            status: 'active', purchasedAt: new Date(),
            validUntil: computeValidUntil({
              purchasedOn,
              validityDays: row.validity_days == null ? null : Number(row.validity_days),
              billingFrequency: snapshot.billing_frequency ?? null,
            }),
          },
          SYSTEM_ACTOR, { fromStatus: PENDING_PURCHASE_STATUS },
        );
        return id;
      });
      return { purchaseId, checkoutUrl: null, amount: 0, currency: snapshot.currency, completed: true };
    } catch (err: any) {
      if (err?.errno === ER_DUP_ENTRY) throw new PurchaseRefused('purchase_pending');
      throw err;
    }
  }

  // #4121 stage 2 — staff buy a one-time Product for the member to pay in the Members App: the
  // purchase is written Pending Payment and awaits the member's Pay (`payHandedOffCart()`), which
  // writes its Billing Event and first attempt. Nothing here calls a provider or writes either.
  if (input.staff) {
    try {
      const purchaseId = await db.transaction(async (tx) => {
        const cartId = input.fromDraftId == null ? null
          : await splitOffCheckout(tx, input.gymId, input.memberId, [input.fromDraftId], actorName, checkoutPlan.planned);
        if (cartId != null) await nameCheckoutFromContents(tx, input.gymId, cartId, { lineIds: [input.fromDraftId!] });
        if (input.fromDraftId != null) {
          await deletePurchase(tx, input.gymId, input.fromDraftId, { memberId: input.memberId, status: IN_CART_PURCHASE_STATUS });
        }
        const id = await insertPurchase(tx, {
          gymId: input.gymId, memberId: input.memberId, productId: input.productId, status: PENDING_PURCHASE_STATUS,
          productName: snapshot.product_name, productType: snapshot.product_type,
          billingFrequency: snapshot.billing_frequency, units: snapshot.units,
          amount: snapshot.amount, unitAmount: snapshot.unit_amount, quantity: snapshot.quantity,
          currency: snapshot.currency, taxRatePercent: snapshot.tax_rate_percent,
          listPrice: price.list_price, directDiscountPercent: price.direct_discount_percent,
          directDiscountAmount: price.direct_discount_amount,
          validityDays: row.validity_days == null ? null : Number(row.validity_days),
          origin: originOf(true), assignedMemberId, createdBy: actorName,
          paymentRequestId: null, billingEventId: null, cartId, plannedName: checkoutPlan.planned,
        });
        for (const step of price.promotions) {
          await insertPurchasePromotion(tx, input.gymId, id, snapshot.product_type, step);
        }
        return id;
      });
      return { purchaseId, checkoutUrl: null, amount: snapshot.amount, currency: snapshot.currency };
    } catch (err: any) {
      if (err?.errno === ER_DUP_ENTRY) throw new PurchaseRefused('purchase_pending');
      throw err;
    }
  }

  const orderId = crypto.randomUUID();
  const pageToken = crypto.randomUUID();
  const pageTokenExpires = new Date(Date.now() + 10 * 60 * 1000);

  const provider = getPaymentProvider();
  const result = await provider.createPaymentRequest({
    orderId,
    amount: toMinorUnits(snapshot.amount),
    currency: snapshot.currency,
    description: checkoutPlan.name,
    memberEmail: input.memberEmail,
    // The return pages are told what came back, the way #788 established —
    // here so the hosted page's own consent sentence, and anything the member
    // app later renders, can say "purchase" rather than "membership fee".
    okUrl: withPurposeParam(process.env.PAYMENT_OK_URL ?? '', 'product_purchase'),
    koUrl: withPurposeParam(process.env.PAYMENT_KO_URL ?? '', 'product_purchase'),
    notificationUrl: process.env.PAYMENT_NOTIFICATION_URL ?? '',
  });

  // #2123: the Family Owner pays a family member's purchase (no card is stored from one).
  const payer = await resolvePayerFor(db, input.gymId, input.memberId);

  try {
    const purchaseId = await db.transaction(async (tx) => {
      // #3251: the checkout is the draft's purchase (a purchase of its own when its cart holds more).
      const cartId = input.fromDraftId == null ? null
        : await splitOffCheckout(tx, input.gymId, input.memberId, [input.fromDraftId], actorName, checkoutPlan.planned);
      // #3553: an Admin checkout of the whole cart takes the name planned from its line.
      if (cartId != null) await nameCheckoutFromContents(tx, input.gymId, cartId, { lineIds: [input.fromDraftId!] });
      if (input.fromDraftId != null) {
        // The draft is promoted, not duplicated: gone in the transaction that
        // writes its pending replacement (#1657).
        await deletePurchase(tx, input.gymId, input.fromDraftId, { memberId: input.memberId, status: IN_CART_PURCHASE_STATUS });
      }
      const { insertId: paymentRequestId } = await tx.query(
        // `user_membership_id` is NULL (migration 228): a purchase belongs to
        // the member, and under #956 they may hold no plan at all.
        // `consent_given_at` is stamped because the member is the one going
        // through the hosted page's consent checkbox, exactly as a
        // customer-initiated fee payment does.
        `INSERT INTO payment_requests
           (gym_id, anchor_plan_snapshot_id, member_id, payer_member_id, amount, currency, charge_type_id,
            status, provider, provider_order, provider_ref, page_token, page_token_expires,
            consent_given_at, source, created_by)
         VALUES (?, NULL, ?, ?, ?, ?, ?, 'pending', 'monei', ?, ?, ?, ?, UTC_TIMESTAMP(), ?, ?)`,
        [
          input.gymId, input.memberId, payer.payerMemberId, snapshot.amount.toFixed(2), snapshot.currency,
          row.charge_type_id ?? null,
          orderId, result.providerOrderId, pageToken, pageTokenExpires,
          PRODUCT_PURCHASE_SOURCE, actorName,
        ],
      );

      // The purchase's Billing Event is written with the request, before the
      // money moves (#1325 PR 2): a `product_purchase` event whose derived
      // status is `pending` until the provider confirms, so a request always
      // has an event and the webhook settles it instead of inserting one. It
      // belongs to no ProductSet and no assignment — a one-off purchase sits
      // outside the version chain — so both keys stay NULL.
      // #2940: a one-time purchase is named for its Product.
      const eventName = await productPurchaseEventNameFor(
        tx, input.gymId, snapshot.product_name, new Date().toISOString().slice(0, 10));
      const { insertId: billingEventId } = await tx.query(
        `INSERT INTO billing_events
           (gym_id, member_id, payer_member_id, event_type, name, amount, charge_type_id, source, created_by)
         VALUES (?, ?, ?, 'product_purchase', ?, ?, ?, 'provider', ?)`,
        [input.gymId, input.memberId, payer.payerMemberId, eventName, snapshot.amount.toFixed(2), row.charge_type_id ?? null, actorName],
      );
      await recordBillingEventCreatedAudit(tx, input.gymId, Number(billingEventId));
      // #3865: a hosted checkout's 24 hours; linking its attempt below restarts them from the attempt.
      await startCheckoutDeadline(tx, input.gymId, Number(billingEventId));
      await tx.query(
        `UPDATE payment_requests SET billing_event_id = ? WHERE id = ? AND gym_id = ?`,
        [billingEventId, paymentRequestId, input.gymId],
      );
      await recordPaymentAttempt(tx, paymentRequestId);

      const id = await insertPurchase(tx, {
        gymId: input.gymId, memberId: input.memberId, productId: input.productId, status: PENDING_PURCHASE_STATUS,
        productName: snapshot.product_name, productType: snapshot.product_type,
        billingFrequency: snapshot.billing_frequency, units: snapshot.units,
        amount: snapshot.amount, unitAmount: snapshot.unit_amount, quantity: snapshot.quantity,
          currency: snapshot.currency, taxRatePercent: snapshot.tax_rate_percent,
        listPrice: price.list_price, directDiscountPercent: price.direct_discount_percent,
        directDiscountAmount: price.direct_discount_amount,
        // #1693: the validity agreed at purchase time.
        validityDays: row.validity_days == null ? null : Number(row.validity_days),
        origin: originOf(!!input.staff), assignedMemberId, createdBy: actorName,
        paymentRequestId, billingEventId, cartId, plannedName: checkoutPlan.planned,
      });

      // #1118 §7 — the application, frozen beside the purchase it priced. In
      // the same transaction for #1121 stage 2's reason: a purchase charged a
      // discounted amount with nothing on file explaining it is exactly what
      // §15's audit questions must never meet.
      for (const step of price.promotions) {
        await insertPurchasePromotion(tx, input.gymId, id, snapshot.product_type, step);
      }
      return id;
    });

    return {
      purchaseId,
      checkoutUrl: await payerCheckoutUrl({
        gymId: input.gymId, memberId: input.memberId, pageToken, requestLocale: input.requestLocale,
      }),
      amount: snapshot.amount,
      currency: snapshot.currency,
    };
  } catch (err: any) {
    if (err?.errno === ER_DUP_ENTRY) throw new PurchaseRefused('purchase_pending');
    throw err;
  }
}

/** Whether this member already has a checkout in flight for this Product. */
async function hasPendingPurchase(
  gymId: string,
  memberId: number,
  productId: number,
): Promise<boolean> {
  // #2126 stage 3f: read from the Product snapshot tables. `mprod_pending_purchase_key` on the
  // purchase record is still the backstop the INSERT answers `purchase_pending` from.
  const { rows } = await db.query<{ id: number }>(
    `SELECT mp.id FROM ${MEMBER_PURCHASE_SNAPSHOTS_SQL} mp
      WHERE mp.product_id = ? AND mp.status = ?
      LIMIT 1`,
    [...memberPurchaseSnapshotParams(gymId, memberId), productId, PENDING_PURCHASE_STATUS],
  );
  return rows.length > 0;
}

/**
 * #3625 — whether this member has ever paid for this Product (`active`: completed, whether or not
 * it has since expired or been cancelled). A `cancelled` row is a payment that never completed.
 */
async function hasCompletedPurchase(gymId: string, memberId: number, productId: number): Promise<boolean> {
  const { rows } = await db.query<{ id: number }>(
    `SELECT mp.id FROM ${MEMBER_PURCHASE_SNAPSHOTS_SQL} mp
      WHERE mp.product_id = ? AND mp.status = 'active'
      LIMIT 1`,
    [...memberPurchaseSnapshotParams(gymId, memberId), productId],
  );
  return rows.length > 0;
}

/**
 * The purchase a payment request paid for becomes the member's.
 *
 * Constrained on `status = 'pending_payment'`, so a webhook delivered twice
 * completes one row and the second pass changes nothing — the idempotency
 * #1118 §10 asks for, stated in the `UPDATE` rather than trusted to the caller.
 */
export async function completeProductPurchase(
  tx: Tx,
  gymId: string,
  paymentRequestId: number,
): Promise<number> {
  // #1693: the purchase day is the gym's calendar day of the confirmation, and
  // the end date is computed once, here. The UPDATE below is still constrained on
  // `pending_payment`, so a duplicate webhook rewrites neither date.
  // #2126 stage 3p: the pending purchase (its validity and frequency) is read from the Product
  // snapshot tables, synced in the transaction that created it; since stage 5a its payment
  // request is reached through the Billing Event junction (`purchase-snapshots.ts`).
  const { rows: pending } = await tx.query<any>(
    `SELECT mp.id, mp.validity_days, mp.billing_frequency, g.time_zone
       FROM ${purchaseSnapshotsSql('gym_id = ? AND status = ?')} mp
       JOIN gyms g ON g.id = mp.gym_id
      WHERE mp.payment_request_id = ?`,
    [...purchaseSnapshotParams([gymId, PENDING_PURCHASE_STATUS]), paymentRequestId],
  );
  return activatePendingPurchases(tx, gymId, pending);
}

/**
 * #3845 — a standalone cart whose total is zero (a Promotion or a direct discount took every line
 * to €0.00) owes nothing, so its purchases become the member's in the checkout's own transaction,
 * exactly as #3082's waived purchase does: no payment request, no provider call. The same
 * completion as a confirmed payment (`activatePendingPurchases()`), selected by purchase id because
 * there is no request to reach them through.
 */
export async function completeUnpaidPurchases(tx: Tx, gymId: string, purchaseIds: number[]): Promise<number> {
  if (purchaseIds.length === 0) return 0;
  const { rows: pending } = await tx.query<any>(
    `SELECT mp.id, mp.validity_days, mp.billing_frequency, g.time_zone
       FROM ${purchaseSnapshotsSql('gym_id = ? AND status = ?')} mp
       JOIN gyms g ON g.id = mp.gym_id
      WHERE mp.id IN (${purchaseIds.map(() => '?').join(', ')})`,
    [...purchaseSnapshotParams([gymId, PENDING_PURCHASE_STATUS]), ...purchaseIds],
  );
  return activatePendingPurchases(tx, gymId, pending);
}

/** The one completion of pending purchases: the gym's day as the purchase day, the end date once. */
async function activatePendingPurchases(
  tx: Tx, gymId: string,
  pending: Array<{ id: number; validity_days: number | null; billing_frequency: string | null; time_zone: string | null }>,
): Promise<number> {
  if (!pending[0]) return 0;
  const purchasedOn = DateTime.now().setZone(resolveTimeZone(pending[0].time_zone)).toISODate()!;
  // #2949 stage 4: a cart checkout pays several standalone purchases with one request, so every
  // pending purchase the request reaches becomes the member's (one, for any other purchase).
  // #2126 stage 5b: the record and the snapshot move together (`updatePurchase()`), still
  // constrained on `pending_payment`. The provider's confirmation is the system's act (#1182).
  let changed = 0;
  for (const p of pending) {
    const validUntil = computeValidUntil({
      purchasedOn,
      validityDays: p.validity_days == null ? null : Number(p.validity_days),
      billingFrequency: p.billing_frequency ?? null,
    });
    changed += await updatePurchase(
      tx, gymId, Number(p.id),
      { status: 'active', purchasedAt: new Date(), validUntil },
      SYSTEM_ACTOR, { fromStatus: PENDING_PURCHASE_STATUS },
    );
  }
  return changed;
}

/**
 * A purchase whose payment failed or expired.
 *
 * `cancelled` rather than deletion: the attempt is part of what happened to the
 * member, and the row is what `payment_requests.billing_event_id`'s sibling FK
 * hangs off. It also frees the pending key, so the member can try again — which
 * is the whole reason the third status exists.
 */
export async function cancelProductPurchase(
  conn: Pick<typeof db, 'query'> | Tx,
  gymId: string,
  paymentRequestId: number,
): Promise<number> {
  // #2126 stage 5b: the pending purchase is found from its snapshot (its payment reached through
  // the Billing Event junction), and the record and the snapshot move together.
  // #3865: a hosted checkout whose Billing Event carries a 24-hour deadline is not over when one
  // attempt fails: the member may pay again, and the event's own expiry (`expireDueCheckouts()`)
  // cancels its purchases. Only an event with no deadline (a staff charge) ends here.
  const { rows } = await conn.query<{ id: number }>(
    `SELECT mp.id FROM ${purchaseSnapshotsSql('gym_id = ? AND status = ?')} mp
       JOIN payment_requests pr ON pr.id = mp.payment_request_id
       LEFT JOIN billing_events be ON be.id = pr.billing_event_id
      WHERE mp.payment_request_id = ? AND be.expires_at IS NULL`,
    [...purchaseSnapshotParams([gymId, PENDING_PURCHASE_STATUS]), paymentRequestId],
  );
  let changed = 0;
  for (const r of rows) {
    changed += await updatePurchase(
      conn, gymId, Number(r.id), { status: 'cancelled' }, SYSTEM_ACTOR, { fromStatus: PENDING_PURCHASE_STATUS });
  }
  return changed;
}

/**
 * Every purchase still `pending_payment` whose payment is no longer pending.
 *
 * The third writer of that status, and the safety net under the other two: a
 * request `POST /billing/cleanup` has expired (#789's two deadlines) or a
 * `failed` webhook that never reached us leaves a purchase that can never
 * complete — and, because the pending key is UNIQUE, one that would block the
 * member from ever buying that Product again. Keyed on the request's own status
 * rather than on a clock of its own, so there is no second definition of when a
 * payment attempt is over.
 *
 * The one read here with no `gym_id` in it, and deliberately: like the nightly
 * run it is called once for the whole deployment by an internal route, not on
 * behalf of a tenant, so narrowing it to a gym would mean asking it per gym.
 */
export async function cancelAbandonedPurchases(
  conn: Pick<typeof db, 'query'> = db,
  opts: { gymId?: string | null; onCancelled?: (p: AbandonedPurchaseRow) => void | Promise<void> } = {},
): Promise<number> {
  const abandoned = await selectAbandonedPurchases(conn, { gymId: opts.gymId ?? null });
  let cancelled = 0;
  for (const a of abandoned) {
    const move = (c: Pick<typeof db, 'query'>) => updatePurchase(
      c, a.gym_id, Number(a.id), { status: 'cancelled' }, SYSTEM_ACTOR, { fromStatus: PENDING_PURCHASE_STATUS });
    const n = conn === db ? await db.transaction((tx) => move(tx)) : await move(conn);
    cancelled += n;
    if (n > 0 && opts.onCancelled) await opts.onCancelled(a);
  }
  return cancelled;
}

/** #3808 stage 7: one pending purchase whose payment is over. */
export interface AbandonedPurchaseRow { id: number; gym_id: string; member_id: number | null; product_name: string | null; amount: string | number | null; payment_request_id: number }

/**
 * The purchases `cancelAbandonedPurchases()` cancels — also read by the Sandbox (#3808 stage 7),
 * optionally limited to one gym. `alsoRequestIds` counts those requests as already over: the
 * Sandbox passes the ones the earlier cleanup steps would expire but, writing nothing, did not.
 */
export async function selectAbandonedPurchases(
  conn: Pick<typeof db, 'query'>,
  opts: { gymId: string | null; alsoRequestIds?: number[] },
): Promise<AbandonedPurchaseRow[]> {
  // #2126 stage 3p / 5b: the abandoned purchases are listed from the Product snapshot tables,
  // their payment reached through the Billing Event junction (stage 5a), and each one is moved
  // on the record and the snapshot together, in a transaction of its own.
  // #3865: a checkout with a 24-hour deadline (`be.expires_at`) is expired by its Billing Event,
  // never by one attempt, so it is not listed here.
  const also = opts.alsoRequestIds ?? [];
  const over = also.length > 0
    ? `(pr.status IN ('expired', 'failed') OR pr.id IN (${also.map(() => '?').join(',')}))`
    : `pr.status IN ('expired', 'failed')`;
  const { rows } = await conn.query<AbandonedPurchaseRow>(
    // #2746: a purchase in a member's cart is paid by its Product Set's checkout and moves with it
    // (`set-purchases.ts`), so its request expiring returns it to the Draft rather than cancelling it.
    // #2949 stage 5: so does a standalone one a Product Set's checkout joined (its event is the set's).
    `SELECT mp.id, mp.gym_id, mp.member_id, mp.product_name, mp.amount, pr.id AS payment_request_id
       FROM ${purchaseSnapshotsSql('status = ?', { notInProductSet: true })} mp
       JOIN payment_requests pr ON pr.id = mp.payment_request_id AND pr.gym_id = mp.gym_id
       LEFT JOIN billing_events be ON be.id = pr.billing_event_id AND be.gym_id = pr.gym_id
      WHERE ${over} AND be.product_set_id IS NULL AND be.expires_at IS NULL${opts.gymId ? ' AND mp.gym_id = ?' : ''}`,
    [...purchaseSnapshotParams([PENDING_PURCHASE_STATUS]), ...also, ...(opts.gymId ? [opts.gymId] : [])],
  );
  return rows;
}


/**
 * #1862 — the member's own purchased Products, as My Products and Services lists
 * them: the purchases `loadMemberPurchases()` already reads (the staff list's
 * source, so the two cannot disagree), narrowed by `ownPurchaseState()` to what
 * a member is shown and tagged with the state and end date the card draws.
 */
export async function loadOwnPurchases(gymId: string, memberId: number) {
  const { rows } = await db.query<any>('SELECT time_zone FROM gyms WHERE id = ?', [gymId]);
  const today = DateTime.now().setZone(resolveTimeZone(rows[0]?.time_zone)).toISODate()!;
  const items: Array<Record<string, any> & { own_state: OwnPurchaseState; end_date: string | null }> = [];
  for (const p of await loadMemberPurchases(gymId, memberId)) {
    // A recurring line (a ProductSet's, negative id) carries the shared cancellation lifecycle in
    // its status since #3358 stage 2, and no cancellation date of its own.
    const row = { status: p.status, valid_until: p.valid_until ?? null, cancelled_on: p.cancelled_on ?? null };
    const state = ownPurchaseState(row, today, { recurring: p.source === 'recurring' });
    if (!state) continue;
    items.push({ ...p, own_state: state, end_date: ownPurchaseEndDate(row) });
  }
  return items;
}

/** #3539 — one Product of the member's history, as *Past Plans and Products* lists it. */
export interface PastOwnPurchase {
  id: string;
  product_name: string;
  /** What became of it: a held Product leaves the current list only once cancelled. */
  status: 'cancelled';
  /** 'YYYY-MM-DD' — the day the member started holding it, else `null`. */
  start_date: string | null;
  /** 'YYYY-MM-DD' — its last valid day. */
  end_date: string;
  source: 'one_time' | 'recurring';
}

const dayOf = (v: unknown): string | null =>
  v == null ? null : (v instanceof Date ? DateTime.fromJSDate(v, { zone: 'utc' }).toISODate() : String(v).slice(0, 10));

/**
 * #3539 — the Products the member held and no longer holds, newest end first:
 *  - a one-time purchase whose cancellation has taken effect (`pastOwnPurchaseEndDate()`,
 *    the day `loadOwnPurchases()` stops listing it, so nothing is listed twice);
 *  - a recurring line of the member's Active Product Set whose End Date has passed — the
 *    exact bound (`ends_at >= CURDATE()`) under which the current list reads it.
 * Read-only, every field the purchase's or line's own stored copy (#635 §16).
 */
export async function loadPastOwnPurchases(gymId: string, memberId: number): Promise<PastOwnPurchase[]> {
  const { rows: gymRows } = await db.query<any>('SELECT time_zone FROM gyms WHERE id = ?', [gymId]);
  const today = DateTime.now().setZone(resolveTimeZone(gymRows[0]?.time_zone)).toISODate()!;
  const out: PastOwnPurchase[] = [];
  for (const p of await loadMemberPurchases(gymId, memberId)) {
    if (p.source === 'recurring') continue;
    const end = pastOwnPurchaseEndDate(
      { status: p.status, valid_until: p.valid_until ?? null, cancelled_on: p.cancelled_on ?? null }, today);
    if (!end) continue;
    out.push({
      id: `one_time-${p.id}`, product_name: p.product_name, status: 'cancelled',
      start_date: dayOf(p.purchased_at ?? p.created_at), end_date: end, source: 'one_time',
    });
  }
  const { rows: lines } = await db.query<any>(
    `SELECT DISTINCT s.source_id AS id, s.product_name, s.starts_at, s.ends_at
       FROM product_sets ps
       JOIN product_set_periodical_snapshots lnk ON lnk.product_set_id = ps.id
       JOIN product_periodical_snapshots s
         ON s.id = lnk.product_periodical_snapshot_id AND s.gym_id = ps.gym_id AND s.source_id IS NOT NULL
      WHERE ps.gym_id = ? AND ps.owner_member_id = ? AND ps.status = 'active'
        AND s.ends_at IS NOT NULL AND s.ends_at < CURDATE()`,
    [gymId, memberId],
  );
  for (const l of lines as any[]) {
    out.push({
      id: `recurring-${l.id}`, product_name: l.product_name, status: 'cancelled',
      start_date: dayOf(l.starts_at), end_date: dayOf(l.ends_at)!, source: 'recurring',
    });
  }
  return out.sort((a, b) => b.end_date.localeCompare(a.end_date) || a.id.localeCompare(b.id));
}

/**
 * #1862 — *Pay* on a purchase awaiting payment. The pending `payment_requests`
 * row already carries the provider payment, so this only issues a fresh page
 * token for it (the old one is spent once the page was opened) — no second
 * provider payment, so the member cannot be charged twice.
 */
export async function reissuePurchaseCheckout(input: {
  gymId: string; memberId: number; purchaseId: number; requestLocale?: string;
}): Promise<{ checkoutUrl: string } | null> {
  // #2126 stage 3m: the purchase (its member and its pending status) is read from the Product
  // snapshot tables; its payment through the Billing Event junction (stage 5a).
  const { rows } = await db.query<any>(
    `SELECT pr.id FROM ${MEMBER_PURCHASE_SNAPSHOTS_SQL} mp
       JOIN payment_requests pr ON pr.id = mp.payment_request_id AND pr.gym_id = mp.gym_id
      WHERE mp.id = ? AND mp.status = ? AND pr.status = 'pending'`,
    [...memberPurchaseSnapshotParams(input.gymId, input.memberId), input.purchaseId, PENDING_PURCHASE_STATUS],
  );
  if (!rows[0]) return null;
  const pageToken = crypto.randomUUID();
  await db.query(
    `UPDATE payment_requests SET page_token = ?, page_token_expires = ? WHERE id = ? AND gym_id = ? AND status = 'pending'`,
    [pageToken, new Date(Date.now() + 10 * 60 * 1000), rows[0].id, input.gymId],
  );
  return {
    checkoutUrl: await payerCheckoutUrl({
      gymId: input.gymId, memberId: input.memberId, pageToken, requestLocale: input.requestLocale,
    }),
  };
}
