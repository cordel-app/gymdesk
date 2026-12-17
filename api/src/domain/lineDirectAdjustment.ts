/**
 * #4339 / #4338 — a line's **Direct Adjustment**: the one vocabulary, input parser and arithmetic
 * for the staff-configured adjustment of a Member Product line (and, with #4338, of an Assigned
 * Membership Plan line). Pure: no DB, no provider.
 *
 * Five actions, `null` meaning none:
 *
 *  - `percentage_discount` — a percentage off the running price. **Stacks** after the Promotions,
 *    which is the order the direct discount always had (#1521), so an existing percentage keeps
 *    its meaning.
 *  - `fixed_discount` — an amount per unit off the running price. **Stacks** after the Promotions;
 *    it never takes the price below €0.00.
 *  - `fixed_price` — the unit costs this amount. **Lowest wins**: `min(fixed price, running)`, so
 *    a Fixed Price above what the Promotions already give changes nothing.
 *  - `waive` — the line costs €0.00 (the lowest price there is).
 *
 * An amount is a VAT-inclusive figure per unit; where the line stores a net price the caller
 * converts (`grossToStoredAmount()`). A percentage is proportional, so it needs no conversion.
 *
 * The arithmetic of a percentage is `applyPeriodBenefit()`'s, so no second discount formula exists.
 */
import { applyPeriodBenefit } from './promotionBenefits';
import type { SimulationBenefit } from './billingSimulation';

export const DIRECT_ADJUSTMENT_ACTIONS = ['waive', 'percentage_discount', 'fixed_discount', 'fixed_price'] as const;
export type DirectAdjustmentAction = (typeof DIRECT_ADJUSTMENT_ACTIONS)[number];

/**
 * What a request may send for "no adjustment" (a line column stores NULL). #4338: on
 * `plan_snapshot_beneficiaries.fee_direct_adjustment_action` this word *is* stored, meaning "none for
 * this fee" as opposed to NULL "follow the shared benefit"; read that column only through
 * `toFeeMemberDiscount()`.
 */
export const NO_ADJUSTMENT = 'no_adjustment';

export interface DirectAdjustment {
  action: DirectAdjustmentAction;
  /** The percentage, or the VAT-inclusive amount per unit; `null` for `waive`. */
  value: number | null;
  /**
   * #4563 — the VAT-inclusive amount per unit staff typed, kept when `adjustmentInStoredBasis()` put
   * `value` in a line's net basis, so a reason can print the figure staff entered. Absent otherwise
   * (then `value` is that figure). Never priced from.
   */
  gross_value?: number | null;
}

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

export function isDirectAdjustmentAction(v: unknown): v is DirectAdjustmentAction {
  return typeof v === 'string' && (DIRECT_ADJUSTMENT_ACTIONS as readonly string[]).includes(v);
}

/** Whether the action takes a value (the Adjustment Value column is enabled for it). */
export function adjustmentTakesValue(action: DirectAdjustmentAction | null | undefined): boolean {
  return action === 'percentage_discount' || action === 'fixed_discount' || action === 'fixed_price';
}

/** #4338/#4339 stage 3 — what a request still naming the retired percentage field is told. */
export const RETIRED_DIRECT_DISCOUNT_ERROR =
  'direct_discount_percent is no longer accepted; send direct_adjustment_action and direct_adjustment_value';

export type DirectAdjustmentInput =
  | { keep: true; adjustment?: undefined; error?: undefined }
  | { keep: false; adjustment: DirectAdjustment | null; error?: undefined }
  | { keep?: undefined; adjustment?: undefined; error: string };

function parseNumber(raw: unknown): number {
  if (typeof raw === 'number') return raw;
  if (typeof raw === 'string' && raw.trim() !== '') return Number(raw);
  return NaN;
}

/**
 * A request body's adjustment, with #896's three answers: not mentioned keeps what is stored,
 * `null` / `''` / `'no_adjustment'` clears it, anything invalid is an error (never a coercion).
 *
 * `direct_adjustment_action` + `direct_adjustment_value` is the field pair. The retired
 * `direct_discount_percent` (#4338/#4339 stage 3) is refused with a 400 rather than ignored, so a
 * client still sending it learns the field moved instead of losing the discount silently. A
 * percentage or Fixed Discount of 0 is no adjustment; a Fixed Price of 0 is a price (equivalent to
 * Waive).
 */
export function parseDirectAdjustmentInput(body: unknown): DirectAdjustmentInput {
  const b = (body ?? {}) as Record<string, unknown>;
  if (typeof b !== 'object') return { keep: true };
  if (Object.prototype.hasOwnProperty.call(b, 'direct_adjustment_action') && b.direct_adjustment_action !== undefined) {
    const action = b.direct_adjustment_action;
    if (action === null || action === '' || action === NO_ADJUSTMENT) return { keep: false, adjustment: null };
    if (!isDirectAdjustmentAction(action)) {
      return { error: `direct_adjustment_action must be one of ${NO_ADJUSTMENT}, ${DIRECT_ADJUSTMENT_ACTIONS.join(', ')}` };
    }
    if (action === 'waive') return { keep: false, adjustment: { action, value: null } };
    const n = parseNumber(b.direct_adjustment_value);
    if (!Number.isFinite(n)) return { error: 'direct_adjustment_value is required for this adjustment' };
    if (action === 'percentage_discount') {
      if (n < 0 || n > 100) return { error: 'direct_adjustment_value must be a percentage between 0 and 100' };
      return { keep: false, adjustment: n === 0 ? null : { action, value: round2(n) } };
    }
    if (n < 0 || n > 999999.99) return { error: 'direct_adjustment_value must be a non-negative amount' };
    const value = round2(n);
    if (action === 'fixed_discount' && value === 0) return { keep: false, adjustment: null };
    return { keep: false, adjustment: { action, value } };
  }
  if (Object.prototype.hasOwnProperty.call(b, 'direct_discount_percent') && b.direct_discount_percent !== undefined) {
    return { error: RETIRED_DIRECT_DISCOUNT_ERROR };
  }
  return { keep: true };
}

/** A stored adjustment (mysql2 reads DECIMAL as a string) as a usable one, or `null`. */
export function toDirectAdjustment(action: unknown, value: unknown): DirectAdjustment | null {
  if (isDirectAdjustmentAction(action)) {
    if (action === 'waive') return { action, value: null };
    const n = Number(value);
    if (value == null || value === '' || !Number.isFinite(n) || n < 0) return null;
    if (action === 'percentage_discount') return n > 0 ? { action, value: Math.min(100, n) } : null;
    if (action === 'fixed_discount' && n === 0) return null;
    return { action, value: round2(n) };
  }
  return null;
}

/** The two stored columns of an adjustment (NULL, NULL for none). */
export function directAdjustmentColumns(adj: DirectAdjustment | null): { action: string | null; value: string | null } {
  if (!adj) return { action: null, value: null };
  return { action: adj.action, value: adj.value == null ? null : adj.value.toFixed(2) };
}

/**
 * The percentage of a `percentage_discount` adjustment, else `null`. A recurring Product line
 * freezes a percentage on its `unit_price` (#1521), so the engine needs the percentage to state the
 * line's regular price and the discount as a reason (`SimulationService.directDiscountPercent`).
 */
export function directAdjustmentPercent(adj: DirectAdjustment | null): number | null {
  return adj?.action === 'percentage_discount' && adj.value != null && adj.value > 0 ? adj.value : null;
}

/** Whether two adjustments are the same configuration (an admin-only change is a different one). */
export function sameDirectAdjustment(a: DirectAdjustment | null, b: DirectAdjustment | null): boolean {
  if (!a || !b) return !a && !b;
  return a.action === b.action && (a.value ?? null) === (b.value ?? null);
}

export interface AppliedDirectAdjustment {
  /** What the line costs after the adjustment. */
  amount: number;
  /** What the adjustment took off (0 when it changed nothing). */
  amountOff: number;
  /**
   * Whether the adjustment priced the line. For Fixed Price and Waive this means it won over the
   * running price (so the reasons that produced the running price are dropped, decision 8); for a
   * stacking action, whether it took anything off.
   */
  applied: boolean;
}

/**
 * The adjustment applied to `running` (what the line costs after its treatment and every
 * Promotion), for `quantity` units. A fixed amount is per unit (× quantity); the result is never
 * negative.
 */
export function applyDirectAdjustment(
  running: number, adj: DirectAdjustment | null, quantity = 1,
): AppliedDirectAdjustment {
  const base = round2(running);
  if (!adj) return { amount: base, amountOff: 0, applied: false };
  const units = Math.max(1, Math.trunc(quantity) || 1);
  let amount = base;
  switch (adj.action) {
    case 'waive':
      amount = 0;
      break;
    case 'percentage_discount':
      amount = applyPeriodBenefit(base, 'percentage_discount', Math.min(100, adj.value ?? 0));
      break;
    case 'fixed_discount':
      amount = Math.max(0, round2(base - (adj.value ?? 0) * units));
      break;
    case 'fixed_price':
      amount = Math.min(base, round2((adj.value ?? 0) * units));
      break;
  }
  amount = round2(Math.max(0, amount));
  const amountOff = round2(base - amount);
  const applied = adj.action === 'waive' ? true : amountOff > 0;
  return { amount, amountOff, applied };
}

/** Whether a winning adjustment replaces the reasons the running price came from (lowest wins). */
export function adjustmentReplacesReasons(adj: DirectAdjustment | null): boolean {
  return adj?.action === 'waive' || adj?.action === 'fixed_price';
}

/**
 * The reason code a Billing Event line records for the adjustment (a `manual_adjustment`).
 * A percentage keeps the existing `direct_discount` code, which already means a direct percentage
 * on every historical line and in both apps' readers.
 */
export function directAdjustmentReasonCode(
  action: DirectAdjustmentAction,
): 'direct_discount' | 'direct_waive' | 'direct_fixed_discount' | 'direct_fixed_price' {
  switch (action) {
    case 'percentage_discount': return 'direct_discount';
    case 'waive': return 'direct_waive';
    case 'fixed_discount': return 'direct_fixed_discount';
    case 'fixed_price': return 'direct_fixed_price';
  }
}

/**
 * A VAT-inclusive amount in the basis a line's unit price is stored in: unchanged for a Product
 * stored VAT-inclusive (or with no rate), net at the line's rate for one stored VAT-exclusive.
 */
export function grossToStoredAmount(gross: number, taxBehavior: string | null | undefined, ratePercent: number | null | undefined): number {
  if (taxBehavior !== 'exclusive' || ratePercent == null || !Number.isFinite(Number(ratePercent))) return round2(gross);
  return round2(gross / (1 + Number(ratePercent) / 100));
}

/** The adjustment with its amount re-expressed in the line's stored basis (a percentage unchanged). */
export function adjustmentInStoredBasis(
  adj: DirectAdjustment | null, taxBehavior: string | null | undefined, ratePercent: number | null | undefined,
): DirectAdjustment | null {
  if (!adj || adj.value == null || adj.action === 'percentage_discount') return adj;
  const stored = grossToStoredAmount(adj.value, taxBehavior, ratePercent);
  if (stored === adj.value) return adj;
  return { action: adj.action, value: stored, gross_value: adj.gross_value ?? adj.value };
}

/**
 * Whether a request body names a Direct Adjustment at all (the retired percentage included). The
 * Members App routes refuse such a body rather than ignore it: an adjustment is a staff tool.
 */
export function namesDirectAdjustment(body: unknown): boolean {
  const b = (body ?? {}) as Record<string, unknown>;
  const pct = b.direct_discount_percent;
  if (pct != null && pct !== '' && Number(pct) !== 0) return true;
  const action = b.direct_adjustment_action;
  return action != null && action !== '' && action !== NO_ADJUSTMENT;
}

/**
 * The reason a priced line records for its adjustment (a `personal` benefit, read by
 * `lineReasons()` as a `manual_adjustment` with its code), or `null` when it priced nothing: a
 * Waive always prices the line, any other action only when it took something off. For a line the
 * engine does not price (a one-time purchase, frozen at its final figure).
 */
export function directAdjustmentBenefit(
  adj: DirectAdjustment | null, amountOff: number | null | undefined,
): SimulationBenefit | null {
  if (!adj) return null;
  if (adj.action !== 'waive' && !(Number(amountOff) > 0)) return null;
  return directAdjustmentReason(adj);
}

/**
 * The one shape of a Direct Adjustment's reason (a `personal` benefit with its code). #4563: a fixed
 * amount also carries the VAT-inclusive figure staff typed (`gross_value`), which is what both apps
 * print; `value` stays the engine's figure in the line's stored basis.
 */
export function directAdjustmentReason(adj: DirectAdjustment): SimulationBenefit {
  return {
    source: 'personal', name: null, action: adj.action, value: adj.value, period_status: null,
    code: directAdjustmentReasonCode(adj.action),
    ...(adjustmentIsFixedAmount(adj.action) && adj.value != null ? { gross_value: adj.gross_value ?? adj.value } : {}),
  };
}

/** #4563 — whether the action is an amount (Fixed Discount, Fixed Price) rather than a percentage or a Waive. */
export function adjustmentIsFixedAmount(action: string | null | undefined): boolean {
  return action === 'fixed_discount' || action === 'fixed_price';
}

/** #4339 — a one-time purchase's Direct Adjustment as its Billing Event line's reason (none when it priced nothing). */
export function adjustmentBenefits(
  p: { direct_adjustment?: DirectAdjustment | null; direct_discount_amount?: number | null },
): SimulationBenefit[] {
  const b = directAdjustmentBenefit(p.direct_adjustment ?? null, p.direct_discount_amount);
  return b ? [b] : [];
}


/**
 * #4338 — the SQL columns a loader of plan lines (aliased `b`, carrying `product_id` and
 * `gym_id`) selects so `planLineAdjustmentFromRow()` can put a fixed amount in the line's stored
 * basis: the Product's tax behaviour and rate, read live as every Assigned Plan line reads its tax
 * treatment (the snapshot never froze a rate).
 */
export const planLineAdjustmentColumnsSql = (b = 'b') =>
  `${b}.direct_adjustment_action, ${b}.direct_adjustment_value,
   (SELECT adjp.tax_behavior FROM products adjp WHERE adjp.id = ${b}.product_id AND adjp.gym_id = ${b}.gym_id) AS adj_tax_behavior,
   (SELECT adjr.rate_percent FROM products adjp JOIN tax_rates adjr ON adjr.id = adjp.tax_rate_id
     WHERE adjp.id = ${b}.product_id AND adjp.gym_id = ${b}.gym_id) AS adj_tax_rate_percent`;

/** A row selected with `planLineAdjustmentColumnsSql()` as the engine's adjustment (stored basis). */
export function planLineAdjustmentFromRow(row: Record<string, unknown>): DirectAdjustment | null {
  return adjustmentInStoredBasis(
    toDirectAdjustment(row.direct_adjustment_action, row.direct_adjustment_value),
    row.adj_tax_behavior as string | null, row.adj_tax_rate_percent as number | null);
}

/** #4338 — how a read reports a line's adjustment: the pair, `no_adjustment` for none. */
export function directAdjustmentView(adj: DirectAdjustment | null): {
  direct_adjustment_action: DirectAdjustmentAction | typeof NO_ADJUSTMENT; direct_adjustment_value: number | null;
} {
  return { direct_adjustment_action: adj?.action ?? NO_ADJUSTMENT, direct_adjustment_value: adj?.value ?? null };
}
