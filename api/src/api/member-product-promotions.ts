import { assignedMemberSql } from '../domain/productAssignee';
import { adjustmentInStoredBasis, applyDirectAdjustment, directAdjustmentPercent, toDirectAdjustment, type DirectAdjustment } from '../domain/lineDirectAdjustment';
import { IN_CART_PURCHASE_STATUS, purchaseTotal } from '../domain/memberProductPurchase';
import { cartExpiresAtIso, setCartLiveSql } from '../domain/cartExpiry';
import { MEMBER_PURCHASE_SNAPSHOTS_SQL, memberPurchaseSnapshotParams } from './purchase-snapshots';
import { toItemOrigin, type ItemOrigin } from '../domain/itemOrigin';
import { DateTime } from 'luxon';
import { purchaseValidityState } from '../domain/productValidity';
import { memberProductSection, pastPurchaseEndDate } from '../domain/pastMemberProducts';
import { deliverySection } from '../domain/merchandiseDelivery';
import { loadDeliverySummaries } from './merchandise-deliveries';
import { resolveTimeZone } from '../domain/homeDashboard';
// #1118 — the I/O half of a Promotion on a member's Product: which offers a
// catalogue read carries, what an applied one reads back as, and the write that
// freezes one onto a purchase.
//
// The split is the family's (`me-products.ts` over
// `domain/memberProductPurchase.ts`, #1121; `me-billing-forecast.ts` over its
// own, #1123): every rule lives in `domain/memberProductPromotion.ts` and this
// file is the queries and the one INSERT. There is deliberately nothing else in
// it — no second eligibility rule, no price arithmetic and no member named by a
// request (#1036: every statement here is constrained on `(gym_id, member_id)`
// or on a purchase already resolved from them).

import { db } from '../infra/db';
import { currentRequestLocale } from '../infra/requestChannel';
import { localizedTranslationSql } from './product-translations';
import { isNewMemberStatus } from './new-member-eligibility';
import { type ProductBenefitCategory } from '../domain/productClassification';
import { toProductBenefit } from '../domain/productBenefitActions';
import { canCancelLineImmediately, productLineLifecycle } from '../domain/productLineLifecycle';
import { startsInFuture } from '../domain/futureStart';
import {
  type AppliedPromotion,
  type MemberProductPromotionOffer,
  PRODUCT_PROMOTION_TARGET,
  isOfferableBenefit,
  offerCategoryFor,
  promotionGrantTableFor,
  promotionalPrice,
  promotionDurationCycles,
  shapeAppliedPromotion,
  shapePromotionOffer,
} from '../domain/memberProductPromotion';
import { promotionWindowSql } from '../domain/promotionWindow';
import { productDescriptionSql } from '../domain/productDisplayName';

/** A catalogue row as the offer query needs it: its category and its price. */
export interface OfferableProduct {
  id: number;
  type: string;
  billing_frequency: string | null;
  price_incl_tax: number | null;
}

/**
 * Every Promotion currently on offer for each of these Products, keyed by
 * Product id.
 *
 * The query is one `UNION ALL` over only the grant tables the Products in scope
 * actually need — a Product's offers live in the section it classifies into
 * (#550) and nowhere else, so a grant row left behind in another section by a
 * Product whose Billing Frequency later changed is not an offer for it.
 *
 * The window is the one every apply path already enforces
 * (`validatePromotionSelection()`): `lifecycle_status = 'active'` and
 * `promotionWindowSql()` (#4155: inclusive days), compared in SQL so no DATETIME crosses a
 * timezone conversion — the same comparison `promotionExpiryWhereSql()` makes
 * (#900), which is what keeps "offered to the member" and "accepted by the
 * server" one answer rather than two.
 *
 * `applies_to = 'product'` (#926) is read here for the first time: the column
 * has been configuration only since migration 204, and the thread's `Q4` is
 * what gives it a reader — a Promotion about a Membership Plan is not an offer
 * on a Product even if it happens to grant one.
 *
 * `only_applicable_for_new_members` (#927) is applied **after** the query, from
 * one evaluation of the Member's own status: it is the Member-level answer
 * (`isNewMemberStatus()`, no assignment excluded) because a purchase configures
 * no assignment to exclude, and it is read once rather than per offer.
 */
export async function loadPromotionOffers(
  gymId: string,
  memberId: number,
  products: readonly OfferableProduct[],
  opts: PromotionOfferOptions = {},
): Promise<Map<number, MemberProductPromotionOffer[]>> {
  return (await loadPromotionOffersDetailed(gymId, memberId, products, opts)).offers;
}

/**
 * #3636 — `associate` names Promotions whose `no_benefit` grant is still
 * returned, as an *association* priced at the Product's own price: a mandatory
 * Product a Promotion adds keeps that Promotion recorded on it even when its
 * grant says *No promotion*. It never widens what is offered on its own — every
 * other rule (window, target, new members, a price to keep) still applies, and
 * a grant that would raise the price is still excluded.
 */
export interface PromotionOfferOptions {
  associate?: ReadonlySet<number>;
  /** #3620 — a Members App read: only Public Promotions are offered. Staff paths leave it unset. */
  memberFacing?: boolean;
}

/** A Promotion that would be offered but for the new-members-only rule (#1655). */
export interface SkippedPromotion {
  promotion_id: number;
  promotion_name: string;
  reason: 'new_members_only';
}

/**
 * `loadPromotionOffers()` plus, per Product, the Promotions that passed every
 * other check and were hidden only because the Member is not a New Member
 * (#927). The staff selector reports them so "No promotions available" can say
 * why; they are never offers and can never be applied.
 */
export async function loadPromotionOffersDetailed(
  gymId: string,
  memberId: number,
  products: readonly OfferableProduct[],
  opts: PromotionOfferOptions = {},
): Promise<{ offers: Map<number, MemberProductPromotionOffer[]>; skipped: Map<number, SkippedPromotion[]> }> {
  const offers = new Map<number, MemberProductPromotionOffer[]>();
  const skipped = new Map<number, SkippedPromotion[]>();
  if (products.length === 0) return { offers, skipped };

  const byCategory = new Map<ProductBenefitCategory, OfferableProduct[]>();
  for (const product of products) {
    const category = offerCategoryFor(product);
    byCategory.set(category, [...(byCategory.get(category) ?? []), product]);
  }

  const arms: string[] = [];
  const params: unknown[] = [];
  for (const [category, items] of byCategory) {
    arms.push(`
      SELECT p.id AS promotion_id, p.name AS promotion_name, p.position AS promotion_position, b.product_id,
             b.\`action\`, b.\`value\`, b.quantity,
             p.only_applicable_for_new_members, p.stackable,
             p.image_url AS promotion_image_url, p.image_thumbnail_url AS promotion_image_thumbnail_url,
             '${category}' AS category
        FROM ${promotionGrantTableFor(category)} b
        JOIN promotions p ON p.id = b.promotion_id AND p.gym_id = b.gym_id
       WHERE b.gym_id = ?
         AND b.product_id IN (${items.map(() => '?').join(',')})
         AND p.lifecycle_status = 'active'
         AND p.applies_to = ?
         AND ${promotionWindowSql('p')}${opts.memberFacing ? " AND p.enrollment_status = 'public'" : ''}`);
    params.push(gymId, ...items.map((i) => i.id), PRODUCT_PROMOTION_TARGET);
  }

  const { rows } = await db.query<any>(
    // #4491: in the order staff set in the Promotions section.
    `${arms.join(' UNION ALL ')} ORDER BY promotion_position ASC, promotion_id ASC`,
    params,
  );
  if (rows.length === 0) return { offers, skipped };

  const newMemberOffers = rows.some((row: any) => !!row.only_applicable_for_new_members);
  const isNew = newMemberOffers ? await isNewMemberStatus(db, gymId, memberId) : false;

  const priceById = new Map(products.map((p) => [Number(p.id), p.price_incl_tax]));
  for (const row of rows as any[]) {
    const association = !isOfferableBenefit(row.action, row.value);
    if (association && !opts.associate?.has(Number(row.promotion_id))) continue;
    const productId = Number(row.product_id);
    const hiddenForNotNew = !!row.only_applicable_for_new_members && !isNew;
    const offer = shapePromotionOffer(row, row.category as ProductBenefitCategory, priceById.get(productId) ?? null);
    // An offer is shown only while it prices the Product **lower than its own
    // price, and above nothing**. Three cases are excluded, and each for its
    // own reason:
    //
    //  * **no price at all** — there is no Final price to recalculate, and §5's
    //    whole action is that recalculation;
    //  * (**priced to nothing** — #3082 reversed this: a `waive` grant is offered and the purchase
    //    completes at €0.00 with no payment request. The original reasoning follows for history.) this flow buys a Product by paying for it
    //    (§9, §16: "not considered successfully completed until payment has
    //    been successfully processed"), and there is no path here that grants
    //    one without a payment, so a `waive` grant would mean raising a €0
    //    charge at the provider. A Promotion that gives a Product away is an
    //    Assigned Plan's grant (#635 §16's snapshots), not something to put a
    //    Buy button under; granting a free Product from the Members App is a
    //    decision a ticket has to take;
    //  * **priced higher** — a `fixed_price` above the Product's own price is a
    //    configuration the vocabulary permits and a *promotion* it is not.
    //    §4/§5 describe something the member applies to pay less, so offering
    //    it would present a price increase as a benefit on the one screen where
    //    that is never acceptable. It is the same judgment as the `no_benefit`
    //    filter above (an offer that changes nothing), one step further.
    //
    // The last of the three is the bound `chk_mprodp_amounts` states. That
    // CHECK is deliberately wider than this filter (migration 229's header
    // says why), so this loader — the only thing that produces an application
    // — is where the narrow rule lives.
    const regular = offer.regular_price_incl_tax;
    const final = offer.final_price_incl_tax;
    if (regular == null || final == null) continue;
    if (association) {
      if (final !== regular) continue;
    } else if (!(final >= 0) || !(final < regular)) continue;
    if (hiddenForNotNew) {
      skipped.set(productId, [...(skipped.get(productId) ?? []), {
        promotion_id: offer.promotion_id, promotion_name: offer.promotion_name, reason: 'new_members_only',
      }]);
      continue;
    }
    offers.set(productId, [...(offers.get(productId) ?? []), offer]);
  }
  return { offers, skipped };
}

/**
 * The one offer a member named, re-read and re-priced at the moment they buy.
 *
 * It is deliberately the **same** loader rather than a narrower query: the
 * Promotion may have expired, been switched off or been re-configured between
 * the quote and the Buy, and re-asking the one rule is what stops the purchase
 * being charged a price the catalogue no longer offers. `null` means "not
 * applicable any more", which the route answers as a refusal rather than by
 * quietly charging the regular price.
 */
export async function resolvePurchasePromotion(
  gymId: string,
  memberId: number,
  product: OfferableProduct,
  promotionId: number,
): Promise<MemberProductPromotionOffer | null> {
  const offers = await loadPromotionOffers(gymId, memberId, [product]);
  return (offers.get(Number(product.id)) ?? []).find((o) => o.promotion_id === promotionId) ?? null;
}

/**
 * #2126 stage 3g — the Promotions frozen onto each purchase, read from
 * `product_promotion_snapshots` (kept equal to `member_products_oneoff_promotion_snapshot`
 * by stage 2's dual-write, `syncProductSnapshotForPurchase()`), through the purchase's
 * own Product snapshot (a Sessions package or any other one-off). `id` is still the
 * legacy application id (`source_purchase_promotion_id`) and `member_product_id` the
 * purchase id (the parent snapshot's `source_id`), so the shapes and the order (by
 * application id) are unchanged.
 */
const APPLICATION_COLUMNS = `
  pp.source_purchase_promotion_id AS id, par.source_id AS member_product_id,
  pp.promotion_id, pp.promotion_name, pp.benefit_action, pp.benefit_value,
  pp.duration_cycles, pp.regular_amount, pp.final_amount, pp.applied_at,
  pp.promotion_image_url, pp.promotion_image_thumbnail_url`;

function purchaseApplicationsSql(placeholders: string): string {
  const arm = (parent: string, parentCol: string) => `
    SELECT ${APPLICATION_COLUMNS}
      FROM product_promotion_snapshots pp
      JOIN ${parent} par ON par.id = pp.${parentCol} AND par.gym_id = pp.gym_id
     WHERE pp.gym_id = ? AND pp.source_purchase_promotion_id IS NOT NULL
       AND par.source_id IN (${placeholders})`;
  return `SELECT * FROM (
    ${arm('product_session_snapshots', 'product_session_snapshot_id')}
    UNION ALL
    ${arm('product_oneoff_snapshots', 'product_oneoff_snapshot_id')}
  ) mpp ORDER BY mpp.id ASC`;
}

/**
 * The Promotion applied to each of these purchases, keyed by purchase id.
 *
 * Read from the snapshot and **never** from a live join onto `promotions` or
 * its grant tables (§13: "the Admin should not dynamically resolve the current
 * Promotion configuration to determine what was applied historically") — which
 * is #635 §16's rule, and the reason the table carries the name and both
 * amounts rather than only the ids.
 */
/**
 * #1521 — every Promotion applied to each purchase, in the order they were
 * applied (each one's `regular_amount` is the running price it was applied to).
 */
export async function loadAppliedPromotionLists(
  gymId: string,
  memberProductIds: readonly number[],
): Promise<Map<number, AppliedPromotion[]>> {
  const byPurchase = new Map<number, AppliedPromotion[]>();
  const ids = Array.from(new Set(memberProductIds.map(Number))).filter((id) => Number.isFinite(id));
  if (ids.length === 0) return byPurchase;
  const { rows } = await db.query<any>(
    purchaseApplicationsSql(ids.map(() => '?').join(',')),
    [gymId, ...ids, gymId, ...ids],
  );
  for (const row of rows as any[]) {
    const key = Number(row.member_product_id);
    byPurchase.set(key, [...(byPurchase.get(key) ?? []), shapeAppliedPromotion(row)]);
  }
  return byPurchase;
}

export async function loadAppliedPromotions(
  gymId: string,
  memberProductIds: readonly number[],
): Promise<Map<number, AppliedPromotion>> {
  const byPurchase = new Map<number, AppliedPromotion>();
  const ids = Array.from(new Set(memberProductIds.map(Number))).filter((id) => Number.isFinite(id));
  if (ids.length === 0) return byPurchase;

  const { rows } = await db.query<any>(
    purchaseApplicationsSql(ids.map(() => '?').join(',')),
    [gymId, ...ids, gymId, ...ids],
  );
  for (const row of rows as any[]) {
    // A purchase may now carry several (#1521); this older single-valued read
    // reports the first one applied, as it always did when there was only one.
    if (!byPurchase.has(Number(row.member_product_id))) {
      byPurchase.set(Number(row.member_product_id), shapeAppliedPromotion(row));
    }
  }
  return byPurchase;
}

/** One purchase as the Admin and the member both read it back (§12, §13). */
export interface MemberPurchasedProduct {
  id: number;
  product_id: number;
  status: string;
  product_name: string;
  product_type: string;
  billing_frequency: string | null;
  units: number | null;
  /** What the member was charged, VAT included — the *Final price* of §13. */
  amount: number;
  currency: string;
  purchased_at: string | null;
  /** #1693 — last valid day (inclusive), the day a cancellation was recorded, and the derived state. */
  valid_until?: string | null;
  cancelled_on?: string | null;
  validity_state?: string | null;
  created_at: string | null;
  /**
   * #2962 — when a standalone one-time Product in the cart (a `draft` no Product Set carries)
   * expires, as an ISO instant; `null` for every other purchase. The Admin counts down to it.
   */
  cart_expires_at?: string | null;
  /** The plain-text actor snapshot (#1182): the member, or `Staff (impersonating …)`. */
  created_by: string | null;
  /** #1883 — where it came from; null reads as Unknown. */
  origin: ItemOrigin | null;
  /** The Product's regular price: the application's own, else the charge itself. */
  regular_amount: number;
  /** The first Promotion applied (kept for readers written before stacking). */
  promotion: AppliedPromotion | null;
  /** #1521 — every Promotion applied, in order; empty when none. */
  promotions: AppliedPromotion[];
  /** #1521 — the VAT-inclusive list price the purchase started from, when stored. */
  list_price: number | null;
  /** #1521 — what the Admin's Direct Adjustment took off (the adjustment itself is the pair below). */
  direct_discount_amount: number | null;
  /** #4339 — the line's Direct Adjustment as configured (`null` for none); the value is VAT-inclusive. */
  direct_adjustment_action: string | null;
  direct_adjustment_value: number | null;
  /**
   * #1521 — the VAT rate the purchase was charged under, as the snapshot froze
   * it (a percentage; `null` when the gym had no rate configured then).
   */
  tax_rate_percent: number | null;
  /**
   * #1521 — the purchase's own payment request status (`pending`, `completed`,
   * `failed`, `expired`), the source the Members list's Payment Status reads
   * (#1235); `null` when the purchase has no payment request.
   */
  payment_status: string | null;
  /**
   * #1521 — the Billing Event that this purchase's payment settles, through its
   * own `payment_request_id` (never the member's latest event); `null` when
   * none exists.
   */
  billing_event_id: number | null;
  /**
   * #3251 stage 3 — the cart (`purchases`) the purchase or line was put in; `null` for one written
   * before carts existed (history is not backfilled). Not the line's own `id`.
   */
  purchase_id?: number | null;
  /**
   * #1661 — where the row comes from: a one-time purchase snapshot, or a
   * recurring Product line of the member's Active / Pending Payment ProductSet.
   * A recurring row's `id` is the negative of the line id so it can never
   * collide with a purchase id in a list keyed on `id`.
   */
  source?: 'one_off' | 'recurring';
  /**
   * #3358 stage 2 — the line's committed end date (`null` = open-ended); with `status`
   * `active_cancel_at_period_end` the day it stops, with `cancelled` today.
   */
  ends_at?: string | null;
  /**
   * #4848 — a committed recurring line whose start date is still ahead. `status` stays `active`
   * (the lifecycle and its actions do not change); the Admin shows it as *Future activation*.
   */
  starts_in_future?: boolean;
  /** #3358 stage 2 — whether `⋮ → Cancel Immediately` may bring the end date forward to today. */
  can_cancel_immediately?: boolean;
  /**
   * #2856 — the id of the line the member's open Draft carries for this row, which `⋮ → Edit` and
   * `⋮ → Delete` act on (`/members/:id/product-purchases/recurring/:lineId`); `null` when no open
   * Draft carries it (an Active line with no Draft, a pending one, one the Draft removed).
   */
  draft_line_id?: number | null;
  /**
   * #2856 — a recurring line's own quantity (the line's, the Draft's when the Draft changed it);
   * since #3359 a one-time purchase's too. `amount` and `regular_amount` are line totals.
   */
  quantity?: number;
  /** #3359 — the final price of one unit, VAT-inclusive, after Promotions and direct discount. */
  unit_amount?: number;
  /** #3359 — the base price of one unit, VAT-inclusive, before Promotions and discounts. */
  regular_unit_amount?: number;
  /**
   * #2609 — the family member the Product is for: the stored assignee, else the
   * purchaser / Product Set owner (a row written before the column existed, or a
   * shared Product, which the purchaser holds for the family).
   */
  assigned_member_id: number | null;
  assigned_member_name: string | null;
  /**
   * #3021 — the Product's configuration as it stands now, for the expanded row (a live read of
   * `products` by `product_id`, so it can differ from what was bought; the frozen price, frequency,
   * dates and quantity above stay the purchase's own). Null when the Product row is gone.
   */
  product_description?: string | null;
  product_mandatory?: boolean | null;
  product_one_time_purchase?: boolean | null;
  product_one_per_member?: boolean | null;
  product_sharing_type?: string | null;
  /**
   * #3541 — the Product's Notes as frozen on this purchase's own snapshot when it was written (never the live
   * Product's; NULL for a snapshot written before migration 498, so nothing is shown rather than today's Notes).
   */
  product_notes?: string | null;
  /** #3021 — the Product's image (live read, like the rest of its configuration): opens the Product modal from the row. */
  product_image_url?: string | null;
  product_image_thumbnail_url?: string | null;
  /**
   * #4206 — a paid Merchandise purchase's delivery (`api/merchandise-deliveries.ts`): its Delivery
   * Status, separate from `status` and `payment_status`, and its delivered / remaining units.
   * Absent on every other purchase.
   */
  delivery_status?: string | null;
  delivered_quantity?: number;
  remaining_quantity?: number;
  /** #4206 — when a delivery that is no longer open ended (its last history entry), UTC ISO. */
  delivery_ended_at?: string | null;
}

/**
 * Every Product this member has bought, newest first, each with the Promotion
 * it was bought under.
 *
 * `cancelled` rows are included: §12 asks the Admin to understand "exactly what
 * the member purchased and under which pricing conditions", and a checkout that
 * never completed is part of that — the member's own catalogue is where a
 * cancelled attempt is silent (it simply reads *available* again).
 *
 * Every column of the row is the purchase's **snapshot** (migration 228; read
 * from the Product snapshot tables since #2126 stage 3d, its payment request
 * reached through the Billing Event junction since stage 5a), so nothing here joins `products` either: a Product renamed or repriced since
 * must not move what a past purchase says it was.
 */
export async function loadMemberPurchases(
  gymId: string,
  memberId: number,
): Promise<MemberPurchasedProduct[]> {
  const { rows } = await db.query<any>(
    `SELECT mp.id, mp.product_id, mp.status, mp.product_name, mp.product_type,
            mp.billing_frequency, mp.units, mp.amount, mp.unit_amount, mp.quantity, mp.currency,
            mp.purchased_at, mp.created_at, mp.created_by, mp.origin,
            DATE_FORMAT(mp.valid_until, '%Y-%m-%d') AS valid_until,
            DATE_FORMAT(mp.cancelled_on, '%Y-%m-%d') AS cancelled_on,
            mp.tax_rate_percent, mp.list_price,
            mp.direct_discount_amount, mp.direct_adjustment_action, mp.direct_adjustment_value,
            mp.in_product_set, mp.purchase_id, mp.cart_expires_at, mp.notes AS snapshot_notes,
            pr.status AS payment_status, pr.billing_event_id AS billing_event_id,
            ${assignedMemberSql('mp', 'mp.member_id')} AS assigned_member_id,
            (SELECT am.name FROM members am WHERE am.id = ${assignedMemberSql('mp', 'mp.member_id')}) AS assigned_member_name
       FROM ${MEMBER_PURCHASE_SNAPSHOTS_SQL} mp
       LEFT JOIN payment_requests pr
              ON pr.id = mp.payment_request_id AND pr.gym_id = mp.gym_id
      ORDER BY mp.created_at DESC, mp.id DESC`,
    memberPurchaseSnapshotParams(gymId, memberId),
  );
  const { rows: gymRows } = await db.query<any>('SELECT time_zone FROM gyms WHERE id = ?', [gymId]);
  const today = DateTime.now().setZone(resolveTimeZone(gymRows[0]?.time_zone)).toISODate()!;
  const promotions = await loadAppliedPromotionLists(gymId, rows.map((r: any) => Number(r.id)));
  const deliveries = await loadDeliverySummaries(gymId, memberId);
  const oneOff: MemberPurchasedProduct[] = rows.map((row: any) => {
    const delivery = deliveries.get(Number(row.id));
    const applied = promotions.get(Number(row.id)) ?? [];
    const promotion = applied[0] ?? null;
    const amount = Number(row.amount);
    const listPrice = row.list_price == null ? null : Number(row.list_price);
    // #3359 — a one-time purchase's quantity (#3020 stage 5): `amount` is the line total and
    // `list_price` the price of one unit, so the regular price is that unit times the quantity.
    const quantity = Number(row.quantity) || 1;
    const unitAmount = row.unit_amount == null ? amount : Number(row.unit_amount);
    const regularUnit = listPrice ?? (promotion ? promotion.regular_amount : unitAmount);
    return {
      id: Number(row.id),
      product_id: Number(row.product_id),
      status: row.status,
      product_name: row.product_name,
      product_type: row.product_type,
      billing_frequency: row.billing_frequency ?? null,
      units: row.units == null ? null : Number(row.units),
      amount,
      currency: row.currency ?? 'EUR',
      purchased_at: row.purchased_at ?? null,
      valid_until: row.valid_until ?? null,
      cancelled_on: row.cancelled_on ?? null,
      validity_state: purchaseValidityState(row, today),
      created_at: row.created_at ?? null,
      // #3274: the cart's one clock (its purchase's `expires_at`), reported on the cart's standalone
      // items (a set's own items are counted with the set).
      cart_expires_at: row.status === IN_CART_PURCHASE_STATUS && !Number(row.in_product_set)
        ? cartExpiresAtIso(row.cart_expires_at) : null,
      created_by: row.created_by ?? null,
      origin: toItemOrigin(row.origin),
      // With no Promotion the two figures are the same number: the purchase was
      // charged at the Product's own price, and §13's *Price* line still has
      // something honest to read.
      // The price before any Promotion or discount: the stored list price,
      // else (purchases written before #1521) the first Promotion's own
      // starting figure, else what was charged.
      regular_amount: purchaseTotal(regularUnit, quantity),
      unit_amount: unitAmount,
      regular_unit_amount: regularUnit,
      quantity,
      promotion,
      promotions: applied,
      list_price: listPrice,
      direct_discount_amount: row.direct_discount_amount == null ? null : Number(row.direct_discount_amount),
      ...configuredAdjustment(row),
      tax_rate_percent: row.tax_rate_percent == null ? null : Number(row.tax_rate_percent),
      payment_status: row.payment_status ?? null,
      billing_event_id: row.billing_event_id == null ? null : Number(row.billing_event_id),
      purchase_id: row.purchase_id == null ? null : Number(row.purchase_id),
      assigned_member_id: row.assigned_member_id == null ? null : Number(row.assigned_member_id),
      assigned_member_name: row.assigned_member_name ?? null,
      product_notes: row.snapshot_notes ?? null,
      ...(delivery ? {
        delivery_status: delivery.delivery_status,
        delivered_quantity: delivery.delivered_quantity,
        remaining_quantity: delivery.remaining_quantity,
        delivery_ended_at: delivery.ended_at,
      } : {}),
    };
  });
  const recurring = await loadRecurringPurchases(gymId, memberId);
  const all = [...oneOff, ...recurring].sort(
    (a, b) => String(b.created_at ?? '').localeCompare(String(a.created_at ?? '')),
  );
  return all;
}

/**
 * #3847 — the Admin's Members → Products tab: the purchases it lists as current (`items`, every
 * row `loadMemberPurchases()` answers but the past ones) and its **Past Products** (`past_items`,
 * newest end first): a paid one-time purchase that is no longer held (`pastPurchaseEndDate()`)
 * and a recurring line of the Active Product Set whose End Date has passed. A row is in exactly
 * one of the two lists, and a one-time purchase whose payment never completed (`status =
 * 'cancelled'`) is in neither (`memberProductSection()`): it is a failed attempt, not a Product
 * the member held. Read-only, the same purchase shape; nothing is written.
 */
export async function loadMemberProductLists(
  gymId: string,
  memberId: number,
): Promise<{ items: MemberPurchasedProduct[]; past_items: MemberPurchasedProduct[] }> {
  const all = await loadMemberPurchases(gymId, memberId);
  const { rows: gymRows } = await db.query<any>('SELECT time_zone FROM gyms WHERE id = ?', [gymId]);
  const today = DateTime.now().setZone(resolveTimeZone(gymRows[0]?.time_zone)).toISODate()!;
  const items: MemberPurchasedProduct[] = [];
  const past: Array<{ item: MemberPurchasedProduct; end: string }> = [];
  for (const item of all) {
    // A recurring line read here is still entitled (#3539's bound): always current.
    if (item.source === 'recurring') { items.push(item); continue; }
    const row = { status: item.status, valid_until: item.valid_until ?? null, cancelled_on: item.cancelled_on ?? null };
    // #4206: a Merchandise purchase's section is its delivery's (open → current, ended → past).
    const deliveryPlace = deliverySection(item.delivery_status);
    if (deliveryPlace === 'current') { items.push(item); continue; }
    if (deliveryPlace === 'past') {
      const ended = item.delivery_ended_at
        ? DateTime.fromISO(item.delivery_ended_at).setZone(resolveTimeZone(gymRows[0]?.time_zone)).toISODate()!
        : item.cancelled_on ?? '';
      past.push({ item, end: ended });
      continue;
    }
    const section = memberProductSection(row, today);
    if (section === 'past') past.push({ item, end: pastPurchaseEndDate(row, today)! });
    else if (section === 'current') items.push(item);
    // `null`: an unpaid attempt the member never held is listed in neither section.
  }
  for (const item of await loadRecurringPurchases(gymId, memberId, { ended: true })) {
    past.push({ item, end: item.ends_at ?? '' });
  }
  past.sort((a, b) => b.end.localeCompare(a.end) || b.item.id - a.item.id);
  return { items, past_items: past.map((p) => p.item) };
}

/** #3021 — attach each row's Product configuration (one query for the whole list); the staff read only, never `/me`. #3541: the Notes are the snapshot's own (`loadMemberPurchases()`), never read here; the image stays the live Product's. #4364: the description is the live Product's in the request locale, else its base text (`localizedTranslationSql()`), as the thumbnail's modal shows it. */
export async function withProductConfiguration(
  gymId: string,
  items: MemberPurchasedProduct[],
): Promise<MemberPurchasedProduct[]> {
  const ids = [...new Set(items.map((i) => i.product_id).filter((id) => Number.isInteger(id) && id > 0))];
  if (ids.length === 0) return items;
  const { rows } = await db.query<any>(
    `SELECT id, ${localizedTranslationSql('product', 'description', 'products.id', currentRequestLocale(), productDescriptionSql('products'))} AS description, mandatory, one_time_purchase, one_per_member, sharing_type, image_url, image_thumbnail_url
       FROM products WHERE gym_id = ? AND id IN (${ids.map(() => '?').join(',')})`,
    [gymId, ...ids],
  );
  const byId = new Map<number, any>((rows as any[]).map((r) => [Number(r.id), r]));
  return items.map((item) => {
    const p = byId.get(item.product_id);
    return {
      ...item,
      product_description: p ? p.description ?? null : null,
      product_mandatory: p ? Boolean(p.mandatory) : null,
      product_one_time_purchase: p ? Boolean(p.one_time_purchase) : null,
      product_one_per_member: p ? Boolean(p.one_per_member) : null,
      product_sharing_type: p ? p.sharing_type ?? null : null,
      product_image_url: p ? p.image_url ?? null : null,
      product_image_thumbnail_url: p ? p.image_thumbnail_url ?? null : null,
    };
  });
}


/**
 * #2576 — the Promotions applied to recurring lines, keyed by line id, priced
 * from each application's own frozen grant (`product_promotion_grant_snapshots` since #3026 stage 3d-3b),
 * never the live Promotion. Each step's `regular_amount` is the running price it
 * was applied to, as for a one-time purchase; the direct discount comes last.
 *
 * #2126 stage 5c-2c-2: a line unchanged across versions is one line linked by each of them, and each version
 * holds its own copy of the line's applications, so a line names the Product Set it is read for
 * (`productSetId`) and only that set's applications are its Promotions. The lines of one call are of one set
 * each, so the result stays keyed by line id.
 */
export async function loadRecurringLinePromotions(
  gymId: string,
  lines: readonly {
    id: number; productSetId: number; productId: number; listUnit: number; quantity: number; pct: number | null;
    /** #4339 — a Waive / Fixed Discount / Fixed Price, in the line's stored basis (a percentage is `pct`). */
    adjustment?: DirectAdjustment | null;
  }[],
): Promise<Map<number, { promotions: AppliedPromotion[]; final: number | null; finalUnit: number | null }>> {
  const out = new Map<number, { promotions: AppliedPromotion[]; final: number | null; finalUnit: number | null }>();
  if (lines.length === 0) return out;
  // #4339: a line with a fixed adjustment has a final price of its own even with no Promotion.
  const withFixedAdjustment = () => {
    for (const line of lines) {
      if (!line.adjustment || line.adjustment.action === 'percentage_discount' || out.has(line.id)) continue;
      out.set(line.id, { promotions: [], final: null, finalUnit: null });
    }
  };
  const ids = lines.map((l) => l.id);
  // #3026 stage 3d-3b: the applications are their Product snapshot rows (`product_promotion_snapshots`),
  // each naming the line it is on (by the line's snapshot) and the set that owns it (`product_set_id`,
  // migration 454); `COALESCE(source_application_id, id)` is the id routes and grants are keyed on.
  const { rows: allRows } = await db.query<any>(
    `SELECT COALESCE(pps.source_application_id, pps.id) AS id, pps.promotion_id,
            par.source_id AS recurrent_snapshot_id, pps.product_set_id, pps.applied_at, pps.snapshot,
            pr.name AS promotion_name,
            pps.promotion_image_url AS frozen_image_url, pps.promotion_image_thumbnail_url AS frozen_thumbnail_url,
            pr.image_url AS live_image_url, pr.image_thumbnail_url AS live_thumbnail_url
       FROM product_promotion_snapshots pps
       JOIN product_periodical_snapshots par ON par.id = pps.product_periodical_snapshot_id AND par.gym_id = pps.gym_id
       LEFT JOIN promotions pr ON pr.id = pps.promotion_id
      WHERE pps.gym_id = ? AND pps.status = 'applied' AND pps.product_set_id IS NOT NULL
        AND par.source_id IN (${ids.map(() => '?').join(',')})
      ORDER BY COALESCE(pps.source_application_id, pps.id) ASC`,
    [gymId, ...ids],
  );
  const lineById = new Map(lines.map((l) => [l.id, l]));
  const running = new Map<number, number>();
  const rows = (allRows as any[]).filter((r) =>
    Number(r.product_set_id) === lineById.get(Number(r.recurrent_snapshot_id))?.productSetId);
  if (rows.length === 0) { withFixedAdjustment(); finalizeLines(); return out; }
  const appIds = rows.map((r: any) => Number(r.id));
  // #2833: a Draft's unconfirmed application holds no grant snapshot and is read from the live
  // Promotion — the one loader decides which, so this card and the billing engine agree.
  const { loadPromotionGrantSnapshots } = await import('./assigned-plan-snapshot');
  const byApplication = await loadPromotionGrantSnapshots(gymId, appIds);
  const grants = new Map<string, { action: unknown; value: unknown; quantity: unknown; category: ProductBenefitCategory }>();
  for (const [appId, list] of byApplication) {
    for (const g of list) {
      grants.set(`${appId}:${g.productId}`, {
        action: g.benefit.action, value: g.benefit.value, quantity: g.quantity, category: g.category,
      });
    }
  }
  for (const row of rows as any[]) {
    const lineId = Number(row.recurrent_snapshot_id);
    const line = lineById.get(lineId)!;
    const grant = grants.get(`${row.id}:${line.productId}`);
    if (!grant) continue;
    const snap = typeof row.snapshot === 'string' ? JSON.parse(row.snapshot) : row.snapshot;
    const benefit = toProductBenefit('promotion', grant.action, grant.value);
    const before = running.get(lineId) ?? line.listUnit;
    const after = promotionalPrice(before, benefit);
    if (after == null) continue;
    running.set(lineId, after);
    const entry = out.get(lineId) ?? { promotions: [], final: null, finalUnit: null };
    entry.promotions.push(shapeAppliedPromotion({
      id: row.id, promotion_id: row.promotion_id,
      promotion_name: snap?.name ?? row.promotion_name ?? `Promotion #${row.promotion_id}`,
      benefit_action: benefit.action, benefit_value: benefit.value,
      duration_cycles: promotionDurationCycles(grant.category, grant.quantity),
      regular_amount: Math.round(before * line.quantity * 100) / 100,
      final_amount: Math.round(after * line.quantity * 100) / 100,
      applied_at: row.applied_at ?? null,
      // #2624 stage 5: the frozen image first, then the one in the application's JSON snapshot; the live
      // Promotion only for a Draft reference, which has no snapshot yet.
      promotion_image_url: row.frozen_image_url ?? snap?.image_url ?? row.live_image_url ?? null,
      promotion_image_thumbnail_url: row.frozen_thumbnail_url ?? snap?.image_thumbnail_url ?? row.live_thumbnail_url ?? null,
    }));
    out.set(lineId, entry);
  }
  withFixedAdjustment();
  finalizeLines();
  return out;

  function finalizeLines() {
    for (const [lineId, entry] of out) {
      const line = lineById.get(lineId)!;
      const afterPromos = running.get(lineId) ?? line.listUnit;
      // #4339: a percentage is frozen as before; a fixed adjustment or a Waive applies after the
      // Promotions, per unit (the engine's own rule, `withServiceDirectAdjustment()`).
      const net = line.adjustment && line.adjustment.action !== 'percentage_discount'
        ? applyDirectAdjustment(afterPromos, line.adjustment).amount
        : line.pct != null ? afterPromos * (1 - line.pct / 100) : afterPromos;
      entry.final = Math.round(net * line.quantity * 100) / 100;
      entry.finalUnit = Math.round(net * 100) / 100;
    }
  }
}

/**
 * #1661 — the recurring Products of the member's Active (or Pending Payment)
 * ProductSet, in the purchase shape. A recurring purchase writes no
 * `member_products_oneoff_snapshot` row: it is a line of a ProductSet version,
 * whose own frozen columns (`unit_price`, `list_unit_price`, the Direct
 * Adjustment pair) are what is read — never the live catalogue.
 * Nothing is written; this is a projection.
 *
 * #2126 stage 3g: the lines are read from `product_periodical_snapshots` (kept
 * equal to each version's lines by stage 2's dual-write), with the legacy line
 * id (`source_id`) still reported as each line's `id`.
 */
/** #4339 — a row's Direct Adjustment as configured. */
function configuredAdjustment(row: any): { direct_adjustment_action: string | null; direct_adjustment_value: number | null } {
  const adj = toDirectAdjustment(row.direct_adjustment_action, row.direct_adjustment_value);
  return { direct_adjustment_action: adj?.action ?? null, direct_adjustment_value: adj?.value ?? null };
}

/** #4338/#4339 stage 3 — the percentage a recurring line froze on its `unit_price` (#1521), from its pair. */
const frozenPercent = (row: any): number | null =>
  directAdjustmentPercent(toDirectAdjustment(row.direct_adjustment_action, row.direct_adjustment_value));

async function loadRecurringPurchases(
  gymId: string,
  memberId: number,
  /**
   * #3847 — `ended`: the lines of the Active version whose End Date has passed (#3539's bound,
   * the complement of the current list's `ends_at >= CURDATE()`), read as history: no Draft, no
   * action, status `cancelled`.
   */
  opts: { ended?: boolean } = {},
): Promise<MemberPurchasedProduct[]> {
  const ended = opts.ended === true;
  const { rows: setRows } = await db.query<any>(
    `SELECT s.source_id AS id, s.product_id, s.quantity, s.product_name AS item_name,
            s.product_type AS item_type, s.unit_price, s.list_price AS list_unit_price,
            s.direct_adjustment_action, s.direct_adjustment_value,
            (SELECT tb.tax_behavior FROM products tb WHERE tb.id = s.product_id AND tb.gym_id = s.gym_id) AS tax_behavior,
            s.billing_frequency AS item_billing_frequency,
            s.currency, s.starts_at, s.ends_at, s.created_at, s.origin, s.purchase_id, s.notes AS snapshot_notes, ps.status AS set_status, ps.id AS set_id,
            (SELECT src.ends_at FROM product_periodical_snapshots src
              WHERE src.id = s.copied_from_periodical_snapshot_id) AS source_ends_at,
            COALESCE(s.tax_rate_percent, (SELECT tr.rate_percent FROM products tp JOIN tax_rates tr ON tr.id = tp.tax_rate_id
                                           WHERE tp.id = s.product_id AND tp.gym_id = s.gym_id)) AS tax_rate_percent,
            COALESCE(s.line_ref, s.source_id) AS line_ref,
            ps.created_by AS set_created_by,
            pr.status AS payment_status, pr.billing_event_id AS billing_event_id,
            ${assignedMemberSql('s', 'ps.owner_member_id')} AS assigned_member_id,
            (SELECT am.name FROM members am WHERE am.id = ${assignedMemberSql('s', 'ps.owner_member_id')}) AS assigned_member_name
       FROM product_sets ps
       JOIN product_set_periodical_snapshots lnk ON lnk.product_set_id = ps.id
       JOIN product_periodical_snapshots s
         ON s.id = lnk.product_periodical_snapshot_id AND s.gym_id = ps.gym_id AND s.source_id IS NOT NULL
       LEFT JOIN payment_requests pr
              ON pr.id = ps.payment_request_id AND pr.gym_id = ps.gym_id
      WHERE ps.gym_id = ? AND ps.owner_member_id = ?
        AND ${ended
          ? `ps.status = 'active' AND s.ends_at IS NOT NULL AND s.ends_at < CURDATE()`
          : `ps.status IN ('active', 'pending_payment') AND (s.ends_at IS NULL OR s.ends_at >= CURDATE())`}
      ORDER BY s.created_at DESC, s.source_id DESC`,
    [gymId, memberId],
  );
  // #2126 stage 5c-2c-2: an unchanged line is linked by the Active version and by a Pending Payment one in
  // flight; it is one purchase, listed once (as the Active version's).
  const seenLines = new Set<number>();
  const rows = (setRows as any[])
    .sort((a, b) => Number(a.set_status !== 'active') - Number(b.set_status !== 'active'))
    .filter((r) => !seenLines.has(Number(r.id)) && seenLines.add(Number(r.id)))
    .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)) || Number(b.id) - Number(a.id));
  // #1882 — a line of the Active version that the member's open Draft no longer
  // carries (matched by `line_ref`, which a clone keeps) is pending termination:
  // the Draft only registers the removal, the Active version is untouched.
  // #2479 — the open (unexpired) Draft's own lines are listed too: a line the
  // Draft added shows as a Draft row, and a line it changed shows the Draft's
  // frozen figures, so the list reflects the Product Set being edited.
  const { rows: draftRows } = ended ? { rows: [] as any[] } : await db.query<any>(
    `SELECT s.source_id AS id, s.product_id, s.quantity, s.product_name AS item_name,
            s.product_type AS item_type, s.unit_price, s.list_price AS list_unit_price,
            s.direct_adjustment_action, s.direct_adjustment_value,
            (SELECT tb.tax_behavior FROM products tb WHERE tb.id = s.product_id AND tb.gym_id = s.gym_id) AS tax_behavior,
            s.billing_frequency AS item_billing_frequency,
            s.currency, s.starts_at, s.ends_at, s.created_at, s.origin, s.purchase_id, s.notes AS snapshot_notes, ps.id AS set_id,
            COALESCE(s.tax_rate_percent, (SELECT tr.rate_percent FROM products tp JOIN tax_rates tr ON tr.id = tp.tax_rate_id
                                           WHERE tp.id = s.product_id AND tp.gym_id = s.gym_id)) AS tax_rate_percent,
            COALESCE(s.line_ref, s.source_id) AS line_ref, ps.created_by AS set_created_by,
            ${assignedMemberSql('s', 'ps.owner_member_id')} AS assigned_member_id,
            (SELECT am.name FROM members am WHERE am.id = ${assignedMemberSql('s', 'ps.owner_member_id')}) AS assigned_member_name
       FROM product_sets ps
       JOIN product_set_periodical_snapshots lnk ON lnk.product_set_id = ps.id
       JOIN product_periodical_snapshots s
         ON s.id = lnk.product_periodical_snapshot_id AND s.gym_id = ps.gym_id AND s.source_id IS NOT NULL
      WHERE ps.gym_id = ? AND ps.owner_member_id = ? AND ${setCartLiveSql('ps')}
        AND (s.ends_at IS NULL OR s.ends_at >= CURDATE())
      ORDER BY s.created_at DESC, s.source_id DESC`,
    [gymId, memberId],
  );
  const hasDraft = !ended && (draftRows.length > 0 || (await db.query<any>(
    `SELECT id FROM product_sets WHERE gym_id = ? AND owner_member_id = ? AND status = 'in_cart' LIMIT 1`,
    [gymId, memberId],
  )).rows.length > 0);
  const draftByRef = new Map<number, any>(draftRows.map((r: any) => [Number(r.line_ref), r]));
  const activeRefs = new Set(rows.map((r: any) => Number(r.line_ref)));
  const today = new Date().toISOString().slice(0, 10);
  const dayOf = (v: unknown): string | null => (v == null ? null : (v instanceof Date ? v.toISOString() : String(v)).slice(0, 10));
  const lineInput = (r: any) => {
    const quantity = Number(r.quantity) || 1;
    const unit = Number(r.unit_price);
    const listUnit = r.list_unit_price == null ? unit : Number(r.list_unit_price);
    return {
      id: Number(r.id), productSetId: Number(r.set_id), productId: Number(r.product_id), listUnit, quantity,
      pct: frozenPercent(r),
      adjustment: adjustmentInStoredBasis(
        toDirectAdjustment(r.direct_adjustment_action, r.direct_adjustment_value), r.tax_behavior, r.tax_rate_percent),
    };
  };
  // #2126 stage 5c-2c-2: a line the Draft links unchanged has the Active version's id, so the Draft's
  // Promotions on it and the Active version's are read apart, each for its own set.
  const activePromos = await loadRecurringLinePromotions(gymId, rows.map(lineInput));
  const draftPromos = await loadRecurringLinePromotions(gymId, draftRows.map(lineInput));
  const promosFor = (row: any) => (draftRows.includes(row) ? draftPromos : activePromos).get(Number(row.id));
  const figures = (row: any) => {
    const quantity = Number(row.quantity) || 1;
    const unit = Number(row.unit_price);
    const amount = Math.round(unit * quantity * 100) / 100;
    // #2479 — `list_unit_price` is only stored beside a direct discount; without
    // one, `unit_price` *is* the list price (the same rule `lineInputs` prices the
    // line's Promotions from), so the regular price is never the promoted amount.
    const listUnit = row.list_unit_price == null ? unit : Number(row.list_unit_price);
    const listPrice = Math.round(listUnit * quantity * 100) / 100;
    const pct = frozenPercent(row);
    return { amount, listPrice, pct, unit, listUnit, quantity };
  };
  const draftOnly: MemberPurchasedProduct[] = draftRows
    .filter((r: any) => !activeRefs.has(Number(r.line_ref)))
    .map((row: any) => {
      const { amount: baseAmount, listPrice, pct, unit, listUnit } = figures(row);
      const lp = promosFor(row);
      const amount = lp?.final ?? baseAmount;
      const unitAmount = lp?.finalUnit ?? unit;
      return {
        id: -Number(row.id),
        product_id: Number(row.product_id),
        status: 'in_cart' as const, // #2949 stage 1: a line of the open Draft reads In Cart, like a one-time purchase
        product_name: row.item_name,
        product_type: row.item_type,
        billing_frequency: row.item_billing_frequency ?? null,
        units: null,
        amount,
        currency: row.currency ?? 'EUR',
        purchased_at: row.starts_at ?? null,
        created_at: row.created_at ?? null,
        created_by: row.set_created_by ?? null,
        origin: toItemOrigin(row.origin),
        regular_amount: listPrice ?? amount,
        unit_amount: unitAmount,
        regular_unit_amount: listUnit,
        promotion: lp?.promotions[0] ?? null,
        promotions: lp?.promotions ?? [],
        list_price: listPrice,
        direct_discount_amount: pct != null && listPrice != null ? Math.round(((lp ? lp.promotions[lp.promotions.length - 1].final_amount : listPrice) * pct / 100) * 100) / 100 : null,
        ...configuredAdjustment(row),
        tax_rate_percent: row.tax_rate_percent == null ? null : Number(row.tax_rate_percent),
        payment_status: null,
        billing_event_id: null,
        purchase_id: row.purchase_id == null ? null : Number(row.purchase_id),
        source: 'recurring' as const,
        ends_at: dayOf(row.ends_at),
        can_cancel_immediately: false,
        draft_line_id: Number(row.id),
        quantity: Number(row.quantity) || 1,
        assigned_member_id: row.assigned_member_id == null ? null : Number(row.assigned_member_id),
        assigned_member_name: row.assigned_member_name ?? null,
        product_notes: row.snapshot_notes ?? null,
      };
    });
  const activeRows: MemberPurchasedProduct[] = rows.map((active: any) => {
    const row = hasDraft ? (draftByRef.get(Number(active.line_ref)) ?? active) : active;
    // #3358 stage 2 — the shared cancellation lifecycle, derived from the committed line, its
    // source's end date and the open Draft's copy (`productLineLifecycle()`).
    const draftLine = draftByRef.get(Number(active.line_ref));
    const committedEndsOn = dayOf(active.ends_at);
    const lifecycle = ended
      ? 'cancelled' as const
      : active.set_status === 'active'
      ? productLineLifecycle({
        committedEndsOn,
        committedSourceEndsOn: dayOf(active.source_ends_at),
        draft: hasDraft ? { carries: draftLine != null, endsOn: dayOf(draftLine?.ends_at) } : undefined,
        today,
      })
      : null;
    const { amount: baseAmount, listPrice, pct, unit, listUnit } = figures(row);
    const lp = promosFor(row);
    const amount = lp?.final ?? baseAmount;
    const unitAmount = lp?.finalUnit ?? unit;
    return {
      id: -Number(active.id),
      product_id: Number(row.product_id),
      status: lifecycle ?? 'pending_payment',
      product_name: row.item_name,
      product_type: row.item_type,
      billing_frequency: row.item_billing_frequency ?? null,
      units: null,
      amount,
      currency: row.currency ?? 'EUR',
      purchased_at: row.starts_at ?? null,
      created_at: row.created_at ?? null,
      created_by: active.set_created_by ?? null,
      origin: toItemOrigin(row.origin),
      regular_amount: listPrice ?? amount,
        unit_amount: unitAmount,
        regular_unit_amount: listUnit,
      promotion: lp?.promotions[0] ?? null,
      promotions: lp?.promotions ?? [],
      list_price: listPrice,
      direct_discount_amount: pct != null && listPrice != null ? Math.round(((lp ? lp.promotions[lp.promotions.length - 1].final_amount : listPrice) * pct / 100) * 100) / 100 : null,
        ...configuredAdjustment(row),
      tax_rate_percent: row.tax_rate_percent == null ? null : Number(row.tax_rate_percent),
      payment_status: active.payment_status ?? null,
      billing_event_id: active.billing_event_id == null ? null : Number(active.billing_event_id),
      purchase_id: row.purchase_id == null ? null : Number(row.purchase_id),
      source: 'recurring' as const,
      ends_at: committedEndsOn,
      starts_in_future: lifecycle === 'active' && startsInFuture(dayOf(active.starts_at) ?? today, today),
      can_cancel_immediately: !ended && lifecycle != null && canCancelLineImmediately(lifecycle, committedEndsOn, today),
      // A line the Draft removes or cancels is no longer edited from the list.
      draft_line_id: (lifecycle === 'active' || lifecycle === 'active_cancel_at_period_end') && draftLine != null
        ? Number(draftLine.id) : null,
      quantity: Number(row.quantity) || 1,
      assigned_member_id: row.assigned_member_id == null ? null : Number(row.assigned_member_id),
      assigned_member_name: row.assigned_member_name ?? null,
      product_notes: row.snapshot_notes ?? null,
    };
  });
  return [...activeRows, ...draftOnly];
}
