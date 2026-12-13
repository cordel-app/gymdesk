/**
 * #2945 — the Direct Discount (%) of each Membership Fee line of a `per_member` plan (#2834).
 *
 * A `per_member` assignment owes one fee per beneficiary. Each beneficiary row of the plan
 * snapshot may carry its own discount (`plan_snapshot_beneficiaries.fee_direct_discount_percent`,
 * migration 429); this module is the one place that says what it means:
 *
 * - NULL: that fee follows the assignment's Personal Membership Fee Benefit (#772), as every fee
 *   did before the ticket — so nothing stored before it is repriced;
 * - 0..100: that fee is discounted by this percentage instead of the shared benefit (0 = none).
 *
 * The discount replaces the shared benefit for that one fee and is applied exactly where the
 * shared benefit is (last, after a governing Promotion and the Plan's durations), through the same
 * `applyPeriodBenefit()` arithmetic, so a Promotion still stacks with it as it stacks with #772.
 * A `per_family` plan has one fee and keeps using the shared benefit alone.
 *
 * #4338 — each fee row takes the Direct Adjustment's five actions
 * (`plan_snapshot_beneficiaries.fee_direct_adjustment_action` / `_value`, migration 565): NULL
 * still follows the shared benefit, `no_adjustment` is none for that fee, any other action
 * replaces the shared benefit for it. A row written before migration 565 reads its legacy
 * percentage (0 = none).
 *
 * Pure: no DB, no HTTP.
 */
import {
  NO_PERSONAL_FEE_BENEFIT, isPersonalFeeBenefitAction, toPersonalFeeBenefit, type PersonalFeeBenefit,
} from './personalFeeBenefit';
import { NO_ADJUSTMENT, parseDirectAdjustmentInput } from './lineDirectAdjustment';

/** One beneficiary's own fee benefit: `null` = follow the assignment's shared benefit. */
export type FeeMemberDiscount = PersonalFeeBenefit | null;

/** A stored beneficiary pair (with the legacy percentage) as that fee's own benefit, or `null`. */
export function toFeeMemberDiscount(action: unknown, value: unknown, legacyPercent?: unknown): FeeMemberDiscount {
  if (action === NO_ADJUSTMENT) return NO_PERSONAL_FEE_BENEFIT;
  if (isPersonalFeeBenefitAction(action)) return toPersonalFeeBenefit(action, value);
  if (legacyPercent == null || legacyPercent === '') return null;
  const n = Number(legacyPercent);
  if (!Number.isFinite(n)) return null;
  return n > 0 ? { action: 'percentage_discount', value: Math.min(100, n) } : NO_PERSONAL_FEE_BENEFIT;
}

/** The benefit one fee unit is priced with. */
export function feeUnitBenefit(shared: PersonalFeeBenefit, own: FeeMemberDiscount | number): PersonalFeeBenefit {
  if (own == null) return shared;
  if (typeof own === 'number') {
    if (!Number.isFinite(own)) return shared;
    const pct = Math.min(100, Math.max(0, own));
    return pct === 0 ? NO_PERSONAL_FEE_BENEFIT : { action: 'percentage_discount', value: pct };
  }
  return own;
}

/**
 * The benefit of every fee unit, or `null` when every unit follows the shared benefit (the
 * engine then prices one fee and multiplies it, the pre-#2945 arithmetic to the cent). A list
 * whose length is not the unit count is ignored rather than guessed at.
 */
export function feeUnitBenefits(
  shared: PersonalFeeBenefit, discounts: readonly FeeMemberDiscount[] | null | undefined, units: number,
): PersonalFeeBenefit[] | null {
  if (!discounts || discounts.length !== units || units < 1) return null;
  if (discounts.every((d) => d == null)) return null;
  return discounts.map((d) => feeUnitBenefit(shared, d));
}

/**
 * The per-beneficiary benefits of a plan snapshot aliased `s`, in SQL: a `|`-separated list in
 * `member_id` order, each entry `action:value:legacy` (empty parts for NULL), for a `per_member`
 * snapshot, NULL otherwise. Same rows and count as `membershipFeeUnitsSql()`.
 */
export const feeMemberDiscountsSql = (s = 's') =>
  `(CASE WHEN ${s}.membership_fee_scope = 'per_member'
         THEN (SELECT GROUP_CONCAT(CONCAT(IFNULL(fdb.fee_direct_adjustment_action, ''), ':',
                                          IFNULL(fdb.fee_direct_adjustment_value, ''), ':',
                                          IFNULL(fdb.fee_direct_discount_percent, ''))
                                   ORDER BY fdb.member_id SEPARATOR '|')
                 FROM plan_snapshot_beneficiaries fdb WHERE fdb.plan_snapshot_id = ${s}.id)
         ELSE NULL END)`;

/** Reads `feeMemberDiscountsSql()`'s value back. */
export function parseFeeMemberDiscounts(raw: unknown): FeeMemberDiscount[] | null {
  if (raw == null) return null;
  return String(raw).split('|').map((entry) => {
    const [action, value, legacy] = entry.split(':');
    return toFeeMemberDiscount(action || null, value || null, legacy || null);
  });
}

export type FeeMemberDiscountsInput =
  | { kind: 'absent' }
  | { kind: 'value'; value: { memberId: number; benefit: FeeMemberDiscount }[] }
  | { kind: 'error'; error: string };

function parseMemberId(entry: unknown, field: string): number | string {
  const memberId = Number((entry as any)?.member_id);
  if (!Number.isInteger(memberId) || memberId <= 0) return `${field}[].member_id must be a positive integer`;
  return memberId;
}

/**
 * A request's per-member fee benefits. `member_adjustments` (#4338): a list of
 * `{ member_id, direct_adjustment_action, direct_adjustment_value }`, the action `null`/`''` to
 * follow the shared benefit again and `no_adjustment` for none. The legacy `member_discounts`
 * (`{ member_id, percent }`, #2945) is still read when the new field is absent. Absent keeps every
 * stored value; anything invalid is a 400, never a coercion. Whether each member is a beneficiary
 * of the plan is the writer's question (it needs the database).
 */
export function parseFeeMemberDiscountsInput(body: unknown): FeeMemberDiscountsInput {
  if (body == null || typeof body !== 'object') return { kind: 'absent' };
  const b = body as Record<string, unknown>;
  const seen = new Set<number>();
  const value: { memberId: number; benefit: FeeMemberDiscount }[] = [];
  if (b.member_adjustments !== undefined) {
    if (!Array.isArray(b.member_adjustments)) return { kind: 'error', error: 'member_adjustments must be an array' };
    for (const entry of b.member_adjustments) {
      const memberId = parseMemberId(entry, 'member_adjustments');
      if (typeof memberId === 'string') return { kind: 'error', error: memberId };
      if (seen.has(memberId)) return { kind: 'error', error: 'member_adjustments names a member twice' };
      seen.add(memberId);
      const action = (entry as any)?.direct_adjustment_action;
      if (action == null || action === '') { value.push({ memberId, benefit: null }); continue; }
      if (action === NO_ADJUSTMENT) { value.push({ memberId, benefit: NO_PERSONAL_FEE_BENEFIT }); continue; }
      const parsed = parseDirectAdjustmentInput(entry);
      if (parsed.error) return { kind: 'error', error: `member_adjustments[]: ${parsed.error}` };
      const adj = parsed.adjustment ?? null;
      value.push({ memberId, benefit: adj ? { action: adj.action, value: adj.value } : NO_PERSONAL_FEE_BENEFIT });
    }
    return { kind: 'value', value };
  }
  if (!('member_discounts' in b) || b.member_discounts === undefined) return { kind: 'absent' };
  const raw = b.member_discounts;
  if (!Array.isArray(raw)) return { kind: 'error', error: 'member_discounts must be an array' };
  for (const entry of raw) {
    const memberId = parseMemberId(entry, 'member_discounts');
    if (typeof memberId === 'string') return { kind: 'error', error: memberId };
    if (seen.has(memberId)) return { kind: 'error', error: 'member_discounts names a member twice' };
    seen.add(memberId);
    const p = (entry as any)?.percent;
    if (p == null || p === '') { value.push({ memberId, benefit: null }); continue; }
    if (typeof p === 'boolean') return { kind: 'error', error: 'member_discounts[].percent must be a percentage between 0 and 100' };
    const n = Number(p);
    if (!Number.isFinite(n) || n < 0 || n > 100) return { kind: 'error', error: 'member_discounts[].percent must be a percentage between 0 and 100' };
    const pct = Math.round(n * 100) / 100;
    value.push({ memberId, benefit: pct === 0 ? NO_PERSONAL_FEE_BENEFIT : { action: 'percentage_discount', value: pct } });
  }
  return { kind: 'value', value };
}

/** The stored columns of one beneficiary's fee benefit (`null` follows the shared benefit). */
export function feeMemberColumns(benefit: FeeMemberDiscount): {
  action: string | null; value: number | null; legacyPercent: number | null;
} {
  if (benefit == null) return { action: null, value: null, legacyPercent: null };
  if (benefit.action === 'no_benefit') return { action: NO_ADJUSTMENT, value: null, legacyPercent: 0 };
  return {
    action: benefit.action, value: benefit.value,
    legacyPercent: benefit.action === 'percentage_discount' ? benefit.value : null,
  };
}
