// #486: Pay Beforehand and Improve Promotion Forecast — computes the Promotion
// Example Timeline/Forecast server-side so the classification logic (which
// billing period is Free/Pay/Prepaid/Bonus/Regular) lives in one place rather
// than being duplicated in the frontend. Purely a projection — never persisted.
//
// #552: the Billing column additionally reflects the promotion's Membership
// Fee Benefit (action/value/enabled/durationMonths — the same shape #551's
// membership-fee-benefit endpoint persists and `resolveMembershipFee()`
// (`billingSimulation.ts`) applies to real billing), so a paid promotional period shows what
// it would actually bill instead of a generic "promotional price" label.

import { PromotionBenefitAction, effectiveBenefitDurationMonths } from './promotionBenefits';

export type PromotionTimelineStatus =
  | 'free_promotion'
  | 'pay_promotion'
  | 'prepaid_promotion'
  | 'bonus_promotion'
  | 'pay_regular';

export interface PromotionTimelineConfig {
  freeMonths: number;
  paidMonths: number;
  payBeforehandMonths: number;
  bonusMonths: number;
  // Membership Fee Benefit — optional; a period-benefit-shaped action applied
  // to every pay_promotion/prepaid_promotion period, gated by `enabled` and,
  // if set, expiring `durationMonths` after the timeline's own anchor date
  // (mirrors `resolveMembershipFee()`'s duration gate).
  membershipFeeAction?: PromotionBenefitAction;
  membershipFeeValue?: number | null;
  membershipFeeEnabled?: boolean;
  membershipFeeDurationMonths?: number | null;
  /**
   * #3777 — what `membershipFeeDurationMonths` counts. `months` (the default, and what the billing
   * engine passes, since it resolves a billing-period Duration against the plan's own cadence) keeps
   * the pre-#3777 rule. `billing_periods` is the Promotion screen's preview of a catalogue Duration:
   * the preview has no plan, so one period is one month, and a Promotion with no Free / Paid / Bonus
   * months still shows the periods its Duration discounts.
   */
  membershipFeeDurationUnit?: 'months' | 'billing_periods';
}

export interface PromotionTimelinePeriod {
  period: number;
  status: PromotionTimelineStatus;
  startsOn: string; // YYYY-MM-DD
  endsOn: string | null; // null for the final, open-ended regular period
  // The Membership Fee Benefit action/value in effect for this period — only
  // ever set on pay_promotion/prepaid_promotion periods, and only while the
  // benefit is enabled and (if `durationMonths` is set) not yet expired.
  billingAction: PromotionBenefitAction | null;
  billingValue: number | null;
}

export interface PromotionTimelineResult {
  periods: PromotionTimelinePeriod[];
}

/**
 * #3934 — one run of Pay Beforehand periods that share a Membership Fee Benefit, inside the lump
 * the first of them collects: `count` periods, each at `billingAction`/`billingValue` (`null` = the
 * regular price).
 */
export interface PromotionPrepaidLumpPart {
  count: number;
  billingAction: PromotionBenefitAction | null;
  billingValue: number | null;
}

/**
 * #3934 — a timeline row as the Promotion card's Membership Fee Simulation shows it: the cash flow,
 * not the price of each period. The first Pay Beforehand period carries `prepaidLump`, the
 * breakdown of every prepaid period it collects; each later one carries `prepaidCovered`.
 */
export interface PromotionCashFlowPeriod extends PromotionTimelinePeriod {
  prepaidLump?: PromotionPrepaidLumpPart[];
  prepaidCovered?: boolean;
}

/**
 * `pay_beforehand_months` must be between 0 and `paid_months` (inclusive) —
 * it selects how many of the paid promotional months are already prepaid.
 */
export function validatePayBeforehandMonths(paidMonths: number, payBeforehandMonths: number): string | null {
  if (!Number.isFinite(payBeforehandMonths) || payBeforehandMonths < 0) {
    return 'pay_beforehand_months must be >= 0';
  }
  if (payBeforehandMonths > paidMonths) {
    return 'pay_beforehand_months cannot exceed paid_months';
  }
  return null;
}

function addMonthsToDateStr(dateStr: string, months: number): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1 + months, d)).toISOString().slice(0, 10);
}

function dayBefore(dateStr: string): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d - 1)).toISOString().slice(0, 10);
}

/**
 * Projects the complete promotional lifecycle plus one additional regular
 * billing period: Free (promotion) → Prepaid/Pay (promotion) → Bonus
 * (promotion) → Pay (regular). `anchorDate` defaults to the first of the
 * current month (UTC) — a hypothetical enrollment date for illustration.
 */
export function computePromotionTimeline(config: PromotionTimelineConfig, anchorDate?: string): PromotionTimelineResult {
  const free = Math.max(0, Math.trunc(config.freeMonths) || 0);
  const paid = Math.max(0, Math.trunc(config.paidMonths) || 0);
  const prepaid = Math.max(0, Math.min(Math.trunc(config.payBeforehandMonths) || 0, paid));
  const bonus = Math.max(0, Math.trunc(config.bonusMonths) || 0);

  const anchor = anchorDate ?? new Date().toISOString().slice(0, 10);
  const [ay, am] = anchor.split('-').map(Number);
  let cursor = `${ay}-${String(am).padStart(2, '0')}-01`;
  const anchorStart = cursor;

  const mfAction = config.membershipFeeAction ?? 'no_benefit';
  const mfEnabled = !!config.membershipFeeEnabled && mfAction !== 'no_benefit';
  const mfValue = config.membershipFeeValue ?? null;
  const mfDurationMonths = config.membershipFeeDurationMonths ?? null;
  // #625: the Membership Fee Benefit belongs to the Promotion and can never
  // outlast it, so its effective duration is capped at the Promotion duration
  // (free + paid + bonus). A null configured duration therefore resolves to
  // the full Promotion duration rather than "forever". In practice this never
  // changes the projection for a valid config (paid/prepaid periods always
  // fall inside the Promotion), but it guarantees the benefit is never applied
  // to the Pay (regular) period even for an over-long or unbounded duration.
  const promoDurationMonths = free + paid + bonus;
  const mfEffectiveDurationMonths = effectiveBenefitDurationMonths(mfDurationMonths, promoDurationMonths);

  const periods: PromotionTimelinePeriod[] = [];
  let period = 1;
  const pushPeriod = (status: PromotionTimelineStatus, openEnded = false) => {
    const startsOn = cursor;
    const next = addMonthsToDateStr(cursor, 1);

    let billingAction: PromotionBenefitAction | null = null;
    let billingValue: number | null = null;
    if (status === 'pay_promotion' || status === 'prepaid_promotion') {
      const withinDuration = startsOn < addMonthsToDateStr(anchorStart, mfEffectiveDurationMonths);
      if (mfEnabled && withinDuration) {
        billingAction = mfAction;
        billingValue = mfValue;
      }
    }

    periods.push({ period, status, startsOn, endsOn: openEnded ? null : dayBefore(next), billingAction, billingValue });
    cursor = next;
    period++;
  };

  for (let i = 0; i < free; i++) pushPeriod('free_promotion');
  for (let i = 0; i < paid; i++) pushPeriod(i < prepaid ? 'prepaid_promotion' : 'pay_promotion');
  for (let i = 0; i < bonus; i++) pushPeriod('bonus_promotion');
  // #3777: a Duration counted in billing periods applies even with no timeline — the preview shows
  // the periods it discounts, then the regular price. With a timeline it is capped by it, exactly as
  // above, so nothing else in this function differs between the two units.
  if (promoDurationMonths === 0 && config.membershipFeeDurationUnit === 'billing_periods'
    && mfEnabled && mfDurationMonths != null && mfDurationMonths > 0) {
    for (let i = 0; i < mfDurationMonths; i++) {
      const startsOn = cursor;
      const next = addMonthsToDateStr(cursor, 1);
      periods.push({ period, status: 'pay_promotion', startsOn, endsOn: dayBefore(next), billingAction: mfAction, billingValue: mfValue });
      cursor = next;
      period++;
    }
  }
  pushPeriod('pay_regular', true);

  return { periods };
}

/**
 * #3881 — a Promotion's Pay Beforehand periods when they are collected up front: two or more, the
 * first owing all of them. `null` for none or a single one, which is simply that period's own
 * charge. The one place the rule is decided: the billing engine (`promotionPrepaidLump()`) and the
 * Promotion card's cash-flow view (`promotionCashFlow()`) both ask it.
 */
export function promotionPrepaidLumpPeriods(periods: PromotionTimelinePeriod[]): PromotionTimelinePeriod[] | null {
  const prepaid = periods.filter((p) => p.status === 'prepaid_promotion');
  return prepaid.length < 2 ? null : prepaid;
}

/**
 * #3934 — the timeline as cash flow: the first Pay Beforehand period carries the breakdown of every
 * prepaid period (each at its own Membership Fee Benefit, consecutive equal ones grouped) and the
 * rest carry `prepaidCovered`. Free, Bonus, Pay and regular periods are returned unchanged, so a
 * Free period stays *No charge* and is never part of the lump. Prices nothing: the amounts are the
 * engine's, which collects exactly these periods on that date.
 */
export function promotionCashFlow(result: PromotionTimelineResult): { periods: PromotionCashFlowPeriod[] } {
  const lump = promotionPrepaidLumpPeriods(result.periods);
  if (!lump) return { periods: result.periods };
  const parts: PromotionPrepaidLumpPart[] = [];
  for (const p of lump) {
    const action = p.billingAction ?? null;
    const value = action == null || action === 'no_benefit' || action === 'waive' ? null : p.billingValue;
    const last = parts[parts.length - 1];
    if (last && last.billingAction === action && last.billingValue === value) last.count += 1;
    else parts.push({ count: 1, billingAction: action, billingValue: value });
  }
  const first = lump[0];
  return {
    periods: result.periods.map((p): PromotionCashFlowPeriod => {
      if (p.status !== 'prepaid_promotion') return p;
      return p === first ? { ...p, prepaidLump: parts } : { ...p, prepaidCovered: true };
    }),
  };
}

/**
 * #635 stage 12 — the last date this Promotion's own timeline covers, counted
 * from `anchorDate` (an application's `applied_at` for a real assignment).
 *
 * This is the date its Membership Fee Benefit stops applying: the benefit belongs
 * to the Promotion and can never outlast it (#625), which is the thread's stage 12
 * answer (a). `null` for a Promotion configured with no Free/Paid/Bonus months at
 * all — its timeline is one open-ended Pay (regular) period, so it has no
 * promotional window to end and its fee benefit never applies. Derived from
 * `computePromotionTimeline` rather than re-adding the months, so the reported
 * end date is exactly the boundary every pricing path resolves against.
 */
export function promotionTimelineEndsOn(config: PromotionTimelineConfig, anchorDate?: string): string | null {
  const promotional = computePromotionTimeline(config, anchorDate).periods
    .filter((p) => p.status !== 'pay_regular');
  return promotional.length > 0 ? promotional[promotional.length - 1].endsOn : null;
}
