// #1122 §1–§6 — everything the Members App's **Add Plan** decides or formats,
// and nothing it draws.
//
// The split is `memberProducts.ts`' (#1121/#1118): this module answers which
// locale **key** a line reads under and how a figure is written, the
// `MemberPlanCatalogue` component is the look, and the page resolves the keys
// — so nothing here calls `t()`, no money is computed here (the server quotes
// every price, the promotion's `final_price_incl_tax` included), and both
// halves stay assertable.

import { formatPaymentAmount } from './memberPayments';
import type { GymFormatSettings } from './gymFormat';
import { promotionBenefitNote, type ProductNote } from './memberProducts';

/** One compatible Promotion, as `GET /me/membership-plans` reports it. */
export interface MemberPlanOfferPromotion {
  id: number;
  name: string;
  benefit: { action: string | null; value: number | null };
  /** The Membership Fee Benefit's own unit: calendar months (#635 §5). */
  duration_months: number | null;
  /** The first cycle's VAT-inclusive price under this Promotion — the server's figure. */
  final_price_incl_tax: number | null;
  /** #4160 — the Promotion's own picture (thumbnail, full size) and description; absent from an older API. */
  description?: string | null;
  image_url?: string | null;
  image_full_url?: string | null;
  /** #4200 stage 3 — the Products the Promotion requires (its mandatory grants); absent from an older API. */
  required_products?: Array<{ product_id: number; section: string; name: string }>;
  /** #4331 — the gym configured it to apply by default for this plan; absent from an older API. */
  apply_by_default?: boolean;
}

/** One Plan benefit line, as `GET /me/membership-plans` reports it. */
export interface MemberPlanOfferBenefit {
  section: 'session' | 'oneoff' | 'periodical';
  product_id: number;
  product_name: string;
  mandatory: boolean;
}

export function planBenefitKey(b: Pick<MemberPlanOfferBenefit, 'section' | 'product_id'>): string {
  return `${b.section}:${b.product_id}`;
}

/**
 * The request's `declined_benefits`: only unticked *optional* lines. The API's
 * `declinedBenefitsError()` is the enforcement; this never names a mandatory one.
 */
export function declinedBenefitsPayload(
  benefits: MemberPlanOfferBenefit[] | undefined, declinedKeys: ReadonlySet<string>,
): Array<{ section: string; product_id: number }> {
  return (benefits ?? [])
    .filter((b) => !b.mandatory && declinedKeys.has(planBenefitKey(b)))
    .map((b) => ({ section: b.section, product_id: b.product_id }));
}

/**
 * #4042 — an optional benefit is unselected until the member adds it, so the
 * declined set is every optional line of the plan the member has not added.
 */
export function declinedOptionalKeys(
  benefits: MemberPlanOfferBenefit[] | undefined, selectedKeys: ReadonlySet<string>,
): string[] {
  return (benefits ?? [])
    .filter((b) => !b.mandatory && !selectedKeys.has(planBenefitKey(b)))
    .map((b) => planBenefitKey(b));
}

/** #4042 — Add / Remove one optional Product: the one selection both controls read. */
export function toggleOptionalKey(selected: readonly string[], key: string): string[] {
  return selected.includes(key) ? selected.filter((k) => k !== key) : [...selected, key];
}

/** #2426 — the server's overview of a plan (`memberPlanOverview.ts` on the API). */
export interface MemberPlanOverviewData {
  billing_duration: {
    free_periods: number; paid_periods: number; prepaid_periods: number; bonus_periods: number;
    billing_interval: number | null; billing_unit: string | null; auto_renew: boolean;
  };
  products: Array<{
    section: string; product_id: number; name: string; quantity: number; frequency: string | null;
    mandatory: boolean; action: string | null; value: number | null;
    original_price_incl_tax: number | null; final_price_incl_tax: number | null;
    original_line_price_incl_tax: number | null; final_line_price_incl_tax: number | null;
    declined: boolean; image_url: string | null; image_full_url: string | null;
    /** #3504 — the server's answer (`isRecurringFrequency()`); absent on an older API = One-off. */
    recurring?: boolean;
    /** #3504 — the Professional Services the Product gives access to, already localized. */
    access?: Array<{ id: number; name: string }>;
    /** #4200 stage 2 — the item's line on the first simulated billing event; absent on an older API. */
    first_charge?: MemberPlanFirstCharge | null;
    /** #4200 stage 3 — the applied Promotions that require this Product; absent on an older API. */
    required_by_promotion_ids?: number[];
    /** #4200 stage 3 — the plan does not include it: the applied Promotion brings it. */
    promotion_only?: boolean;
    /** #4329 — a One per Member Product: one item per beneficiary; absent on an older API. */
    one_per_member?: boolean;
    /** #4329 — on a per-member item, the beneficiary it is for, and whether they already hold it. */
    member_id?: number;
    member_name?: string;
    already_owned?: boolean;
  }>;
  /** #4200 stage 2 — the Membership Fee item; `null` for a plan with no fee, absent on an older API. */
  membership_fee?: {
    price: number; scope: 'per_family' | 'per_member'; first_charge: MemberPlanFirstCharge | null;
    /** #4255 — the fees the previewed beneficiaries owe and their total; absent on an older API. */
    units?: number; line_price?: number;
    /** #4329 — the Pay Beforehand lump the first charge collects; absent on an older API. */
    prepayment?: MemberPlanFeePrepayment | null;
  } | null;
  /** #4200 stage 2 — the centers the Membership Fee gives access to; absent on an older API. */
  center_access?: MemberPlanCenterAccess;
  prepaid_end_date: string | null;
  initial_payment: number | null;
  /** #4042 — the Initial Payment carries a selected optional Product; absent on an older API. */
  initial_includes_optionals?: boolean;
  /** #4042 — the recurring charge with the selected optionals on the plan's cadence, or `null`. */
  recurring_total_incl_optionals?: number | null;
  simulation: {
    available: boolean; tax_included: boolean;
    dates: Array<{ date: string; total: number; lines: Array<{
      kind: string; label: string; actual_charge: number; regular_price: number;
      benefits: Array<{ action?: string }>;
    }> }>;
  };
}

/** #4200 stage 2 — an item's line on the first simulated billing event (the engine's figures). */
export interface MemberPlanFirstCharge {
  regular_price: number;
  actual_charge: number;
  proration: { prorated_days: number; period_days: number } | null;
  adjustments: Array<{
    source: 'benefit' | 'promotion'; name: string | null; action: string | null; value: number | null;
    /** #4255 — how long the Promotion lasts; absent on an older API and for a Plan benefit. */
    duration?: { count: number; unit: string } | null;
  }>;
}

/** #4329 — a Membership Fee's prepayment, as the server reports it (`feePrepaymentOf()` on the API). */
export interface MemberPlanFeePrepayment {
  source: 'promotion' | 'plan';
  periods: number;
  cadence: { interval: number; unit: string } | null;
  groups: Array<{ periods: number; amount: number }>;
  total: number;
}

/** #4200 stage 2 — the plan's center access, as the server reports it. */
export interface MemberPlanCenterAccess {
  mode: string;
  centers: string[];
  online: boolean;
  default_center_name: string | null;
}

/** One plan a member may choose, as `GET /me/membership-plans` reports it. */
export interface MemberPlanOffer {
  id: number;
  name: string;
  description: string | null;
  image_url?: string | null;
  image_full_url?: string | null;
  /** #3091 — *Members per Membership*: how many the plan must cover; absent from an older API. */
  member_limit?: '1' | '2' | 'family';
  price_incl_tax: number | null;
  tax_included: boolean;
  billing_interval: number | null;
  billing_unit: string | null;
  promotions: MemberPlanOfferPromotion[];
  /** The Plan's benefit lines (#1184 stage 3b); absent from an older API. */
  benefits?: MemberPlanOfferBenefit[];
  /** #2426 — absent from an older API. */
  overview?: MemberPlanOverviewData | null;
  /** #3991 — the gym recommends this plan; absent from an older API (read as not recommended). */
  recommended?: boolean;
}

/**
 * #3991 — the locale key of the plan's *Recommended* chip, or `null` for a plan
 * the gym does not recommend. Driven only by the API's persisted flag.
 */
export function planRecommendedChipKey(plan: Pick<MemberPlanOffer, 'recommended'>): 'membership.plan_recommended' | null {
  return plan.recommended === true ? 'membership.plan_recommended' : null;
}

/**
 * #4273 — the Promotion chips below an Add Plan card's picture. While no
 * Promotion is applied the card shows the eligible count (`count`); once one or
 * more are applied it shows one chip per applied Promotion, named, and the
 * count is gone. Only applied ids are named, never a merely eligible Promotion,
 * and an applied id the plan no longer offers is ignored.
 */
export type PlanPromotionChips =
  | { kind: 'count'; count: number }
  | { kind: 'applied'; names: string[] }
  | null;

export function planPromotionChips(
  promotions: ReadonlyArray<Pick<MemberPlanOfferPromotion, 'id' | 'name'>>,
  appliedIds: ReadonlyArray<number>,
): PlanPromotionChips {
  const names = promotions.filter((p) => appliedIds.includes(p.id)).map((p) => p.name);
  if (names.length > 0) return { kind: 'applied', names };
  return promotions.length > 0 ? { kind: 'count', count: promotions.length } : null;
}

/** The member's plan awaiting its first payment, as `GET /me/membership` reports it. */
export interface MemberPendingPlan {
  id: number;
  plan_name: string | null;
  starts_at: string | null;
  membership_fee: number | null;
  /** The plan's own cadence (#1081): what the consent says it will charge "every". */
  billing_interval?: number | null;
  billing_unit?: string | null;
}

/**
 * Which `membership.frequency` key the plan's cadence reads under — the one
 * map the Products already use (#1128) — or `null` for a cadence that map has
 * no word for, which the page then spells as the pair.
 */
export function planFrequencyKey(plan: Pick<MemberPlanOffer, 'billing_interval' | 'billing_unit'>): string | null {
  const { billing_interval: interval, billing_unit: unit } = plan;
  if (interval === 1 && unit === 'month') return 'membership.frequency.month';
  if (interval === 4 && unit === 'week') return 'membership.frequency.four_weeks';
  if (interval === 1 && unit === 'year') return 'membership.frequency.year';
  return null;
}

/**
 * #4183 — the parts of a plan's Billing & Duration a member reads, in the order
 * the cycle runs (Free → Pre-paid → the rest of the Paid Duration → Bonus).
 * The Pre-paid Duration is the first slice *of* the Paid Duration (#635 stage 13),
 * so the paid part is what remains after it; a part of 0 is left out, and a plan
 * with every part at 0 answers an empty list (no summary is shown).
 * Presentation only: nothing here prices or bills anything.
 */
export type PlanDurationPartKind = 'free' | 'prepaid' | 'paid' | 'bonus';

export function planDurationParts(bd: {
  free_periods: number; paid_periods: number; prepaid_periods: number; bonus_periods: number;
}): Array<{ kind: PlanDurationPartKind; count: number }> {
  const whole = (n: number) => (Number.isFinite(n) && n > 0 ? Math.floor(n) : 0);
  const paid = whole(bd.paid_periods);
  const prepaid = Math.min(whole(bd.prepaid_periods), paid);
  const parts: Array<{ kind: PlanDurationPartKind; count: number }> = [
    { kind: 'free', count: whole(bd.free_periods) },
    { kind: 'prepaid', count: prepaid },
    { kind: 'paid', count: paid - prepaid },
    { kind: 'bonus', count: whole(bd.bonus_periods) },
  ];
  return parts.filter((p) => p.count > 0);
}

/**
 * #4183 — the unit a plan's durations are counted in, from its billing frequency
 * (#892: each duration is a count of the plan's own periods): `month`, `four_weeks`
 * or `year` for the three cadences the frequency map names, `period` otherwise.
 */
export function planDurationUnit(bd: { billing_interval: number | null; billing_unit: string | null }):
  'month' | 'four_weeks' | 'year' | 'period' {
  const { billing_interval: interval, billing_unit: unit } = bd;
  if (interval === 1 && unit === 'month') return 'month';
  if (interval === 4 && unit === 'week') return 'four_weeks';
  if (interval === 1 && unit === 'year') return 'year';
  return 'period';
}

/** The catalogue price, formatted; `null` for a plan with no price (reads `—`). */
export function planPriceText(plan: Pick<MemberPlanOffer, 'price_incl_tax'>, gym?: GymFormatSettings, currency = 'EUR'): string | null {
  return plan.price_incl_tax == null ? null : formatPaymentAmount(plan.price_incl_tax, currency, gym);
}

/**
 * The final price the card shows, given the Promotion the member applied in
 * the page (if any): the Promotion's own server-quoted figure replaces the
 * plan's price rather than being recomputed here.
 */
export function planFinalPrice(plan: MemberPlanOffer, appliedPromotionId: number | null): number | null {
  if (appliedPromotionId == null) return plan.price_incl_tax;
  const applied = plan.promotions.find((p) => p.id === appliedPromotionId);
  return applied?.final_price_incl_tax ?? plan.price_incl_tax;
}

export function planFinalPriceText(plan: MemberPlanOffer, appliedPromotionId: number | null, gym?: GymFormatSettings, currency = 'EUR'): string | null {
  const price = planFinalPrice(plan, appliedPromotionId);
  return price == null ? null : formatPaymentAmount(price, currency, gym);
}

/** *50% discount* — the same vocabulary and keys the Products use. */
export function planPromotionBenefitNote(promotion: MemberPlanOfferPromotion, gym?: GymFormatSettings, currency = 'EUR'): ProductNote | null {
  if (!promotion.benefit.action) return null;
  return promotionBenefitNote(promotion.benefit.action, promotion.benefit.value, currency, gym);
}

/** *3 billing periods* — since #3777 an offered Promotion's Duration counts the plan's billing periods. */
export function planPromotionDurationNote(promotion: MemberPlanOfferPromotion): ProductNote | null {
  if (promotion.duration_months == null || promotion.duration_months <= 0) return null;
  return { key: 'membership.promotion_duration_periods', values: { count: promotion.duration_months } };
}

/** A first cycle that owes nothing is activated with no payment to make (#1108 stage 2). */
export function choosingOwesNothing(plan: MemberPlanOffer, appliedPromotionId: number | null): boolean {
  const price = planFinalPrice(plan, appliedPromotionId);
  return price == null || price <= 0;
}

/** The refusal a `POST /me/membership-plans/:id/assign` answers, as the member's own key. */
export function assignErrorKey(message: string | null | undefined): string {
  if (message === 'active_plan_exists') return 'membership.add_plan_replace_body';
  if (message === 'plan_pending_payment') return 'membership.add_plan_pending_error';
  if (message === 'awaiting_staff_setup') return 'membership.cart_error_awaiting_staff';
  if (message === 'family_owner_only') return 'membership.family_owner_only';
  return 'membership.add_plan_error';
}

/* ── #3091 — who the plan covers, chosen while contracting ──────────────────
 * The server (`beneficiarySelectionError()`) is the enforcement; these only
 * seed the selection, keep the count honest on screen and shape the payload. */

export interface FamilyMemberOption {
  member_id: number;
  name: string;
  /**
   * #4272 — the member's own default center's name (`null`: none); absent from an
   * older API, where the plan's own `default_center_name` (the caller's) is used.
   */
  default_center_name?: string | null;
}

/** How many beneficiaries a plan requires, or `null` for a family plan (any count ≥ 1). */
export function requiredBeneficiaries(limit: MemberPlanOffer['member_limit']): number | null {
  if (limit === 'family') return null;
  return limit === '2' ? 2 : 1;
}

/** The starting selection: the member first, then the others, up to the plan's count (the whole family for a family plan). */
export function defaultBeneficiaryIds(limit: MemberPlanOffer['member_limit'], family: readonly FamilyMemberOption[]): number[] {
  const required = requiredBeneficiaries(limit);
  const ids = family.map((m) => m.member_id);
  return required == null ? ids : ids.slice(0, required);
}

/** A beneficiary ticked or unticked; the member is not locked in. */
export function toggleBeneficiary(selected: readonly number[], id: number): number[] {
  return selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id];
}

/** The locale key of what is wrong with the selection, or `null` when it meets the plan's count. */
export function beneficiaryCountErrorKey(limit: MemberPlanOffer['member_limit'], selected: readonly number[]): string | null {
  if (selected.length === 0) return 'membership.beneficiaries_required';
  const required = requiredBeneficiaries(limit);
  return required != null && selected.length !== required ? `membership.beneficiaries_count_${required}` : null;
}

/**
 * #4200 stage 2 — the Beneficiaries field is read-only (every applicable member
 * ticked, nothing to change) when the member has no family to choose from, or
 * when the plan covers exactly as many members as the family holds (a family
 * plan covers them all). The server's rule is unchanged; this only decides
 * whether the member may change the default selection.
 */
export function beneficiariesReadOnly(limit: MemberPlanOffer['member_limit'], family: readonly FamilyMemberOption[] | null | undefined): boolean {
  const size = family?.length ?? 0;
  if (size <= 1) return true;
  const required = requiredBeneficiaries(limit);
  return required == null || required === size;
}

/** The picker is offered only to a member with a family to choose from. */
export function offersBeneficiaryChoice(family: readonly FamilyMemberOption[] | null | undefined): boolean {
  return (family?.length ?? 0) > 1;
}

/**
 * #3504 — how one included item of a plan is provided, as locale **keys**: One-off
 * or Recurring (the server's `recurring`, never re-derived) and the access it
 * gives (its Products' Professional Services). The page resolves the keys and
 * the frequency label; an item with no service says so rather than inventing one.
 */
export function planItemProvision(p: { recurring?: boolean; access?: Array<{ name: string }> }): {
  kindKey: 'membership.plan_ov_recurring' | 'membership.plan_ov_one_off';
  recurring: boolean;
  accessKey: 'membership.plan_ov_access' | 'membership.plan_ov_access_none';
  accessNames: string | null;
} {
  const recurring = p.recurring === true;
  const names = (p.access ?? []).map((a) => a.name).filter((n) => n && n.trim() !== '');
  return {
    kindKey: recurring ? 'membership.plan_ov_recurring' : 'membership.plan_ov_one_off',
    recurring,
    accessKey: names.length > 0 ? 'membership.plan_ov_access' : 'membership.plan_ov_access_none',
    accessNames: names.length > 0 ? names.join(', ') : null,
  };
}

/**
 * #4200 — the fallback avatar of an optional Product or a Promotion with no
 * picture: up to two initials, the first letters of its first two words, or
 * the first one or two characters of a one-word name. Never more than two
 * characters, never empty while the name has a letter or digit.
 */
export function avatarInitials(name: string | null | undefined): string {
  const words = String(name ?? '').trim().split(/[\s\-_/·,.]+/u)
    .map((w) => w.replace(/[^\p{L}\p{N}]/gu, ''))
    .filter((w) => w.length > 0);
  if (words.length === 0) return '?';
  const chars = words.length === 1
    ? Array.from(words[0]).slice(0, 2)
    : [Array.from(words[0])[0], Array.from(words[1])[0]];
  return chars.join('').toLocaleUpperCase();
}

/**
 * #4200 — the collapsed card's Initial Payment: the plan's own quote (every
 * optional Product left out, no Promotion) and, once the member added an
 * optional or applied a Promotion, the re-quote for that selection. Both are the
 * engine's figures; this only decides whether the first is struck through
 * beside the second — when the selection changed the amount.
 */
export function initialPaymentDisplay(
  original: number | null | undefined, updated: number | null | undefined, selectionMade: boolean,
): { value: number; struck: number | null } | null {
  if (original == null && updated == null) return null;
  // #4330 — with every adjustment removed the fixed reference is the amount payable,
  // whatever re-quote is still on screen or in flight.
  if (!selectionMade && original != null) return { value: original, struck: null };
  if (updated == null || original == null) return { value: (updated ?? original) as number, struck: null };
  return Math.abs(updated - original) < 0.005 ? { value: updated, struck: null } : { value: updated, struck: original };
}

/**
 * #4330 — which unadjusted quote is the Initial Payment's fixed reference: a
 * per-member fee is quoted for the members ticked, so each beneficiary count has a
 * reference of its own; any other plan has one, the catalogue's own quote (key 1).
 */
export function referenceQuoteKey(scope: string | null | undefined, beneficiaryCount: number): number {
  return scope === 'per_member' ? Math.max(1, beneficiaryCount) : 1;
}

/**
 * #4330 — the fixed reference amount: the plan's catalogue quote (no optional
 * Product added, no Promotion, one member) for key 1, else the unadjusted re-quote
 * stored for that beneficiary count. `undefined` while that quote has not arrived,
 * so nothing is struck through against a reference for another selection.
 */
export function referenceInitialPayment(
  catalogueInitial: number | null | undefined,
  storedReferences: Readonly<Record<number, number | null>> | undefined,
  key: number,
): number | null | undefined {
  if (key === 1) return catalogueInitial;
  return storedReferences?.[key];
}

/** #4330 — a re-quote with no optional Product added and no Promotion is a reference quote. */
export function isReferenceSelection(selectedOptionals: readonly string[], promotionId: number | null): boolean {
  return selectedOptionals.length === 0 && promotionId == null;
}

/**
 * #4200 stage 2 / #4272 stage 2 — the collapsed card's **Centers** entry: the access
 * scope configured on the plan, as a locale key and its values. *All centers (no
 * restriction)*, the specific centers by name, *Online*, or the neutral *Default
 * center* for a plan that resolves each member's own — never a member's name or
 * their own center. A Specific-centers plan with no center and no Online keeps its
 * legacy meaning of no restriction (#2383, `resolveCenterAccess()`), so it reads *All
 * centers (no restriction)* (#4272 stage 3). `null` only when there is no access at all.
 */
export function planCentersNote(access: MemberPlanCenterAccess | null | undefined): { key: string; values?: Record<string, string> } | null {
  if (!access) return null;
  if (access.mode === 'online') return { key: 'membership.plan_centers_online' };
  if (access.mode === 'all_centers') return { key: 'membership.plan_centers_all' };
  // #4272 stage 2 — the plan-level scope only: never a member's own default center,
  // which is the Beneficiaries list's (`memberCentersNote()`).
  if (access.mode === 'member_default_center') return { key: 'membership.plan_centers_default_other' };
  const names = [...access.centers];
  // #4272 stage 3 — the booking gate reads a Specific-centers plan with no rows as no
  // restriction (#2383); saying nothing hid the Centers line and every beneficiary's centers.
  if (names.length === 0 && !access.online) return { key: 'membership.plan_centers_all' };
  if (names.length === 0) return { key: 'membership.plan_centers_online' };
  return {
    key: access.online ? 'membership.plan_centers_named_online' : 'membership.plan_centers_named',
    values: { names: names.join(', ') },
  };
}

/**
 * #4272 — the centers one member reaches through the plan: the plan's access, with a
 * `member_default_center` plan naming that member's own default center. Only the
 * caller (`self`) may read *Your default center*; another member with none reads the
 * neutral *Default center*. `null` only when there is no access to describe.
 */
export function memberCentersNote(
  access: MemberPlanCenterAccess | null | undefined,
  member: Pick<FamilyMemberOption, 'default_center_name'>,
  self: boolean,
): { key: string; values?: Record<string, string> } | null {
  if (!access) return null;
  if (access.mode !== 'member_default_center') return planCentersNote(access);
  const name = member.default_center_name !== undefined ? member.default_center_name : (self ? access.default_center_name : null);
  if (name) return { key: 'membership.plan_centers_named', values: { names: name } };
  return { key: self ? 'membership.plan_centers_default' : 'membership.plan_centers_default_other' };
}

/**
 * #4272 — the regular line price struck through beside an included item's price when the
 * plan's own benefit (`waive`, `% Discount`: permanent, it applies for the life of the
 * plan) lowers it. A Promotion is temporary and never struck here; an item only a
 * Promotion brings carries no plan benefit. `null` shows the price alone.
 */
export function permanentBenefitStruckPrice(
  p: Pick<MemberPlanOverviewData['products'][number], 'action' | 'original_line_price_incl_tax' | 'final_line_price_incl_tax'>
    & { promotion_only?: boolean },
): number | null {
  if (p.promotion_only || !p.action || p.action === 'no_benefit') return null;
  const regular = p.original_line_price_incl_tax;
  const final = p.final_line_price_incl_tax;
  if (regular == null || final == null || !(regular - final >= 0.005)) return null;
  return regular;
}

/**
 * #4255 — the price the Membership Fee item shows: the total for every fee the
 * previewed beneficiaries owe (`line_price`, the server's `price × units`), the
 * plan's one fee from an older API that reports none. Nothing is multiplied here.
 */
export function membershipFeeItemPrice(
  fee: Pick<NonNullable<MemberPlanOverviewData['membership_fee']>, 'price' | 'line_price' | 'prepayment'>,
): number {
  // #4329 — a prepayment shows its whole total (the server's), not one period's fee.
  if (fee.prepayment && fee.prepayment.total > 0) return fee.prepayment.total;
  return fee.line_price ?? fee.price;
}

/**
 * #4329 — the smaller line under the Membership Fee: *3 months pre-payment (3 × €200.00)*.
 * The period unit is the prepayment's own cadence, else the plan's (a Promotion's lump is
 * counted in calendar months when the engine names no cadence). Groups at different prices are
 * listed in order. `null` when the fee collects no prepayment. Amounts are the server's.
 */
export function feePrepaymentNote(
  prepayment: MemberPlanFeePrepayment | null | undefined,
  plan: { billing_interval: number | null; billing_unit: string | null },
): { key: string; periods: number; unitKey: string; groups: Array<{ periods: number; amount: number }> } | null {
  if (!prepayment || !(prepayment.periods > 0) || prepayment.groups.length === 0) return null;
  const unit = prepayment.cadence
    ? planDurationUnit({ billing_interval: prepayment.cadence.interval, billing_unit: prepayment.cadence.unit })
    : prepayment.source === 'promotion' ? 'month' : planDurationUnit(plan);
  return {
    key: 'membership.plan_fee_prepayment',
    periods: prepayment.periods,
    unitKey: `membership.plan_ov_unit_${unit}`,
    groups: prepayment.groups,
  };
}

/**
 * #4329 — the notes under a per-member One per Member item: who it is for, then *Already owned*
 * when that member holds it (the server's `already_owned`). Empty for every other item.
 */
export function perMemberItemNotes(
  p: Pick<MemberPlanOverviewData['products'][number], 'member_id' | 'member_name' | 'already_owned'>,
): Array<{ key: string; values?: Record<string, string> }> {
  if (p.member_id == null) return [];
  const notes: Array<{ key: string; values?: Record<string, string> }> = [];
  if (p.member_name) notes.push({ key: 'membership.plan_item_for_member', values: { name: p.member_name } });
  if (p.already_owned) notes.push({ key: 'membership.plan_item_already_owned' });
  return notes;
}

/** #4329 — the overview shows a Product per member, so a change of beneficiaries re-quotes it. */
export function overviewDependsOnBeneficiaries(o: Pick<MemberPlanOverviewData, 'products' | 'membership_fee'> | null | undefined): boolean {
  if (!o) return false;
  return o.membership_fee?.scope === 'per_member' || o.products.some((p) => p.one_per_member === true);
}

/** #4255 — how many fees the Membership Fee item stands for (1 from an older API). */
export function membershipFeeItemUnits(fee: Pick<NonNullable<MemberPlanOverviewData['membership_fee']>, 'units'>): number {
  return fee.units != null && fee.units > 0 ? fee.units : 1;
}

/** #4255 — the collapsed card's `· Member` / `· Family` beside the plan's frequency. */
export function planFeeScopeLabelKey(scope: 'per_family' | 'per_member' | null | undefined): string | null {
  if (scope === 'per_member') return 'membership.plan_scope_member';
  if (scope === 'per_family') return 'membership.plan_scope_family';
  return null;
}

/**
 * #4272 stage 2 — what an optional Product shows: always its **full** line price
 * (never a prorated or promotional first-charge figure), except that a permanent
 * plan benefit (`permanentBenefitStruckPrice()`) shows the final price with the
 * regular one struck through and the benefit to name below it. A Product only a
 * Promotion brings reports the engine's first charge, so its regular price is
 * scaled back to the whole period when that charge was prorated.
 */
export function optionalItemPrice(
  p: Pick<MemberPlanOverviewData['products'][number],
    'action' | 'value' | 'original_line_price_incl_tax' | 'final_line_price_incl_tax' | 'first_charge'>
    & { promotion_only?: boolean },
): { price: number | null; struck: number | null; benefit: { action: string; value: number | null } | null } {
  const struck = permanentBenefitStruckPrice(p);
  if (struck != null) {
    return { price: p.final_line_price_incl_tax, struck, benefit: { action: p.action as string, value: p.value ?? null } };
  }
  let full = p.original_line_price_incl_tax ?? p.final_line_price_incl_tax;
  const pr = p.promotion_only ? p.first_charge?.proration : null;
  if (full != null && pr && pr.prorated_days > 0 && pr.period_days > pr.prorated_days) {
    full = Math.round((full * pr.period_days / pr.prorated_days) * 100) / 100;
  }
  return { price: full ?? null, struck: null, benefit: null };
}

/** #4255 — *for 3 months*: a Promotion's duration as the engine reported it, or `null`. */
export function adjustmentDurationNote(
  d: { count: number; unit: string } | null | undefined,
): { key: string; values: { count: number } } | null {
  if (!d || !(d.count > 0) || !['week', 'four_weeks', 'month', 'year'].includes(d.unit)) return null;
  return { key: `membership.plan_adj_duration_${d.unit}`, values: { count: d.count } };
}

/**
 * #4200 stage 2 — the Promotion adjustments of an item's first charge, each
 * once by name (a Plan benefit is the row's own configured treatment and is
 * worded from it, so only the Promotion ones are listed here).
 */
export function promotionAdjustments(first: MemberPlanFirstCharge | null | undefined): MemberPlanFirstCharge['adjustments'] {
  const out: MemberPlanFirstCharge['adjustments'] = [];
  for (const a of first?.adjustments ?? []) {
    if (a.source !== 'promotion') continue;
    if (out.some((o) => o.name === a.name && o.action === a.action && o.value === a.value)) continue;
    out.push(a);
  }
  return out;
}

/**
 * #4200 stage 3 / #4225 — what applying a Promotion does to the plan's selection, from the
 * Products it requires: a mandatory plan line needs nothing; an optional plan line is reused and
 * selected (`select`, the keys not selected yet); a Product the plan does not carry is brought by
 * the Promotion (`added`). Only when one of the two is non-empty does the member confirm first.
 */
export function promotionRequirementChanges(
  benefits: MemberPlanOfferBenefit[] | undefined,
  promotion: Pick<MemberPlanOfferPromotion, 'required_products'>,
  selectedKeys: ReadonlySet<string>,
): { select: string[]; added: string[]; names: string[] } {
  const select: string[] = [];
  const added: string[] = [];
  const names: string[] = [];
  for (const r of promotion.required_products ?? []) {
    const line = (benefits ?? []).find((b) => b.product_id === r.product_id);
    if (line?.mandatory) continue;
    if (line) {
      const key = planBenefitKey(line);
      if (selectedKeys.has(key)) continue;
      select.push(key);
    } else {
      added.push(r.name);
    }
    names.push(r.name);
  }
  return { select, added, names };
}

/**
 * #4225 — the applied Promotions removing this Product would remove: those that require it. A
 * Product the plan includes as mandatory is never removable, so it never asks.
 */
export function promotionsRequiringProduct(
  promotions: readonly MemberPlanOfferPromotion[], appliedIds: readonly number[], productId: number,
): MemberPlanOfferPromotion[] {
  return promotions.filter((p) => appliedIds.includes(p.id)
    && (p.required_products ?? []).some((r) => r.product_id === productId));
}

/** #4200 stage 3 — the assign body's confirmation: sent when the applied Promotion requires Products. */
export function confirmsRequiredProducts(promotion: Pick<MemberPlanOfferPromotion, 'required_products'> | null | undefined): boolean {
  return (promotion?.required_products ?? []).length > 0;
}

/**
 * #4331 — the Promotion an Add Plan card starts with applied: the first one the
 * gym configured to apply by default for the plan (the catalogue's order), the
 * card applying one Promotion per plan. A default that would first ask the
 * member to add Products it requires (#4225) is left for the member to apply.
 * `null` when there is none. Applied once per plan; a removal is never undone.
 */
export function defaultPlanPromotionId(
  plan: Pick<MemberPlanOffer, 'promotions' | 'benefits'>, selectedKeys: ReadonlySet<string>,
): number | null {
  for (const p of plan.promotions) {
    if (!p.apply_by_default) continue;
    if (promotionRequirementChanges(plan.benefits, p, selectedKeys).names.length > 0) continue;
    return p.id;
  }
  return null;
}
