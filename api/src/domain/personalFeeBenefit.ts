// #772 — the Assigned Membership Plan's own **Personal Membership Fee
// Benefit**: a discount that belongs to the contract rather than to any
// Promotion, and therefore never expires.
//
// Every other thing that changes what the Membership Fee costs is bounded in
// time. A Promotion's Membership Fee Benefit lives inside that Promotion's own
// Free/Paid/Bonus timeline and ends with it (#635 stage 12, the thread's
// answer (a)); the Plan's Free, Pre-paid and Bonus durations are counted from
// `starts_at` and run out. This one is bounded by nothing:
//
//   > The benefit remains active for the entire lifetime of the Assigned
//   > Membership Plan, unless the Assigned Membership Plan is explicitly
//   > edited to change or remove it.
//
// Pure — no DB, no HTTP — so it is unit-testable without `createTestGym`
// (CLAUDE.md). The arithmetic itself is not duplicated: it is
// `applyPeriodBenefit`, the one place an (action, value) pair becomes an
// amount.

import { PromotionBenefitAction, applyPeriodBenefit } from './promotionBenefits';
import { applyDirectAdjustment, type DirectAdjustment } from './lineDirectAdjustment';

/**
 * The actions the benefit may carry. #772 allowed *No benefit* and *% discount*; #4338 widened it
 * to the Direct Adjustment's five (`domain/lineDirectAdjustment.ts`), a deliberate change to #772
 * recorded on the issue: a Waive or Fixed Price on the fee stays for the assignment's whole life
 * until someone edits it. A percentage and a Fixed Discount **stack** on what the Promotions and the
 * Plan's durations left; a Fixed Price and a Waive are **lowest wins** (`applyDirectAdjustment()`).
 */
export type PersonalFeeBenefitAction = Extract<
  PromotionBenefitAction, 'no_benefit' | 'percentage_discount' | 'waive' | 'fixed_discount' | 'fixed_price'>;

export const PERSONAL_FEE_BENEFIT_ACTIONS: readonly PersonalFeeBenefitAction[] = [
  'no_benefit', 'waive', 'percentage_discount', 'fixed_discount', 'fixed_price',
];

/** The benefit configured on one assignment, normalized. */
export interface PersonalFeeBenefit {
  action: PersonalFeeBenefitAction;
  /** The percentage (0..100) or the amount per fee period; null for `no_benefit` and `waive`. */
  value: number | null;
}

/** "Not configured" — and what every assignment carries until someone sets one. */
export const NO_PERSONAL_FEE_BENEFIT: PersonalFeeBenefit = { action: 'no_benefit', value: null };

export function isPersonalFeeBenefitAction(v: unknown): v is PersonalFeeBenefitAction {
  return typeof v === 'string' && (PERSONAL_FEE_BENEFIT_ACTIONS as readonly string[]).includes(v);
}

/**
 * A stored `(personal_fee_benefit_action, personal_fee_benefit_value)` pair as the resolver needs
 * it. Defensive: these columns carry no CHECK, so an unknown action or an unusable value reads as
 * no benefit; a percentage is clamped to 0..100, an amount to >= 0.
 */
export function toPersonalFeeBenefit(
  action: unknown, value: unknown,
): PersonalFeeBenefit {
  if (!isPersonalFeeBenefitAction(action) || action === 'no_benefit') return NO_PERSONAL_FEE_BENEFIT;
  if (action === 'waive') return { action, value: null };
  const n = Number(value);
  if (value == null || value === '' || !Number.isFinite(n)) return NO_PERSONAL_FEE_BENEFIT;
  if (action === 'percentage_discount') return { action, value: Math.min(100, Math.max(0, n)) };
  return { action, value: Math.max(0, Math.round(n * 100) / 100) };
}

/** Does this benefit change any amount at all? */
export function personalFeeBenefitApplies(benefit: PersonalFeeBenefit | null | undefined): boolean {
  return benefit != null && benefit.action !== 'no_benefit';
}

/** The benefit as a Direct Adjustment (`null` for none). */
export function feeBenefitAdjustment(benefit: PersonalFeeBenefit | null | undefined): DirectAdjustment | null {
  if (!personalFeeBenefitApplies(benefit)) return null;
  return { action: benefit!.action as DirectAdjustment['action'], value: benefit!.value };
}

/**
 * The benefit applied to one already-resolved amount covering `periods` fee periods (a pre-paid
 * lump covers several; a fixed amount is per period, #4338 decision 3). `no_benefit` — and a 0%
 * discount — return the amount unchanged.
 */
export function applyPersonalFeeBenefit(
  amount: number, benefit: PersonalFeeBenefit | null | undefined, periods = 1,
): number {
  if (!personalFeeBenefitApplies(benefit)) return amount;
  if (benefit!.action === 'percentage_discount') return applyPeriodBenefit(amount, benefit!.action, benefit!.value);
  return applyDirectAdjustment(amount, feeBenefitAdjustment(benefit), Math.max(1, Math.trunc(periods) || 1)).amount;
}

/** A request's shared Personal Membership Fee Benefit (`{ action, value }`). */
export type PersonalFeeBenefitInput =
  | { kind: 'absent' }
  | { kind: 'value'; benefit: PersonalFeeBenefit }
  | { kind: 'error'; error: string };

/**
 * #4435 — the one judgement of a request's shared benefit, read by `PUT …/fee-benefit` (the writer)
 * and `POST …/fee-benefit/preview` (the live Final Price), so the preview prices exactly what a save
 * would store. Absent when `action` is not named; an unknown action, a missing value or one out of
 * range is an error, never a coercion. A percentage is 0..100, an amount 0..999999.99 per fee period,
 * both rounded to the cent as stored.
 */
export function parsePersonalFeeBenefitInput(body: unknown): PersonalFeeBenefitInput {
  const b = (body != null && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  if (b.action === undefined) return { kind: 'absent' };
  const action = b.action;
  if (!isPersonalFeeBenefitAction(action)) {
    return { kind: 'error', error: `action must be one of: ${PERSONAL_FEE_BENEFIT_ACTIONS.join(', ')}` };
  }
  if (action === 'percentage_discount') {
    if (b.value == null || b.value === '') return { kind: 'error', error: 'value is required for a percentage discount' };
    const raw = Number(b.value);
    if (!Number.isFinite(raw) || raw < 0 || raw > 100) return { kind: 'error', error: 'value must be a percentage between 0 and 100' };
    return { kind: 'value', benefit: { action, value: Math.round(raw * 100) / 100 } };
  }
  if (action === 'fixed_discount' || action === 'fixed_price') {
    // #4338 — an amount per fee period, in the fee's own figure (the Agreed fee's basis).
    if (b.value == null || b.value === '') return { kind: 'error', error: 'value is required for this adjustment' };
    const raw = Number(b.value);
    if (!Number.isFinite(raw) || raw < 0 || raw > 999999.99) return { kind: 'error', error: 'value must be a non-negative amount' };
    return { kind: 'value', benefit: { action, value: Math.round(raw * 100) / 100 } };
  }
  return { kind: 'value', benefit: { action, value: null } };
}
