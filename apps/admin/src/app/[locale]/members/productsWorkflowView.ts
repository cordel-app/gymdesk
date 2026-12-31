// #1613 — the Products tab's unified workflow, decided without React.
//
// The ProductSet's status, whether a change affects billing and what the
// review's diff contains are the server's (`/product-sets`, `…/review`); this
// module only combines them into the three answers the tab shows: the PS Status
// chip, the billing section's mode and whether the one global Save & Pay is on.
// It prices nothing and never reads the form's dirty state.

import type { ProductSetSummary } from './membershipConfiguration';
import { productSetPlanNames } from './productSetView';

/**
 * The `members.ps_status_*` suffix of a ProductSet status, `null` for no
 * ProductSet or a status the build does not know.
 *
 * #2804 — the status is the ProductSet's own and nothing else: an Active set
 * that holds no plan and no Products (everything was cancelled), or only a plan
 * that cancels on its end date, is still Active. This reverses #2264, which
 * read an empty Active set as None.
 */
const PS_STATUSES = ['in_cart', 'pending_payment', 'active', 'superseded'] as const;
export function psStatusKey(current: ProductSetSummary | null): string | null {
  const s = current?.status;
  return s && (PS_STATUSES as readonly string[]).includes(s) ? s : null;
}

/** A one-off purchase waiting for its payment: it will generate an immediate Billing Event. */
export function pendingOneOffCount(purchases: Array<{ status: string }>): number {
  return purchases.filter((p) => p.status === 'pending_payment').length;
}

/**
 * #2965 — the standalone cart: the one-time purchases waiting in the cart that no Product Set
 * carries. The server marks exactly those with `cart_expires_at` (#2962).
 */
export function standaloneCartCount(purchases: Array<{ status: string; cart_expires_at?: string | null }>): number {
  return purchases.filter((p) => p.status === 'in_cart' && p.cart_expires_at != null).length;
}

/** #3554 — the names of the same purchases `standaloneCartCount()` counts, in list order. */
export function standaloneCartNames(purchases: Array<{ status: string; cart_expires_at?: string | null; product_name: string }>): string[] {
  return purchases.filter((p) => p.status === 'in_cart' && p.cart_expires_at != null).map((p) => p.product_name);
}

/**
 * #3274 follow-up — the cart's one countdown, in seconds, or `null` when nothing is In Cart.
 * The clock is the purchase's (`purchases.expires_at`): the server reports it as the in-cart
 * Product Set's `expires_in_seconds` and as each standalone purchase's `cart_expires_at`, and
 * both read that one value, so the earliest is the cart's. The Product Set itself shows none.
 */
export function cartExpirySeconds(
  current: Pick<ProductSetSummary, 'status' | 'expired' | 'expires_in_seconds'> | null,
  purchases: Array<{ status: string; cart_expires_at?: string | null }>,
  nowMs: number,
): number | null {
  const candidates: number[] = [];
  if (current?.status === 'in_cart' && !current.expired && current.expires_in_seconds != null) {
    candidates.push(Math.max(0, current.expires_in_seconds));
  }
  for (const p of purchases) {
    if (p.status !== 'in_cart' || !p.cart_expires_at) continue;
    const at = Date.parse(p.cart_expires_at);
    if (Number.isFinite(at)) candidates.push(Math.max(0, Math.floor((at - nowMs) / 1000)));
  }
  return candidates.length === 0 ? null : Math.min(...candidates);
}

/** #3274 follow-up — whether the member has a cart In Cart (an in-cart set or standalone purchases). */
export function hasCartInCart(
  current: Pick<ProductSetSummary, 'status' | 'expired'> | null,
  purchases: Array<{ status: string; cart_expires_at?: string | null }>,
): boolean {
  return (current?.status === 'in_cart' && !current.expired) || standaloneCartCount(purchases) > 0;
}

/** The review answer reduced to what the mode needs. */
export interface ReviewSummary {
  changes: unknown[];
  /** #2860 — the commit charge broken down line by line; its total is `amount_due`. */
  initial_payment?: InitialPaymentLike;
  /** #2860 — what the Draft contracts, for whom and how often; no amounts. */
  contracted_items?: ContractedItemLike[];
  amount_due: number | null;
  /**
   * #3114 stage 3 — the owner's plans this commit reactivates (`to_be_reactivated`) or cancels
   * (`to_be_canceled`). They change no line of the diff and may owe nothing today, yet they are
   * what the cart commits, so they count as changes (`pendingPlanChangeCount()`).
   */
  plans_to_reactivate?: Array<{ user_membership_id: number; plan_name: string | null }>;
  plans_to_cancel?: Array<{ user_membership_id: number; plan_name: string | null }>;
  /** #3358: the plans cancelling at their period end that this commit cancels today instead. */
  plans_to_cancel_immediately?: Array<{ user_membership_id: number; plan_name: string | null }>;
  /** #3358 stage 2: the recurring Product lines this commit cancels today instead of at their End Date. */
  lines_to_cancel_immediately?: Array<{ line_id: number; product_name: string | null }>;
  /** #3439 — the plans this commit cancels today, each with its included Products nested under it. */
  immediate_cancellations?: ImmediateCancellationLike[];
}

/** #3439 — one entry of `immediate_cancellations` (`immediateCancellationItems()`): no amount. */
export interface ImmediateCancellationLike {
  kind: 'plan';
  name: string;
  ends_on: string | null;
  members: Array<{ member_id: number; name: string | null }>;
  included: Array<{ name: string; billing_frequency: string | null; quantity: number; members: Array<{ member_id: number; name: string | null }> }>;
}

/** #3114 stage 3 — how many plans the cart reactivates or cancels. */
export function pendingPlanChangeCount(
  review: Pick<ReviewSummary, 'plans_to_reactivate' | 'plans_to_cancel' | 'plans_to_cancel_immediately' | 'lines_to_cancel_immediately'> | null,
): number {
  return (review?.plans_to_reactivate?.length ?? 0) + (review?.plans_to_cancel?.length ?? 0)
    + (review?.plans_to_cancel_immediately?.length ?? 0)
    // #3358 stage 2 — a Product cancelled today changes no diff line either, and is what the cart commits.
    + (review?.lines_to_cancel_immediately?.length ?? 0);
}

/** Whether the Draft's review lists anything to commit: a diff line or a plan reactivated or cancelled. */
function reviewHasChanges(review: ReviewSummary | null): boolean {
  return (review?.changes.length ?? 0) > 0 || pendingPlanChangeCount(review) > 0;
}

/**
 * #3114 stage 3 — the in-flight set's title in the Summary: its own plans, else the plans the cart
 * reactivates (a cart that only reactivates a plan carries no plan of its own, and is not
 * "Products only"). `null` falls back to the Products-only wording.
 */
export function inFlightSetTitle(
  set: Pick<ProductSetSummary, 'plans'>, review: Pick<ReviewSummary, 'plans_to_reactivate'> | null,
): string | null {
  const own = productSetPlanNames(set);
  if (own) return own;
  const names = (review?.plans_to_reactivate ?? []).map((p) => p.plan_name).filter((n): n is string => !!n);
  return names.length > 0 ? names.join(', ') : null;
}

/** #2860 — `initial_payment` of the review (`initialPaymentBreakdown()`), every figure the server's. */
export interface InitialPaymentLike {
  /** #2890 — the lines' totals before discounts. */
  total_before_discounts: number;
  lines: Array<{
    name: string | null;
    /** #3763 — the line's kind (`membership_fee`, `product`, …); absent on a read that carries none. */
    kind?: string | null;
    quantity: number; unit_price: number; line_total: number; discount: number;
    /** #3282 stage 3 — Price (the cart's final price, prorated) and Base Price (before discounts). */
    price?: number; base_price?: number;
    /** #3381 — what one unit is charged (amount ÷ quantity), and how a prorated one is made up. */
    charged_unit_price?: number;
    charged_unit_breakdown?: { quantity: number; unit_price: number; days: number; period_days: number } | null;
    /** #3381 stage 2 — the factors behind `base_price` (Qty × full-period unit price × proration). */
    base_price_breakdown?: { quantity: number; unit_price: number; days: number | null; period_days: number | null } | null;
    promotion_name: string | null; treatment_action: string | null; treatment_value: number | null;
    tax_rate_percent: number | null; tax_amount: number; amount: number;
    /** #2883 — the Pre-paid periods a Membership Fee line covers, and their cadence; `null` elsewhere. */
    prepaid_periods?: number | null; prepaid_cadence?: { interval: number; unit: string } | null;
    /** #3960 stage 2 — the prepaid periods a Promotion's Pay Beforehand lump collects, grouped by price. */
    prepaid_breakdown?: { source: 'promotion' | 'regular' | 'plan_waiver'; periods: number; amount: number }[] | null;
    /** #2970 — the prorated stretch and the full prepaid periods of a Membership Fee's first charge. */
    fee_split?: {
      /** `null` on a split fee's prepayment line (#3440 stage 2). */
      prorated: { days: number; period_days: number; start: string; end: string; amount: number } | null;
      prepaid: { periods: number; start: string; end: string; amount: number } | null;
    } | null;
    /** #3165 stage 2 — the partial first period the line was prorated to, by its own billing calendar. */
    proration?: { days: number; period_days: number } | null;
    /** #3645 — a renewing Session Benefit's quantity summed over its renewals in the billing cycle. */
    session_allowance?: SessionAllowanceLike | null;
    /** #3270 — the line's persisted source (#3254): `plan`, `product`, or `null` where none applies. */
    source?: 'plan' | 'product' | null;
    /** #3284 — every treatment that explains the amount, classified by the server, in order applied. */
    reasons?: LineReasonLike[];
    /**
     * #3284 stage 2 — the line's stable identity (the target of Waive / Revert waive), whether the
     * staff Initial Payment waive applies to it, and whether it may be waived. The server decides all
     * three; absent on a read that carries none.
     */
    line_key?: string | null;
    waived?: boolean;
    waivable?: boolean;
    /** #3284 stage 3 — why the server disabled Waive on this line; `null` when it did not. */
    waive_refusal?: 'nothing_to_waive' | null;
    /**
     * #4696 — a line that starts in the future: its first charge date and amount, whether staff chose
     * to collect it now (`prepaid`) and whether they may. Unless prepaid it is €0.00 in this payment.
     */
    effective_date?: string | null; scheduled_amount?: number | null;
    prepaid?: boolean; prepayable?: boolean;
  }>;
  subtotal_excl_tax: number;
  discount_total: number;
  taxes: Array<{ rate_percent: number | null; base: number; tax: number }>;
  tax_total: number;
  total: number | null;
}

export interface ContractedMemberLike { member_id: number; name: string | null }

/** #2860 — one item of `contracted_items` (`contractedItems()`): it carries no amount by design. */
export interface ContractedItemLike {
  kind: 'plan' | 'product';
  name: string;
  period: 'one_off' | 'recurring';
  billing_frequency: string | null;
  cadence: { interval: number; unit: string } | null;
  quantity: number | null;
  /** #3007 stage 4 — the Draft ends this item; shown as deleted with this effective end date. */
  pending_deletion?: { ends_on: string | null } | null;
  /** #3114 stage 3 — the cart reactivates this plan (the same assignment); open-ended once committed. */
  pending_reactivation?: boolean;
  members: ContractedMemberLike[];
  included: Array<{ name: string; billing_frequency: string | null; quantity: number; members: ContractedMemberLike[] }>;
}

/**
 * #3162 — what the cancel-cart confirmation lists: the cart's plan names and Product names, from the
 * review's `contracted_items` (the server's own list of what the In Cart ProductSet contracts), in its
 * order. A section with nothing to list is empty and the dialog omits it.
 */
export function cartCancelContents(review: Pick<ReviewSummary, 'contracted_items'> | null): { plans: string[]; products: string[] } {
  const items = review?.contracted_items ?? [];
  return {
    plans: items.filter((i) => i.kind === 'plan').map((i) => i.name),
    products: items.filter((i) => i.kind === 'product').map((i) => i.name),
  };
}

/**
 * #3162 — the cancel-cart confirmation's opening sentence: it announces the lists under it, or, for a
 * cart with nothing to list, stands alone (no dangling "which includes:").
 */
export function cartCancelIntroKey(contents: { plans: string[]; products: string[] }): 'ps_cancel_intro' | 'ps_cancel_intro_empty' {
  return contents.plans.length + contents.products.length > 0 ? 'ps_cancel_intro' : 'ps_cancel_intro_empty';
}

/** Recurring items (plans first, as the server lists them) apart from one-off ones. */
export function splitContracted(items: ContractedItemLike[]): { recurring: ContractedItemLike[]; oneOff: ContractedItemLike[] } {
  return {
    recurring: items.filter((i) => i.period === 'recurring'),
    oneOff: items.filter((i) => i.period === 'one_off'),
  };
}

/** The members an item is for, joined; `null` when it names none (the whole family). */
export function contractedMembersText(members: ContractedMemberLike[]): string | null {
  const names = members.map((m) => m.name ?? `#${m.member_id}`);
  return names.length > 0 ? names.join(', ') : null;
}

/**
 * What a line's discount is: the Promotion's name, else its own treatment as a
 * locale key (a percentage, or a waiver). `null` when nothing was taken off.
 */
export function discountText(l: InitialPaymentLike['lines'][number]):
  { key: string; values?: Record<string, string | number>; text?: undefined } | { key?: undefined; text: string } | null {
  if (l.discount <= 0) return null;
  if (l.promotion_name) return { text: l.promotion_name };
  if (l.treatment_action === 'waive') return { key: 'checkout_discount_waived' };
  if (l.treatment_action === 'percentage_discount' && l.treatment_value != null) {
    return { key: 'checkout_discount_percent', values: { percent: l.treatment_value } };
  }
  return { key: 'checkout_discount_direct' };
}

/** #3284 — one treatment of a line as the server classified it (`lineReasons()`). */
export interface LineReasonLike {
  type: 'benefit' | 'discount' | 'manual_adjustment';
  source: string;
  code: string | null;
  action: string;
  value: number | null;
  /** #4563 — a manual Fixed Discount / Fixed Price's VAT-inclusive amount per unit; absent otherwise. */
  gross_value?: number | null;
  name: string | null;
  /** #3282 — how long the Promotion lasts (a count of one billing period); absent when it states none. */
  duration?: { count: number; unit: string } | null;
}

/**
 * #4371 — a Promotion reason reads `{name} — {benefit} ({duration})` (`members` namespace): the
 * duration by its unit, and `once` for a Promotion reason that states none (a one-off or session
 * grant counts units, not periods, so it is granted once).
 */
export const PROMOTION_DURATION_KEYS: Record<string, string> = {
  week: 'checkout_reason_promotion_duration_week',
  four_weeks: 'checkout_reason_promotion_duration_four_weeks',
  month: 'checkout_reason_promotion_duration_month',
  year: 'checkout_reason_promotion_duration_year',
};

/** #4371 — what a Promotion grants on the line, by the action the engine applied (`members` namespace). */
export function promotionBenefitPart(action: string, value: number | null): ReasonPart {
  if (action === 'waive' || action === 'included') return { key: 'checkout_reason_promotion_benefit_free' };
  if (action === 'percentage_discount' && value != null) {
    return Number(value) >= 100
      ? { key: 'checkout_reason_promotion_benefit_free' }
      : { key: 'checkout_reason_promotion_benefit_percent', values: { percent: Number(value) } };
  }
  if (action === 'fixed_discount') return { key: 'checkout_reason_promotion_benefit_fixed_discount' };
  if (action === 'fixed_price') return { key: 'checkout_reason_promotion_benefit_fixed_price' };
  return { key: 'checkout_reason_promotion_benefit_discount' };
}

/** #4371 — how long a Promotion lasts, as its reason reads it; `once` when it states no duration. */
export function promotionDurationPart(duration: { count: number; unit: string } | null | undefined): ReasonPart {
  const key = duration && Number.isInteger(duration.count) && duration.count > 0 ? PROMOTION_DURATION_KEYS[duration.unit] : undefined;
  return key ? { key, values: { count: duration!.count } } : { key: 'checkout_reason_promotion_duration_once' };
}

/** #4371 — a locale key and its values, resolved into a value of the entry's own key. */
export interface ReasonPart {
  key: string;
  values?: Record<string, string | number>;
}

/** #3284 — the locale key of a reason's type label (Benefit / Promotion / Manual adjustment). */
export const LINE_REASON_TYPE_KEYS: Record<LineReasonLike['type'], string> = {
  benefit: 'checkout_reason_type_benefit',
  discount: 'checkout_reason_type_discount',
  manual_adjustment: 'checkout_reason_type_manual_adjustment',
};

export interface DiscountEntry {
  /** What the treatment is: a Promotion's name, else a locale key with its values. */
  text?: string;
  key?: string;
  values?: Record<string, string | number>;
  /** #4371 — values of `key` that are themselves translated (a Promotion's benefit and duration). */
  parts?: Record<string, ReasonPart>;
  /** #4563 — values of `key` that are amounts, formatted by the caller with the gym's format. */
  amounts?: Record<string, number>;
  /** The locale key of the bold label before the detail, `null` for a line read without reasons (a legacy single treatment). */
  typeKey: string | null;
  /** What goes between the bold label and the detail (#3284: `Initial payment: waived`, `Benefit waive`). */
  separator: ' ' | ': ';
}

/**
 * #3284 — every treatment of a line, each with its label, in the order the engine applied them. The
 * server classifies (`type`); this only words it: a bold label followed by the detail in normal text
 * (`**Manual adjustment** Direct discount 50%`, `**Initial payment**: waived`). A line the server sent
 * no reasons for falls back to the single primary treatment (`discountText()`), unlabelled. `[]` when
 * nothing explains the line.
 */
export function discountEntries(l: InitialPaymentLike['lines'][number]): DiscountEntry[] {
  const reasons = l.reasons ?? [];
  if (reasons.length === 0) {
    const d = discountText(l);
    return d ? [{ ...d, typeKey: null, separator: ' ' }] : [];
  }
  return reasons.map((r): DiscountEntry => {
    // #3284 stage 2 — the staff waive has a label of its own: "Initial payment: waived".
    if (r.code === INITIAL_PAYMENT_WAIVE_CODE) {
      return { key: 'checkout_reason_initial_payment_waived', typeKey: 'checkout_reason_type_initial_payment', separator: ': ' };
    }
    const typeKey = LINE_REASON_TYPE_KEYS[r.type] ?? null;
    if (r.type === 'discount' && r.name) {
      // #4371 — `Promoción Camiseta — Free (once)`: the Promotion's name, what it grants and how long it lasts.
      return {
        key: 'checkout_reason_promotion', values: { name: r.name },
        parts: { benefit: promotionBenefitPart(r.action, r.value), duration: promotionDurationPart(r.duration) },
        typeKey, separator: ' ',
      };
    }
    // #4563 — a manual adjustment states its type and figure: `Manual adjustment: 10% discount`,
    // `Manual adjustment: 10,00 € fixed discount`. The amount is the VAT-inclusive figure staff typed
    // (`gross_value`); a reason stored without one (before #4563) reads its type alone.
    if (r.type === 'manual_adjustment') {
      const manual = manualAdjustmentDetail(r);
      if (manual) return { ...manual, typeKey, separator: ': ' };
    }
    if (r.action === 'waive') return { key: 'checkout_reason_detail_waive', typeKey, separator: ' ' };
    if (r.action === 'fixed_price') return { key: 'checkout_reason_detail_fixed_price', typeKey, separator: ' ' };
    if (r.action === 'fixed_discount') return { key: 'checkout_reason_detail_fixed_discount', typeKey, separator: ' ' };
    if (r.action === 'percentage_discount' && r.value != null) {
      return { key: 'checkout_discount_percent', values: { percent: r.value }, typeKey, separator: ' ' };
    }
    return { key: 'checkout_discount_direct', typeKey, separator: ' ' };
  });
}

/** #4371 — the detail of a reason in the active language, its translated parts resolved first. */
export function reasonDetailText(
  entry: Pick<DiscountEntry, 'text' | 'key' | 'values' | 'parts' | 'amounts'>,
  translate: (key: string, values?: Record<string, string | number>) => string,
  formatAmount: (amount: number) => string = (amount) => amount.toFixed(2),
): string {
  if (!entry.key) return entry.text ?? '';
  const values: Record<string, string | number> = { ...(entry.values ?? {}) };
  for (const [name, amount] of Object.entries(entry.amounts ?? {})) values[name] = formatAmount(amount);
  for (const [name, part] of Object.entries(entry.parts ?? {})) values[name] = translate(part.key, part.values);
  return translate(entry.key, values);
}

/**
 * #4563 — the detail of a manual adjustment reason (`members` namespace), one per supported type:
 * `Waive`, `{percent}% discount`, `{amount} fixed discount`, `Fixed price {amount}`. A fixed amount is
 * the VAT-inclusive figure per unit (`gross_value`), formatted by the caller; without one the type
 * reads alone. `null` for an action outside the four (the caller falls back).
 */
export function manualAdjustmentDetail(
  r: Pick<LineReasonLike, 'action' | 'value' | 'gross_value'>,
): Pick<DiscountEntry, 'key' | 'values' | 'amounts'> | null {
  const gross = r.gross_value != null && Number.isFinite(Number(r.gross_value)) ? Number(r.gross_value) : null;
  switch (r.action) {
    case 'waive':
    case 'included':
      return { key: 'checkout_reason_manual_waive' };
    case 'percentage_discount':
      return r.value != null ? { key: 'checkout_reason_manual_percent', values: { percent: Number(r.value) } } : null;
    case 'fixed_discount':
      return gross != null
        ? { key: 'checkout_reason_manual_fixed_discount', amounts: { amount: gross } }
        : { key: 'checkout_reason_manual_fixed_discount_plain' };
    case 'fixed_price':
      return gross != null
        ? { key: 'checkout_reason_manual_fixed_price', amounts: { amount: gross } }
        : { key: 'checkout_reason_manual_fixed_price_plain' };
    default:
      return null;
  }
}

/** #3284 stage 2 — the reason code of the staff Initial Payment waive (`initialPaymentWaiver.ts`). */
export const INITIAL_PAYMENT_WAIVE_CODE = 'initial_payment_waive';

/**
 * #3284 stage 2 — the per-line action of the Initial Payment table: Revert waive on a waived line,
 * an enabled Waive on a line the server says may be waived, and nothing at all otherwise (#3440):
 * a line with nothing to waive (€0.00) gets no button and no explanatory text, and a line the read
 * gave no identity gets none either. Since stage 2 every positive line is waivable, a Membership
 * Fee's prorated stretch and its prepayment each on its own line.
 * The server re-judges every request; this only picks the button.
 */
export function initialPaymentLineAction(
  l: Pick<InitialPaymentLike['lines'][number], 'line_key' | 'waived' | 'waivable'>,
): { kind: 'waive' | 'revert'; lineKey: string } | null {
  if (!l.line_key) return null;
  if (l.waived) return { kind: 'revert', lineKey: l.line_key };
  if (l.waivable === true) return { kind: 'waive', lineKey: l.line_key };
  return null;
}

/**
 * #4696 — the action beside Waive on a line that starts in the future: Pre-pay it now, or undo that
 * choice. The two never apply together: the server offers no Waive on a pre-paid line.
 */
export function initialPaymentPrepayAction(
  l: Pick<InitialPaymentLike['lines'][number], 'line_key' | 'prepaid' | 'prepayable'>,
): { kind: 'prepay' | 'revert-prepay'; lineKey: string } | null {
  if (!l.line_key) return null;
  if (l.prepaid) return { kind: 'revert-prepay', lineKey: l.line_key };
  return l.prepayable === true ? { kind: 'prepay', lineKey: l.line_key } : null;
}

/** #4696 — the note under a line that starts in the future; `null` on a line due now. */
export function futureStartNoteKey(
  l: Pick<InitialPaymentLike['lines'][number], 'effective_date' | 'scheduled_amount' | 'prepaid' | 'waived'>,
): 'checkout_future_prepaid' | 'checkout_future_waived' | 'checkout_future_scheduled' | null {
  if (!l.effective_date || l.scheduled_amount == null) return null;
  if (l.prepaid) return 'checkout_future_prepaid';
  return l.waived ? 'checkout_future_waived' : 'checkout_future_scheduled';
}

/**
 * #3440 stage 2 — a Waive above this amount (VAT included) is confirmed first; at or below it the
 * waive is sent at once. The confirmation never hides or disables the button, and Revert needs none.
 */
export const WAIVE_CONFIRMATION_THRESHOLD = 50;

/** Whether clicking Waive on this line asks for confirmation first. */
export function waiveNeedsConfirmation(kind: 'waive' | 'revert', amount: number): boolean {
  return kind === 'waive' && Number(amount) > WAIVE_CONFIRMATION_THRESHOLD;
}

/** #3284 — the locale key a refused waive request is worded with (`members` namespace, the error line). */
export const WAIVE_REFUSAL_KEYS: Record<string, string> = {
  nothing_to_waive: 'checkout_waive_unavailable',
  already_prepaid: 'checkout_choice_changed',
  already_waived: 'checkout_choice_changed',
  not_future: 'checkout_choice_changed',
  nothing_to_prepay: 'checkout_choice_changed',
};

/** #2890 — a line a benefit or discount takes all the way down to €0.00. */
export function lineReducedToZero(l: Pick<InitialPaymentLike['lines'][number], 'amount' | 'discount'>): boolean {
  return l.discount > 0 && l.amount === 0;
}

/**
 * #3285 — a line's label in the Save & Pay confirmation's compact list: the item's name, with
 * its quantity appended (`Locker Rental × 5`) only when more than one unit is charged. The
 * amount beside it is the server's VAT-inclusive `amount`; nothing here prices anything.
 */
/**
 * #3381 stage 2 — the formula under a line's Base Price, with the server's own factors:
 * `2 × 7.50 € × 6/30`, or `2 × 7.50 €` on an unprorated line. Presentation only.
 */
export function basePriceFormula(
  b: NonNullable<InitialPaymentLike['lines'][number]['base_price_breakdown']>, money: (n: number) => string,
): string {
  const head = `${b.quantity} × ${money(b.unit_price)}`;
  return b.days != null && b.period_days != null ? `${head} × ${b.days}/${b.period_days}` : head;
}

/** #3645 — the server's breakdown of a Session Benefit quantity summed over its renewals. */
export interface SessionAllowanceLike {
  per_renewal: number;
  renewals: number;
  frequency: string;
  cadence: { interval: number; unit: string };
}

const ALLOWANCE_FREQUENCIES = ['week', 'four_weeks', 'month', 'year'];
const ALLOWANCE_PERIODS: Record<string, string> = { '1_month': 'month', '4_week': 'four_weeks', '1_week': 'week', '1_year': 'year' };

/**
 * #3645 — the note under a Session Benefit line whose quantity sums several renewals ("5 sessions =
 * 1 per week across this monthly billing period"): the locale keys and values, read from the
 * server's own breakdown and the line's quantity. `null` when there is no breakdown, the quantity
 * no longer matches it, or the Frequency or the billing cadence has no wording.
 */
export function sessionAllowanceNote(
  l: Pick<InitialPaymentLike['lines'][number], 'quantity' | 'session_allowance'>,
): { frequencyKey: string; periodKey: string; quantity: number; perRenewal: number } | null {
  const a = l.session_allowance;
  if (!a || !(a.renewals > 1) || a.per_renewal * a.renewals !== l.quantity) return null;
  const period = ALLOWANCE_PERIODS[`${a.cadence.interval}_${a.cadence.unit}`];
  if (!ALLOWANCE_FREQUENCIES.includes(a.frequency) || !period) return null;
  return {
    frequencyKey: `checkout_allowance_frequency_${a.frequency}`,
    periodKey: `checkout_allowance_period_${period}`,
    quantity: l.quantity,
    perRenewal: a.per_renewal,
  };
}

/**
 * #3763 — the item an Initial Payment line names. A Membership Fee line reads
 * "Membership Fee · <plan>" (`feeLabel` is the page's locale key, given the plan name), prorated or
 * not, so it is told apart from a Product and from another plan's fee; every other line is its name.
 */
export function initialPaymentLineName(
  l: Pick<InitialPaymentLike['lines'][number], 'name' | 'kind'>,
  feeLabel: (plan: string) => string,
): string {
  if (l.kind === 'membership_fee' && l.name) return feeLabel(l.name);
  return l.name ?? '—';
}

export function compactInitialPaymentLabel(
  l: Pick<InitialPaymentLike['lines'][number], 'name' | 'quantity' | 'kind'>,
  feeLabel: (plan: string) => string = (plan) => plan,
): string {
  const name = initialPaymentLineName(l, feeLabel);
  return l.quantity > 1 ? `${name} × ${l.quantity}` : name;
}

export interface WorkflowInput {
  current: ProductSetSummary | null;
  /** `GET /product-sets/:id/review` of the Draft; `null` until read or when there is no Draft. */
  review: ReviewSummary | null;
  pendingOneOffs: number;
  /** #2965 — `standaloneCartCount()`; absent reads as none. */
  cartPurchases?: number;
  /** #3554 — `standaloneCartNames()`: what a cart of standalone purchases' Cancel confirmation lists. */
  cartProductNames?: string[];
}

/** A Draft that has not expired — the cart the standalone purchases are paid with (#2949 stage 5). */
function liveDraft(input: WorkflowInput): boolean {
  return input.current?.status === 'in_cart' && !input.current?.expired;
}

/** Nothing in flight a standalone cart could join: it is paid on its own (`POST …/checkout`). */
function cartAlone(input: WorkflowInput): boolean {
  return (input.cartPurchases ?? 0) > 0 && !liveDraft(input) && input.current?.status !== 'pending_payment';
}

export type BillingMode = 'simulation' | 'events';

/**
 * Simulation while the proposed configuration differs from the committed one
 * (a Draft whose review lists changes), while a version awaits payment, or
 * while a one-off purchase will generate an immediate Billing Event. An empty
 * Draft — opened and never changed — affects nothing and stays on the ledger.
 */
export function billingMode(input: WorkflowInput): BillingMode {
  if (input.pendingOneOffs > 0) return 'simulation';
  const status = input.current?.status;
  if (status === 'pending_payment') return 'simulation';
  if (status === 'in_cart' && !input.current?.expired && reviewHasChanges(input.review)) return 'simulation';
  return 'events';
}

/** The global Save & Pay: on while something supported waits to be saved or paid. */
export function saveAndPayEnabled(input: WorkflowInput & { canWrite: boolean }): boolean {
  if (!input.canWrite) return false;
  return billingMode(input) === 'simulation' || saveAndPayTarget(input) != null;
}

/**
 * Which surface Save & Pay opens. A Draft or a pending version goes through the
 * existing review → save-and-pay flow; a cart of standalone purchases with no
 * Draft is paid together (`cart`, #2965); a pending one-off alone keeps its own
 * payment link, so the action points the operator to the Products card.
 */
export function saveAndPayTarget(input: WorkflowInput): 'review' | 'cart' | 'purchases' | null {
  const status = input.current?.status;
  if (status === 'pending_payment') return 'review';
  // #2965 — a Draft's Save & Pay pays the standalone cart purchases too, so they alone are a reason to open it.
  if (liveDraft(input) && (reviewHasChanges(input.review) || (input.cartPurchases ?? 0) > 0)) return 'review';
  if (cartAlone(input)) return 'cart';
  return input.pendingOneOffs > 0 ? 'purchases' : null;
}

/** Display-only: hide the rows of a simulation whose charge is zero (and the dates left empty). */
export function withoutZeroRows<
  T extends { dates: Array<{ lines: Array<{ actual_charge: number }>; total: number }>; total: number },
>(simulation: T | null, hideZero: boolean): T | null {
  if (!simulation || !hideZero) return simulation;
  const dates = simulation.dates
    .map((d) => ({ ...d, lines: d.lines.filter((l) => Number(l.actual_charge) !== 0) }))
    .filter((d) => d.lines.length > 0);
  return { ...simulation, dates };
}

/**
 * #2747 stage 2 — what Cancel does to the in-flight version, decided once for the
 * Summary's and the Recurring section's buttons. A Draft is discarded
 * (`DELETE /product-sets/:id`, #1881); a version awaiting its first payment is
 * cancelled and kept (`POST /product-sets/:id/cancel`, stage 1), which is not a
 * return to Draft. Anything else offers no Cancel.
 */
export type CancelRequest =
  | { kind: 'discard_draft'; path: string; method: 'DELETE' }
  | { kind: 'discard_cart'; path: string; method: 'DELETE' }
  | { kind: 'cancel_pending'; path: string; method: 'POST' };

export function cancelRequestFor(set: { id: number; status: string } | null | undefined): CancelRequest | null {
  if (!set) return null;
  if (set.status === 'in_cart') return { kind: 'discard_draft', path: `/product-sets/${set.id}`, method: 'DELETE' };
  if (set.status === 'pending_payment') {
    return { kind: 'cancel_pending', path: `/product-sets/${set.id}/cancel`, method: 'POST' };
  }
  return null;
}

/**
 * #3554 — the Summary's Cancel: the in-flight version's own (`cancelRequestFor()`, whose Draft discard
 * takes the standalone cart purchases with it), else, for a cart of standalone one-time Products
 * alone, the cart's (`DELETE /members/:id/product-purchases/cart`). `null` offers no Cancel.
 */
export function summaryCancelRequest(input: WorkflowInput, memberId: number): CancelRequest | null {
  const own = cancelRequestFor(input.current);
  if (own) return own;
  if (cartAlone(input)) return { kind: 'discard_cart', path: `/members/${memberId}/product-purchases/cart`, method: 'DELETE' };
  return null;
}

/** #3554 — what the cancel confirmation lists: a standalone cart's names, else the Draft's review. */
export function summaryCancelContents(input: WorkflowInput): { plans: string[]; products: string[] } {
  if (cartAlone(input)) return { plans: [], products: [...(input.cartProductNames ?? [])] };
  return cartCancelContents(input.review);
}

/** The `members.*` key explaining a refused cancellation of a pending version (stage 1's 409 codes). */
export function pendingCancelErrorKey(code: string | null | undefined): string {
  switch (code) {
    case 'payment_settled': return 'ps_cancel_pending_error_settled';
    case 'payment_unresolved': return 'ps_cancel_pending_error_unresolved';
    default: return 'ps_cancel_pending_error';
  }
}

/**
 * #3307 — the cart Save & Pay just submitted, kept on screen after the commit. Every figure and
 * status it shows is re-read from the server (`GET /product-sets/:id`); the page only remembers
 * which version it submitted, what the submission answered and the payment link it returned.
 */
export interface SubmittedCart {
  productSetId: number;
  /** The submission's answer: `paid` (cash/card/settled), `activated` (nothing owed), `awaiting` (a payment link), `pending` / `unknown` (provider in flight), `failed`. */
  outcome: 'paid' | 'activated' | 'awaiting' | 'pending' | 'unknown' | 'failed';
  checkoutUrl: string | null;
}

/** The `members.*` key of the note shown beside a submitted cart, `null` when the status says it all. */
export function submittedCartNoteKey(outcome: SubmittedCart['outcome']): string | null {
  switch (outcome) {
    case 'pending': return 'pay_outcome_pending';
    case 'unknown': return 'pay_outcome_unknown';
    case 'failed': return 'pay_outcome_failed';
    default: return null;
  }
}

/**
 * #3307 — how the Summary shows the cart Save & Pay submitted. `in_flight`: the version still awaits
 * payment and is already one of the in-flight rows, drawn there with its own actions. `committed`:
 * the server reports a paid cart still inside its visibility window (stage 2: one hour after it was
 * paid, or until a newer cart is opened — persisted, so a reload keeps it), drawn as a retained row.
 * `null`: nothing to show.
 */
export function submittedCartView(
  submitted: Pick<SubmittedCart, 'productSetId'> | null,
  inFlight: Array<{ id: number; status: string }>,
  paidCart: { purchase: { id: number } } | null | undefined,
): 'in_flight' | 'committed' | null {
  const live = inFlight.filter((p) => p.status === 'in_cart' || p.status === 'pending_payment');
  if (submitted && live.some((p) => p.id === submitted.productSetId)) return 'in_flight';
  return paidCart && live.length === 0 ? 'committed' : null;
}

/** #3307 stage 2 — the submission's note applies to the retained paid cart only when it is the cart this page submitted. */
export function retainedCartNoteKey(
  submitted: SubmittedCart | null,
  paidCart: { product_set_id: number | null } | null | undefined,
): string | null {
  if (!submitted || !paidCart || paidCart.product_set_id !== submitted.productSetId) return null;
  return submittedCartNoteKey(submitted.outcome);
}
