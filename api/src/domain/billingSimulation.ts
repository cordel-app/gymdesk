// #629 (stage 1 — the Billing Simulation engine).
//
// A read-only, never-persisted forecast of what a Member will actually be
// charged: it resolves, for every projected billing event,
//
//     regular price -> promotion -> benefit -> ACTUAL CHARGE
//
// and keeps the reason for the difference attached to the line, so the
// simulation explains *why* an amount differs from the regular price rather
// than only showing the promotional configuration (#629 §2, §4, §7).
//
// Pure calculation — no DB access, no persistence (#629 §8). The caller
// (`api/src/api/billing-simulation.ts`) does the reads and hands this module
// already-normalized (YYYY-MM-DD) inputs, the same split
// `assignedPlanBillingEvents.ts` uses, so it is unit-testable without
// `createTestGym`/`db` (see CLAUDE.md's unit-vs-integration test guidance).
//
// Scope of stage 1, per the #629 thread's Q1 answer: the simulation covers the
// membership price, one-off prices, periodic benefits, session benefits and
// the applied Promotions. Plan Charge Benefits (`user_membership_charge_
// benefits`) are deliberately NOT an input — they are being decommissioned by
// a follow-up ticket.
//
// #631 adds Additional Periodic Services: recurring Products attached
// directly to an assignment. They are plain items on the assignment, not
// Promotion benefits (#631 §7) — each is its own stream, billed at the
// Product's own frequency and price over its own effective window, so
// the horizon rule below covers them exactly as it covers everything else.
//
// #635 stage 3 adds the Assigned Plan's own benefit sections (One-off /
// Session / Period Benefits, frozen onto the assignment at assignment time).
// They are *charged* items, not free ones: the Plan says the member gets a
// locker, the member pays the frozen price for it, and a Promotion granting
// the same Product is what makes a period free. A Plan item and the
// Promotion grants covering it are therefore merged into one stream per
// Product — two independent streams would bill the locker twice.
//
// #635 stage 8 adds the assignment's own **Billing & Duration**: its Free
// Period and Bonus Duration waive the Membership Fee (§7), and where an applied
// Promotion governs the same date the Promotion decides it alone — the thread's
// Q2 answer, "in case of conflict, prioritize the promotion".
//
// #635 stage 12 makes `resolveMembershipFee` below the *only* implementation of
// "what does the Membership Fee cost on this date": the Billing Events
// projection, the Member's My Membership page, promotion apply/revoke and the
// nightly run all call it, so none of them can price a cycle differently from
// what the Member was shown. A Promotion's Membership Fee Benefit therefore ends
// with the Promotion's own Free/Paid/Bonus timeline everywhere (the thread's
// stage 12 answer (a)); since stage 15 there is no stored agreed price left for
// one of them to survive in.
//
// #772 adds the one thing in here that is *not* bounded in time: the Assigned
// Plan's own Personal Membership Fee Benefit, applied on top of whatever the
// Promotions and the Billing & Duration resolve, on every cycle for the whole
// life of the assignment.
//
// #896 stage 3 makes the Product half of that explicit. A Plan benefit
// and a Promotion grant each carry their own `(action, value)` pair now
// (migration 203), so "the Plan charges for it and the Promotion makes it
// free" stops being hard-coded and becomes the `no_benefit` / `waive` case of
// one rule, applied through `applyLineBenefit()` / `applyPeriodBenefit()` —
// §11's "do not introduce a second independent pricing system". Every row that
// predates the column reads what it already meant (`waive` on the Promotion
// side, `no_benefit` on the Plan side), so no existing configuration changes
// price by a cent.

import {
  applyDirectAdjustment, adjustmentReplacesReasons, directAdjustmentReason, type DirectAdjustment,
} from './lineDirectAdjustment';
import { feeUnitBenefits, type FeeMemberDiscount } from './feeMemberDiscounts';
import { advanceBillingDate } from './billingDate';
import { cadenceForFrequency } from './scheduleAllocation';
import { prorate, promotionCycleShift } from './proration';
import { calendarAnchorOnOrBefore, calendarGridOf } from './calendarSchedule';
import {
  PlanDuration,
  PlanDurationStatus,
  classifyPlanDurationPeriod,
  planDurationWaivesFee,
  prepaidPeriodsDueOn,
  planDurationContractEnd,
} from './planDuration';
import {
  PersonalFeeBenefit,
  applyPersonalFeeBenefit,
  personalFeeBenefitApplies,
} from './personalFeeBenefit';
import { applyPeriodBenefit, PromotionBenefitAction } from './promotionBenefits';
import { membershipFeeBenefitWindowEnd } from './membershipFeeBenefitWindow';
import {
  NO_PRODUCT_BENEFIT,
  ProductBenefit,
  applyLineBenefit,
} from './productBenefitActions';
import {
  AppliedPromotionForBilling,
  MembershipFeeBenefit,
  promotionCoversDate,
} from './promotionApplication';
import {
  PromotionTimelineStatus,
  computePromotionTimeline,
  promotionPrepaidLumpPeriods,
  PromotionTimelinePeriod,
} from './promotionTimeline';
import { ProductBenefitCategory } from './productClassification';
import {
  SessionBenefitFrequency,
  isRenewingSessionFrequency,
  alignsToFourWeekGrid,
  initialSessionAllowance,
  initialSessionStretch,
  renewalsInPeriod,
} from './sessionBenefitFrequency';

export type BillingUnit = 'day' | 'week' | 'month' | 'year';

/** `products.billing_frequency` (migrations 090/102/123). */
export type ProductFrequency = 'once' | 'per_session' | 'week' | 'four_weeks' | 'month' | 'year';

/**
 * The simulation's groups, in the order #629 §3 fixes them: one-off charges
 * first, then year, then monthly, then 4-week. `week`, `session` and `other`
 * are appended after those four because the catalogue can produce them
 * (`products.billing_frequency` also allows `week`/`per_session`, and a
 * Plan's `billing_policies` cadence is a free (interval, unit) pair) and the
 * ticket's four sections have nowhere to put them.
 */
export type SimulationSection = 'one_off' | 'year' | 'month' | 'four_weeks' | 'week' | 'session' | 'other';

export const SECTION_ORDER: readonly SimulationSection[] = [
  'one_off', 'year', 'month', 'four_weeks', 'week', 'session', 'other',
];

// How far the projection will ever run, as a safety net: a promotion that
// grants an indefinite Membership Fee benefit and is never revoked has no
// natural end, so "continue to the first regular milestone" (#629 §6) would
// otherwise never terminate.
const MAX_SIMULATION_MONTHS = 36;

// Upper bound on the scan that locates an occurrence index — a weekly cadence
// over the longest projection is ~156 steps, so this is never reached in
// practice; it only stops a degenerate cadence from spinning.
const MAX_OCCURRENCE_SCAN = 2000;

/**
 * A Promotion, as the simulation needs it: its window, its timeline shape and
 * what it grants. Everything but the grants is `AppliedPromotionForBilling` —
 * the shape every other fee-pricing path already reads (#635 stage 12).
 */
export interface SimulationPromotion extends AppliedPromotionForBilling {
  name: string | null;
  /**
   * #1923 — the Promotion is about a Product. Only such a Promotion prices an
   * Additional Periodic Service of the same Product; a Plan Promotion's grant
   * never does (#631 §7).
   */
  productTarget?: boolean;
  /** Products granted by this Promotion (`promotion_session` / `_oneoff` / `_periodical`). */
  grants: SimulationGrant[];
}

export interface SimulationGrant {
  productId: number;
  name: string;
  category: ProductBenefitCategory;
  billingFrequency: ProductFrequency | null;
  unitPrice: number;
  /**
   * What the Promotion grants: for a `session` or `oneoff` item the number of
   * units covered, for a `periodical` item the number of billing periods
   * covered (`promotion_periodical.quantity`).
   */
  quantity: number;
  /**
   * #896 stage 3 — what the grant *does* to the units it covers, which until
   * this stage was hard-coded: a grant made them free. It is now the
   * relationship's own `(action, value)` pair, read from the application's
   * snapshot (§16) and normalized through `toProductBenefit()`.
   *
   * Required rather than optional, for the reason `personalFeeBenefit` is: a
   * loader that forgot it would silently price a grant as `no_benefit` and
   * start charging a member for what their Promotion gives them. Every row
   * that predates the column reads `waive` (migration 203's backfill), so
   * nothing an existing member holds changes price here.
   */
  benefit: ProductBenefit;
}

/**
 * #631 — an Additional Periodic Service: a recurring Product attached to
 * the assignment itself. Billed at the item's own `billing_frequency` and
 * price, over the window it is attached for (`endsOn` is the effective removal
 * date, so removing a service only ever stops future charges).
 */
export interface SimulationService {
  id: number;
  /** #1865 — the purchase's identity across versions; `null` on a line written before it existed. */
  lineRef?: number | null;
  productId: number;
  name: string;
  billingFrequency: ProductFrequency | null;
  unitPrice: number;
  /**
   * #3360 — the line's list unit price and the percentage frozen on `unitPrice` (#1521), when the
   * line's Direct Adjustment is a `percentage_discount` (`directAdjustmentPercent()` of the stored
   * pair; stage 3 retired the column of the same name). They change no charge: they let the line
   * state its regular price before the direct discount and the discount itself as a reason, so a
   * summary never reads the direct discount as part of the price. Absent or `null` otherwise.
   */
  listUnitPrice?: number | null;
  directDiscountPercent?: number | null;
  /**
   * #4339 — a Waive, Fixed Discount or Fixed Price frozen on the line (a percentage is
   * `directDiscountPercent`, already frozen on `unitPrice`), its amount per unit in the basis
   * `unitPrice` is stored in. Applied per billing period after the line's Promotions
   * (`withServiceDirectAdjustment()`). Absent or `null` is none.
   */
  directAdjustment?: DirectAdjustment | null;
  quantity: number;
  startsOn: string;
  endsOn: string | null;
  /**
   * #1867 stage 4 — the anchor date of the schedule this line was allocated to
   * (`allocateSchedule()`): the dates it bills on are the anchor stepped by the
   * line's cadence, and a line that starts between two of them is charged a
   * prorated first stretch up to the next one. `null` for a line with no schedule.
   */
  alignTo?: string | null;
}

/**
 * #635 — a Product the Assigned Plan itself carries: a One-off, Session
 * or Period Benefit of the Membership Plan, copied onto the assignment when it
 * was created (`user_membership_oneoff` / `_session` / `_periodical`).
 *
 * Unlike a Promotion grant it is charged, at the price frozen with it: the
 * Plan decides the member gets a locker, not that the locker is free.
 */
export interface SimulationPlanBenefit {
  productId: number;
  name: string;
  category: ProductBenefitCategory;
  billingFrequency: ProductFrequency | null;
  unitPrice: number;
  /** Units billed — per period for a Period Benefit, once for the other two. */
  quantity: number;
  /**
   * #918 — a **Session** Benefit's own renewal Frequency ("2 sessions per
   * week"), frozen onto the assignment with the rest of the line. `null` and
   * `once` both mean the allowance is granted once, on the assignment's start
   * date, which is what every Session Benefit agreed before #918 means.
   *
   * Required rather than optional, for the reason `benefit` and
   * `personalFeeBenefit` are: it changes how many units the projection reports
   * on each billing date, so a loader that forgot it would quietly show a
   * member 2 sessions where their contract entitles them to 8. Not meaningful
   * for the other two categories, which carry `null`.
   */
  sessionFrequency: SessionBenefitFrequency | null;
  /**
   * #896 stage 3 — the Plan's own pricing treatment of this line, frozen onto
   * the assignment with it. `no_benefit` (the column default, and what every
   * row written before migration 203 reads as) is the normal price, which is
   * what a Plan benefit has always been charged at.
   *
   * Unlike a Promotion grant's, it is bounded by nothing: it is how this
   * contract prices the item for its whole life, so it never makes a charge
   * `promotional` — see `buildItemStream`.
   */
  benefit: ProductBenefit;
  /**
   * #2490 stage 3 / #4338 — the line's Direct Adjustment (`lineDirectAdjustment.ts`), frozen with
   * it, its amount already in the basis `unitPrice` is stored in (`adjustmentInStoredBasis()`);
   * `null` is none. A percentage and a Fixed Discount stack after the treatment and every covering
   * grant; a Fixed Price and a Waive win only when lower and then replace the reasons. Required for
   * the reason `benefit` is: a loader that forgot it would charge the full price for an adjusted
   * line (stage 3 retired the percentage-only `directDiscountPercent` it once fell back to).
   */
  directAdjustment: DirectAdjustment | null;
  /**
   * #2657 stage 3 — the member this line is for when an Individual Product is held
   * as one line per member; `null`/absent for a Shared Product's line and a line not
   * split yet. Several lines of one Product are billed as the one merged line they
   * replace (`collectBillableItems()`), each with its own Direct Discount.
   */
  assignedMemberId?: number | null;
  /**
   * #3629 stage 3 — the member's line of a One per Member Product that member already held when
   * the plan was configured (`plan_*_snapshots.already_owned`): kept, at its quantity, and charged 0.
   */
  alreadyOwned?: boolean;
}

export interface SimulationAssignment {
  userMembershipId: number;
  planName: string | null;
  /**
   * #3303 — which plan instance this is, across versions of a Product Set: for a copy, the anchor
   * of the snapshot it was copied from (so an edited plan is still the plan it edits), else its own
   * anchor (`anchor_plan_snapshot_id`), else its own id. Two instances of one Membership Plan never share it. The engine never reads it; the
   * review's diff (`domain/productSetDiff.ts`) does. Absent: the plan is identified by its name.
   */
  planInstanceKey?: string | null;
  startsAt: string;
  endsAt: string | null;
  /**
   * #4881 stage 3 — when `services` end, for a Product Set version: they are the version's, so they run
   * until its last plan ends (`versionLinesEndAt()`), whichever plan's assignment lists them. Absent:
   * `endsAt`.
   */
  servicesEndAt?: string | null;
  /** The Plan's regular price at the assignment date — before any Promotion. */
  membershipFeePrice: number | null;
  recurringInterval: number | null;
  recurringUnit: BillingUnit | null;
  promotions: SimulationPromotion[];
  /** #631 — Additional Periodic Services attached to this assignment. */
  services: SimulationService[];
  /** #635 — the Plan's own benefit sections, as frozen onto this assignment. */
  planBenefits: SimulationPlanBenefit[];
  /**
   * #635 stage 8 — the assignment's own Billing & Duration (Free Period / Paid
   * Duration / Bonus Duration), frozen at assignment time. Counted from
   * `startsAt`, not from any Promotion's application date, and — since #892 —
   * in periods of the assignment's own Billing Frequency, which the value
   * carries (`PlanDuration.cadence`).
   */
  planDuration: PlanDuration;
  /** #772 — the assignment's own Personal Membership Fee Benefit. */
  personalFeeBenefit: PersonalFeeBenefit;
  /**
   * #2125 stage 8 — the anchor date of the shared schedule this plan's fee bills on, when the
   * plan joins a schedule that was already running. A plan starting between two dates of it pays
   * a prorated first stretch on its start date and then follows the schedule (`prorate()`), the
   * way a recurring Product line does (#1867). `null`/absent: the plan sets the dates itself.
   */
  alignTo?: string | null;
  /**
   * #2834 — how many Membership Fees this assignment owes per cycle: its plan snapshot's scope
   * over its beneficiaries (`membershipFeeUnits()`), 1 for a `per_family` plan. Required, so a
   * loader cannot forget it; the fee line is multiplied by it here and nowhere else.
   */
  membershipFeeUnits: number;
  /**
   * #2945 — each fee unit's own Direct Discount (%), one entry per beneficiary of a `per_member`
   * plan in `member_id` order (`feeMemberDiscountsSql()`): `null` follows `personalFeeBenefit`,
   * a number replaces it for that one fee. Absent, or every entry `null`: every unit is priced
   * with `personalFeeBenefit`, the pre-#2945 arithmetic.
   */
  membershipFeeMemberDiscounts?: FeeMemberDiscount[] | null;
}

/**
 * Everything the Membership Fee of one assignment depends on, on a given date:
 * the contract's own anchor and Billing & Duration, plus the Promotions applied
 * to it. `SimulationAssignment` satisfies it, and so does the far smaller row
 * the nightly run reads (#635 stage 11) — which is the point: both price a
 * cycle through `resolveMembershipFee`, so neither can drift from the other.
 */
export interface MembershipFeeContext {
  startsAt: string;
  planDuration: PlanDuration;
  /**
   * The applications still standing on the assignment. Typed as the shared
   * `AppliedPromotionForBilling` rather than `SimulationPromotion` since #635
   * stage 12, so a caller that prices only the fee (the nightly run, the Billing
   * Events projection, promotion apply/revoke) needs no granted Products to
   * ask the question.
   */
  promotions: AppliedPromotionForBilling[];
  /**
   * #772 — the assignment's own Personal Membership Fee Benefit. Unlike
   * everything else here it is bounded by nothing: it is applied on top of
   * whatever the Promotions and the Billing & Duration resolve, on every cycle
   * for the whole life of the assignment. Required rather than optional so a
   * new pricing path cannot silently forget it and charge a member the
   * undiscounted fee.
   */
  personalFeeBenefit: PersonalFeeBenefit;
  /**
   * #3777 — the contract's real start, kept when `startsAt` has been moved onto the first
   * schedule date (`makeAlignedFeeResolver()`), so a Membership Fee Benefit counted in billing
   * periods measures its window from where the contract really began. Absent means `startsAt`.
   */
  contractStartsAt?: string;
}

export interface BillingSimulationInput {
  assignments: SimulationAssignment[];
  /** Overrides MAX_SIMULATION_MONTHS — tests only. */
  maxMonths?: number;
  /**
   * #915 — a floor on the projection's horizon, in complete cycles of *every*
   * recurring stream. The default rule (#629 §6) is "run until each item has
   * been charged once at its regular price", which for a configuration with no
   * Promotions at all is satisfied by the very first charge: a Plan billing a
   * flat €70 every 4 weeks would project one event and stop.
   *
   * The Membership Plan's own Billing Event Simulation needs a span instead —
   * "two complete cycles of every recurring billing frequency present in the
   * plan", so a yearly item stretches the projection to two years and drags the
   * 4-weekly ones along with it. `2` therefore means the horizon is at least
   * `stream.start + 2 x cadence`, which is two whole cycles of wall-clock time
   * and (because an event lands on the horizon itself) three charges of the
   * fastest stream — exactly the Sep 30 / Oct 28 / Nov 25 shape #915 specifies.
   *
   * It only ever *raises* the horizon: the first-regular-charge rule still
   * applies, so a Plan with a six-period Free Period keeps projecting until its
   * first paid period instead of stopping two cycles in. Bounded by the same
   * `cap` and by each stream's own end date.
   */
  minimumCycles?: number;
  /**
   * #924 stage 4 — the date the horizon (both the `minimumCycles` floor and the
   * safety cap) is measured from. Defaults to the earliest stream start, which
   * is what every hypothetical-assignment caller wants: a Plan or Promotion
   * preview starts today, so the two are the same date.
   *
   * An **existing** assignment is the case that needs it. Its streams are
   * anchored on the contract's real `starts_at`, so a projection of a member
   * who enrolled three years ago would measure both the floor and the 36-month
   * cap from 2023 and report an empty projection — every date it could name is
   * already in the past. Passing today here keeps the dates, the amounts and
   * the period statuses exactly as the engine computes them from `starts_at`
   * (nothing is re-anchored) and only extends how far forward it runs.
   */
  horizonFrom?: string;
  /**
   * #3925 — also emit a €0.00 Membership Fee line on each Pre-paid period the first one already
   * collected (`prepaid_covered`), so a **display** projection can read *Prepaid* there instead of
   * leaving the date blank. Never set by a path that persists or charges events: such a line is not
   * a billing event, and `materialiseScheduledEvents()` must not write it. Default false.
   */
  showPrepaidCovered?: boolean;
  /**
   * #1130 stage 3 — the last billing date the projection runs to, for a
   * contract whose Free -> Pre-paid -> Paid -> Bonus stretch **repeats**.
   *
   * Such a contract never reaches a regular charge (stage 1 — a renewing cycle
   * never settles into `pay_regular`), so the default horizon rule has nothing
   * to find: every stream walked to `MAX_SIMULATION_MONTHS` and the projection
   * reported itself `truncated` while showing an arbitrary 36 months of a cycle
   * that might be 15 periods or 40. The cycle is the horizon instead — the very
   * span the Membership Fee Simulation bounds its rows by
   * (`timelineCycleHorizon()`), so the two sections of one card cover the same
   * dates — and the safety cap is raised to contain it.
   *
   * Omitted by every caller whose cycle does not repeat, which is every caller
   * that existed before the ticket: the first-regular-charge rule and the
   * `minimumCycles` floor then apply exactly as they did.
   */
  horizonUntil?: string;
}

/** Why an actual charge differs from the regular price. */
export interface SimulationBenefit {
  /**
   * `promotion` — an applied Promotion. `membership_plan` (#635 stage 8) — the
   * assignment's own Billing & Duration, whose Free Period and Bonus Duration
   * waive the Membership Fee. `personal` (#772) — the assignment's own
   * Personal Membership Fee Benefit, which belongs to the contract rather than
   * to any Promotion and so applies to every cycle. Neither of the latter two
   * carries a `name`: the line they sit on already names the Plan
   * (`plan_name`).
   */
  source: 'promotion' | 'membership_plan' | 'personal';
  name: string | null;
  /**
   * The treatment applied, in the one vocabulary both sides store
   * (`PromotionBenefitAction`).
   *
   * `included` is the pre-#896 spelling of "this Promotion grant made the item
   * free": until stage 3 a grant carried no action of its own, so the line had
   * nothing truer to report. A grant now reports the pair it is configured
   * with — `waive` for every row migration 203 backfilled, which is what
   * `included` always meant — so nothing writes `included` any more. The member
   * of the union stays because the admin still labels it and removing it is a
   * label change, not a pricing one.
   */
  action: PromotionBenefitAction | 'included';
  value: number | null;
  /**
   * #3284 — the explicit evidence of a manual adjustment: `direct_discount` on the Direct Discount (%)
   * of a Plan line (#2490), `personal_fee_benefit` on the Personal Membership Fee Benefit (#772, the
   * fee's own Direct Discount). Set only by the two functions that apply them, so a reader never
   * guesses a manual adjustment from a `percentage_discount` action. #3606: `initial_payment_waive`
   * on a Draft simulation's Initial Payment line staff waived (`applyWaiversToSimulationLines()`).
   */
  code?: 'direct_discount' | 'direct_waive' | 'direct_fixed_discount' | 'direct_fixed_price'
    | 'personal_fee_benefit' | 'initial_payment_waive' | 'already_owned' | null;
  /**
   * #4563 — a manual Fixed Discount / Fixed Price's VAT-inclusive amount per unit as staff typed it
   * (`directAdjustmentReason()`), when `value` holds the line's net basis. Display only; never priced.
   */
  gross_value?: number | null;
  /**
   * Which period the charge fell in — only set for Membership Fee lines. A
   * Promotion's own timeline (`free_promotion`, …) for a promotion-sourced
   * benefit, the Plan's (`free_plan`, …) for a plan-sourced one.
   */
  period_status: PromotionTimelineStatus | PlanDurationStatus | null;
  /**
   * #3282 — how long the Promotion that applied this benefit lasts, so a reason can read
   * `Promotion: Todos los productos al 50% (3 months)`. A periodical grant's Duration is its own
   * count of the Product's billing periods (#1135); a Membership Fee benefit's is the Promotion's
   * Free + Paid + Bonus months. Absent for a Plan benefit, a manual adjustment and a grant that
   * counts units (a session or one-off grant), whose number is not a duration.
   */
  duration?: BenefitDuration | null;
}

/** #3282 — a Promotion's duration as a count of one billing period. Mirrored by `chk_belr_duration` (migration 488): a new unit goes in both. */
export const BENEFIT_DURATION_UNITS = ['week', 'four_weeks', 'month', 'year'] as const;
export type BenefitDurationUnit = (typeof BENEFIT_DURATION_UNITS)[number];
export interface BenefitDuration { count: number; unit: BenefitDurationUnit }

/** #3282 — a valid duration, or `null` (a non-positive or fractional count, a unit that names no period). */
export function benefitDuration(count: unknown, unit: unknown): BenefitDuration | null {
  const n = Number(count);
  if (!Number.isInteger(n) || n <= 0) return null;
  return (BENEFIT_DURATION_UNITS as readonly unknown[]).includes(unit) ? { count: n, unit: unit as BenefitDurationUnit } : null;
}

/** #3282 — the `duration` field when there is one; absent otherwise, so a benefit with none is unchanged. */
function durationField(d: BenefitDuration | null): { duration?: BenefitDuration } {
  return d ? { duration: d } : {};
}

/** #3282 — a periodical grant's Duration: its quantity, in the granted Product's own frequency. */
function grantDuration(grant: SimulationGrant): BenefitDuration | null {
  return grant.category === 'periodical' ? benefitDuration(grant.quantity, grant.billingFrequency) : null;
}

/** #3282 — a Promotion's own Free + Paid + Bonus months, the span its Membership Fee benefit lives in. */
function promotionDuration(promo: AppliedPromotionForBilling): BenefitDuration | null {
  const clamp = (n: number) => Math.max(0, Math.trunc(Number(n)) || 0);
  return benefitDuration(clamp(promo.freeMonths) + clamp(promo.paidMonths) + clamp(promo.bonusMonths), 'month');
}

export interface SimulationLine {
  kind: 'membership_fee' | 'product';
  label: string;
  user_membership_id: number;
  plan_name: string | null;
  product_id: number | null;
  quantity: number;
  unit_price: number;
  regular_price: number;
  benefits: SimulationBenefit[];
  actual_charge: number;
  /**
   * #629 thread Q3: an event that falls a year or more after the item started
   * being billed is marked, because an annual price revision could change it.
   */
  price_may_change: boolean;
  /**
   * #946 — how many Pre-paid periods this charge covers, for the one line that
   * ever covers more than one: the Membership Fee collected up front on the
   * first period of a Plan's Pre-paid Duration ("3 periods prepaid"). `null`
   * everywhere else, which is every Product line and every ordinary
   * Membership Fee cycle.
   */
  prepaid_periods: number | null;
  /**
   * #2883 — the billing cadence `prepaid_periods` is counted in (the assignment's own pair), so a
   * surface can say "2 months pre-payment" or "2 × 4 weeks pre-payment" rather than a bare count.
   * Set exactly when `prepaid_periods` is; absent or `null` everywhere else.
   */
  prepaid_cadence?: { interval: number; unit: string } | null;
  /**
   * #3925 — a €0.00 Membership Fee line on a Pre-paid period the first one already collected.
   * Emitted only for a display projection (`showPrepaidCovered`); absent everywhere else.
   */
  prepaid_covered?: boolean;
  /**
   * #3960 stage 2 — on the Membership Fee line that collects a Promotion's Pay Beforehand lump,
   * the full prepaid periods that lump pays for, in order and grouped where consecutive periods
   * resolve alike: how many, at which price each, and what decided it (the Promotion's price, the
   * regular price, or the Plan's Free / Bonus period). Per fee, like `unit_price`. A prorated
   * first stretch is not one of them (`fee_split.prorated` states it). Absent or `null` on every
   * other line, a Plan's own Pre-paid Duration included (`prepaid_periods` × the regular fee).
   */
  prepaid_breakdown?: PrepaidBreakdownGroup[] | null;
  /**
   * #1867 stage 4 — set on the first, partial charge of a recurring Product that
   * joined an existing schedule mid-period: the days charged out of the period's
   * (`domain/proration.ts`). `actual_charge` is already the prorated amount.
   */
  proration?: { prorated_days: number; period_days: number } | null;
  /**
   * #3165 — on a recurring Product line (an Additional Periodic Service), the purchase's identity
   * across versions (#1865's `line_ref`), so a replacement version can tell a second line of a
   * Product the member already holds from the inherited one. Absent everywhere else.
   */
  line_ref?: number;
  /**
   * #2970 — on a Membership Fee line whose first charge is a prorated stretch **plus** a Pre-paid
   * Duration: the two parts kept apart (the stretch with its days and dates, the N full periods
   * with their coverage and amount). Both amounts are VAT-inclusive, sum to the line's
   * `actual_charge`, and are read off the engine's own resolution — never priced again.
   * #4916 — a recurring Product's prorated first charge carries its stretch here too (`prepaid` null).
   */
  fee_split?: FeeChargeSplit | null;
  /** #2657 stage 3 — the member a Plan line held per member is for; absent otherwise. */
  assigned_member_id?: number;
  /** #3629 stage 3 — that member already holds this One per Member Product, so the line charges 0. */
  already_owned?: true;
  /**
   * #3254 — where the line comes from, decided by the builder that made it: `plan` for the
   * Membership Fee and a Product the Plan includes (its benefit items and its Promotion grants),
   * `product` for a Product bought on its own (a recurring Product line, a one-time purchase).
   * Persisted as `billing_event_lines.source`; never inferred from a name or a price.
   */
  source?: LineSource;
  /**
   * #3645 — on a Session Benefit line whose quantity sums several renewals of a renewing
   * Frequency (#918): the allowance one renewal grants, how many renewals fall in this billing
   * cycle, the Frequency and the cycle's cadence, so a summary can say "5 sessions = 1 per week
   * across this monthly billing period". `quantity` is already `per_renewal × renewals`; this
   * explains it and changes nothing. Absent when the cycle holds a single renewal.
   */
  session_allowance?: SessionAllowanceBreakdown | null;
}

/** #3645 — how a renewing Session Benefit's quantity was reached for one billing cycle. */
export interface SessionAllowanceBreakdown {
  per_renewal: number;
  renewals: number;
  frequency: SessionBenefitFrequency;
  cadence: { interval: number; unit: string };
}

export type LineSource = 'plan' | 'product';

export interface SimulationEvent {
  date: string;
  /** Closing date of the billed period — only for range cadences (4-week, weekly). */
  period_end: string | null;
  lines: SimulationLine[];
  total: number;
}

export interface SimulationSectionResult {
  section: SimulationSection;
  events: SimulationEvent[];
  total: number;
}

export interface BillingSimulationResult {
  available: boolean;
  reason: string | null;
  currency: 'EUR';
  start_date: string | null;
  /** Last date the simulation runs to — the latest "first regular charge" across every item. */
  horizon_date: string | null;
  /** True when an item never reached its regular price within the safety cap. */
  truncated: boolean;
  sections: SimulationSectionResult[];
  total: number;
}

const round2 = (n: number): number => Math.round(n * 100) / 100;

function dayBefore(dateStr: string): string {
  return advanceBillingDate(dateStr, -1, 'day');
}

function maxDate(a: string, b: string): string { return a > b ? a : b; }
function minDate(a: string, b: string): string { return a < b ? a : b; }

/* ── Cadences ────────────────────────────────────────────────────────────── */

/** One billing cadence, normalized so streams of either origin advance identically. */
interface Cadence {
  section: SimulationSection;
  /** Whether the section shows a period range (`01/10 → 28/10`) rather than a single date. */
  ranged: boolean;
  advance: (date: string) => string;
}

/** The Plan's `billing_policies` (interval, unit) pair. */
export function cadenceForBillingPolicy(interval: number, unit: BillingUnit): Cadence {
  const advance = (date: string) => advanceBillingDate(date, interval, unit);
  if (unit === 'year') return { section: 'year', ranged: false, advance };
  if (unit === 'month') return { section: 'month', ranged: false, advance };
  if (unit === 'week') {
    if (interval === 4) return { section: 'four_weeks', ranged: true, advance };
    if (interval === 1) return { section: 'week', ranged: true, advance };
  }
  if (unit === 'day') {
    if (interval === 28) return { section: 'four_weeks', ranged: true, advance };
    if (interval === 7) return { section: 'week', ranged: true, advance };
  }
  return { section: 'other', ranged: false, advance };
}

/** A Product's own `billing_frequency` — the ticket's "existing billing rules" for services. */
export function cadenceForProduct(frequency: ProductFrequency): Cadence | null {
  switch (frequency) {
    case 'year': return { section: 'year', ranged: false, advance: (d) => advanceBillingDate(d, 1, 'year') };
    case 'month': return { section: 'month', ranged: false, advance: (d) => advanceBillingDate(d, 1, 'month') };
    // 4-week billing is 28 days — never approximated as a month (#634 §10).
    case 'four_weeks': return { section: 'four_weeks', ranged: true, advance: (d) => advanceBillingDate(d, 28, 'day') };
    case 'week': return { section: 'week', ranged: true, advance: (d) => advanceBillingDate(d, 7, 'day') };
    default: return null; // 'once' / 'per_session' have no schedule to project
  }
}

/* ── Promotion resolution ────────────────────────────────────────────────── */

// The timeline depends only on the Promotion, but it is consulted once per
// projected charge — cached so a long projection doesn't rebuild it hundreds
// of times. Keyed on the request-scoped promotion object, so nothing is
// retained between requests.
const timelineCache = new WeakMap<AppliedPromotionForBilling, ReturnType<typeof computePromotionTimeline>>();

/**
 * Which Promotion period (#629 §5: Free / Prepaid / Pay / Bonus / Regular)
 * a date falls in, plus the Membership Fee Benefit in force for it.
 *
 * Delegates to `computePromotionTimeline` — the same projection the Promotion
 * screen renders — rather than re-deriving the period boundaries here, so the
 * simulation and the Promotion's own forecast can never disagree.
 */
function classifyPromotionPeriod(promo: AppliedPromotionForBilling, date: string): {
  status: PromotionTimelineStatus;
  billingAction: PromotionBenefitAction | null;
  billingValue: number | null;
} {
  const { periods } = timelineCache.get(promo) ?? cachePromotionTimeline(promo);

  for (const p of periods) {
    if (date >= p.startsOn && (p.endsOn == null || date <= p.endsOn)) {
      return { status: p.status, billingAction: p.billingAction, billingValue: p.billingValue };
    }
  }
  // Before the first period (the promotion was applied later than this date)
  // never happens — promotionCoversDate() already excluded it.
  return { status: 'pay_regular', billingAction: null, billingValue: null };
}

function cachePromotionTimeline(promo: AppliedPromotionForBilling) {
  // #635 stage 5: a Promotion has at most one Membership Fee Benefit, so the
  // timeline reads the first (and normally only) entry — the array shape is
  // kept for legacy snapshots, which could carry a second one.
  const membershipFeeBenefit: MembershipFeeBenefit | undefined = promo.membershipFeeBenefits[0];
  const timeline = computePromotionTimeline({
    freeMonths: promo.freeMonths,
    paidMonths: promo.paidMonths,
    payBeforehandMonths: promo.payBeforehandMonths,
    bonusMonths: promo.bonusMonths,
    membershipFeeAction: membershipFeeBenefit?.action ?? undefined,
    membershipFeeValue: membershipFeeBenefit?.value ?? null,
    // #3777: a Duration counted in billing periods is not part of the month timeline — it is
    // resolved against the plan's cadence by `billingPeriodFeeBenefit()` instead.
    membershipFeeEnabled: (membershipFeeBenefit?.enabled ?? false)
      && membershipFeeBenefit?.durationUnit !== 'billing_periods',
    membershipFeeDurationMonths: membershipFeeBenefit?.durationMonths ?? null,
  }, promo.appliedAt);
  timelineCache.set(promo, timeline);
  return timeline;
}

/**
 * Resolves the Membership Fee actually charged on `date`, from the two things
 * that can change it: the applied Promotions and — since #635 stage 8 — the
 * assignment's own Billing & Duration.
 *
 * **The Promotion governs, but the lowest fee wins.** Where a Promotion governs
 * the date (it is inside its own Free/Paid/Bonus timeline, or it applies a
 * Membership Fee Benefit there), it prices the period — the #635 thread's Q2
 * answer — except that since #3960 a period the Plan's own Free or Bonus period
 * waives resolves to €0.00 whatever the Promotion charges (`withPlanWaivers()`),
 * each prepaid period of a Promotion's Pay Beforehand lump checked on its own.
 *
 * Where no Promotion governs the date, the Plan's own Free Period and Bonus
 * Duration waive the fee, exactly as a Promotion's do (§7: "the same semantics
 * as the Promotion configuration"), and since stage 13 so does a **Pre-paid**
 * month — one of the Paid Duration's months that was already paid up front, so
 * the cycle charges nothing further and the line reads "pre-paid" rather than
 * "free" (the two are told apart by the benefit's `period_status`, which is
 * what the simulation labels). Its Paid Duration bills the regular price
 * and produces no benefit line at all — it *is* the regular charge, so the
 * horizon (#629 §6: project until each item has been charged once at its
 * regular price) stops there, unless a Bonus Duration is still ahead of it: a
 * plan that gives two free months after twelve paid ones would otherwise never
 * show them, and a member is entitled to see the free months they were sold.
 *
 * Exported since #635 stage 11: the nightly billing run prices the cycle it is
 * about to charge through this same function, so what is charged cannot drift
 * from what the simulation — and the Member's own My Membership page — shows.
 */
export function resolveMembershipFee(regular: number, date: string, a: MembershipFeeContext): ResolvedCharge {
  return withPersonalFeeBenefit(resolveAgreedMembershipFee(regular, date, a), a.personalFeeBenefit);
}

/** Everything that is bounded in time: the Promotions, then the Plan's own durations. */
function resolveAgreedMembershipFee(regular: number, date: string, a: MembershipFeeContext): ResolvedCharge {
  const fromPromotions = resolvePromotionMembershipFee(regular, date, a);
  // The governing Promotion decided the fee, so its own period is what this
  // cycle's status is — the Plan's Billing & Duration is not consulted at all.
  if (fromPromotions.promotional || fromPromotions.benefits.length > 0) {
    return withPlanWaivers(fromPromotions, date, a);
  }

  const status = classifyPlanDurationPeriod(a.planDuration, a.startsAt, date);
  if (status === 'pay_regular') return { ...fromPromotions, periodStatus: status };
  if (!planDurationWaivesFee(status)) {
    // Inside the Paid Duration: the regular amount either way, so this only
    // decides whether the projection may stop here — it may not while a Bonus
    // Duration behind it still has to be shown.
    return a.planDuration.bonusPeriods > 0
      ? { ...fromPromotions, promotional: true, periodStatus: status }
      : { ...fromPromotions, periodStatus: status };
  }
  if (status === 'prepaid_plan') return resolvePrepaidMembershipFee(regular, date, a, fromPromotions);
  return {
    amount: 0,
    benefits: [{ source: 'membership_plan', name: null, action: 'waive', value: null, period_status: status }],
    promotional: true,
    pending: fromPromotions.pending,
    periodStatus: status,
  };
}

/**
 * #946 — the Pre-paid Duration, which is the one period of a Plan's Billing &
 * Duration that is **paid rather than waived**.
 *
 * "Pre-paid" says the member settles those periods up front, so the whole
 * duration is owed on the first of them (`prepaidPeriodsDueOn()`) and the
 * periods it covers charge nothing further. Before this ticket every prepaid
 * period resolved to 0 with a `waive` benefit, which showed the gym
 * `Waived · €0.00` where it had sold `€210`, and left a prepaid Plan unable to
 * take a first payment at all (`POST /payment-requests` refuses a cycle that
 * owes nothing, so no card was ever stored and the nightly run skipped the
 * assignment for ever).
 *
 * Three properties are the rule here:
 *
 *   - The amount is `regular x periods`, and because
 *     `withPersonalFeeBenefit()` is applied to whatever this returns, a
 *     Personal Membership Fee Benefit discounts every period the lump covers
 *     rather than one of them. An applied Promotion governing the date never
 *     reaches here at all — it decides the fee alone (#635's Q2 answer), so the
 *     prepaid lump is the un-promoted regular fee by construction.
 *   - It carries **no benefit line**: it is a real payment at the regular price
 *     for `periods` periods, and reporting a `waive` is what made the
 *     simulation claim the member pays nothing. The line reports the count
 *     instead (`prepaid_periods`), which is what lets the admin say
 *     "3 periods prepaid" beside it.
 *   - It stays `promotional` in the horizon's sense (#629 §6). The lump is not
 *     this contract's recurring regular charge, so the projection keeps running
 *     until the first ordinary one — otherwise a Plan with a Pre-paid Duration
 *     would stop at its own first event and never show the fee resuming, which
 *     is the ticket's own acceptance criterion.
 *
 * A covered period answers `quantity: 0`, which is `walkStream()`'s existing
 * "this occurrence is not a billing event" (#918): no Membership Fee event is
 * generated for a period the first charge already paid for. It keeps the
 * `waive` benefit and its `prepaid_plan` period status, so every path that
 * prices one date at a time — `priceMembershipFeeOn()`, and through it the
 * nightly run's `waived_billing` branch and My Membership — behaves exactly as
 * it did.
 */
function resolvePrepaidMembershipFee(
  regular: number, date: string, a: MembershipFeeContext, fromPromotions: ResolvedCharge,
): ResolvedCharge {
  const periods = prepaidPeriodsDueOn(a.planDuration, a.startsAt, date);
  if (periods > 0) {
    return {
      amount: round2(regular * periods),
      benefits: [],
      promotional: true,
      pending: fromPromotions.pending,
      periodStatus: 'prepaid_plan',
      prepaidPeriods: periods,
    };
  }
  return {
    amount: 0,
    quantity: 0,
    prepaidCovered: true,
    benefits: [{
      source: 'membership_plan', name: null, action: 'waive', value: null, period_status: 'prepaid_plan',
    }],
    promotional: true,
    pending: fromPromotions.pending,
    periodStatus: 'prepaid_plan',
  };
}

/**
 * #772 — the Personal Membership Fee Benefit, applied **last and always**.
 *
 * The ticket fixes both halves of that. *Last*, because it is applied "on top
 * of the resolved Membership Fee": the Promotions and the Billing & Duration
 * decide what the cycle costs, and this discounts that number. *Always*,
 * because it belongs to the Assigned Plan rather than to any Promotion and
 * "must not expire when a Promotion ends" — so unlike a Promotion's own
 * Membership Fee Benefit there is no window to be inside, and unlike the Plan's
 * Free Period there is nothing for a governing Promotion to outrank. The two
 * stack: a cycle inside a Promotion that halves the fee, on an assignment with
 * a personal 10% off, pays 45% of the regular price.
 *
 * It deliberately does **not** set `promotional`. That flag is the projection's
 * horizon (#629 §6: run until every item has shown one charge at its regular
 * price), and a benefit that never ends would push the horizon to
 * `MAX_SIMULATION_MONTHS` for every discounted assignment. A cycle whose only
 * benefit is the personal one *is* this contract's regular charge.
 */
/**
 * #3506 — the fee on `date` when an applied Promotion governs it (inside its own timeline, or
 * applying its Membership Fee Benefit there), with the Personal Membership Fee Benefit applied
 * last as `resolveMembershipFee()` does; `null` when no Promotion governs the date.
 */
function promotionGovernedFee(
  regular: number, date: string, a: MembershipFeeContext, planContext: MembershipFeeContext = a,
): ResolvedCharge | null {
  const fromPromotions = resolvePromotionMembershipFee(regular, date, a);
  if (!fromPromotions.promotional && fromPromotions.benefits.length === 0) return null;
  return withPersonalFeeBenefit(withPlanWaivers(fromPromotions, date, planContext), a.personalFeeBenefit);
}

/** #3960 — does the Plan's own Billing & Duration waive the fee of the period `date` falls in? */
function planWaivesPeriod(a: MembershipFeeContext, date: string): PlanDurationStatus | null {
  const status = classifyPlanDurationPeriod(a.planDuration, a.startsAt, date);
  return status === 'free_plan' || status === 'bonus_plan' ? status : null;
}

/**
 * #3960 — the lowest applicable Membership Fee, period by period, where a Promotion governs the
 * date (reversing #635's Q2 "prioritize the promotion" for this one case). The Plan's own Free and
 * Bonus periods charge €0.00, which no Promotion price can undercut, so a Promotion-governed period
 * the Plan waives resolves to €0.00 — and inside a Promotion's Pay Beforehand lump each prepaid
 * period is checked on its own date before the lump is summed. Everything else stays the
 * Promotion's: a period the Promotion already prices at nothing, a covered prepaid period, and the
 * Plan's Paid and Pre-paid periods (whose price is the regular fee, never below the Promotion's).
 * The Personal Membership Fee Benefit still stacks on the result (#772).
 */
function withPlanWaivers(resolved: ResolvedCharge, date: string, a: MembershipFeeContext): ResolvedCharge {
  if (resolved.quantity === 0) return resolved;
  if (resolved.prepaidBreakdown) {
    let changed: PlanDurationStatus | null = null;
    const parts = resolved.prepaidBreakdown.map((part) => {
      const waived = part.amount > 0 ? planWaivesPeriod(a, part.on) : null;
      if (!waived) return part;
      changed = changed ?? waived;
      return { ...part, amount: 0, source: 'plan_waiver' as const };
    });
    if (!changed) return resolved;
    return {
      ...resolved,
      amount: round2(parts.reduce((sum, part) => sum + part.amount, 0)),
      prepaidBreakdown: parts,
      benefits: [
        ...resolved.benefits,
        { source: 'membership_plan', name: null, action: 'waive', value: null, period_status: changed },
      ],
    };
  }
  if (resolved.amount <= 0) return resolved;
  const waived = planWaivesPeriod(a, date);
  if (!waived) return resolved;
  return {
    amount: 0,
    benefits: [{ source: 'membership_plan', name: null, action: 'waive', value: null, period_status: waived }],
    promotional: true,
    pending: resolved.pending,
    periodStatus: waived,
  };
}

function withPersonalFeeBenefit(resolved: ResolvedCharge, benefit: PersonalFeeBenefit): ResolvedCharge {
  if (!personalFeeBenefitApplies(benefit)) return resolved;
  const reason: SimulationBenefit = {
    source: 'personal', name: null, action: benefit.action, value: benefit.value, period_status: null,
    code: 'personal_fee_benefit',
  };
  if (benefit.action === 'percentage_discount') {
    return {
      ...resolved,
      amount: applyPersonalFeeBenefit(resolved.amount, benefit),
      ...(resolved.prepaidBreakdown
        ? { prepaidBreakdown: resolved.prepaidBreakdown.map((part) => ({ ...part, amount: applyPersonalFeeBenefit(part.amount, benefit) })) }
        : {}),
      benefits: [...resolved.benefits, reason],
    };
  }
  // #4338 — a fixed amount is per fee period: a pre-paid lump is priced period by period (its
  // breakdown when it has one, else its period count), so the lump is the sum.
  const breakdown = resolved.prepaidBreakdown
    ? resolved.prepaidBreakdown.map((part) => ({ ...part, amount: applyPersonalFeeBenefit(part.amount, benefit) }))
    : null;
  const amount = breakdown
    ? round2(breakdown.reduce((sum, part) => sum + part.amount, 0)
      + applyPersonalFeeBenefit(round2(resolved.amount - resolved.prepaidBreakdown!.reduce((sum, p) => sum + p.amount, 0)), benefit))
    : applyPersonalFeeBenefit(resolved.amount, benefit, resolved.prepaidPeriods ?? 1);
  // A Fixed Discount, Fixed Price or Waive that takes nothing off changes nothing (lowest wins).
  if (round2(amount) >= round2(resolved.amount)) return resolved;
  const replaces = benefit.action === 'waive' || benefit.action === 'fixed_price';
  return {
    ...resolved,
    amount,
    ...(breakdown ? { prepaidBreakdown: breakdown } : {}),
    ...(replaces ? { promotional: false } : {}),
    benefits: replaces ? [reason] : [...resolved.benefits, reason],
  };
}

/**
 * The Promotion half of `resolveMembershipFee`.
 *
 * Free and Bonus promotional periods waive the fee outright; Pay/Prepaid
 * periods apply the Promotion's Membership Fee Benefit — and nothing applies
 * outside the Promotion's own Free/Paid/Bonus timeline, which is what *ends*
 * the benefit (#635 stage 12, the thread's answer (a)). A Promotion configured
 * with no months at all therefore changes no cycle: its timeline is a single
 * open-ended Pay (regular) period, and `effectiveBenefitDurationMonths` (#625)
 * caps the benefit at free + paid + bonus = 0.
 *
 * Since stage 12 this is the *only* implementation of that rule: the Billing
 * Simulation, `priceMembershipFeeOn()` (and through it the nightly run), the
 * Promotion apply/revoke adjustment and the Member's own My Membership page all
 * resolve a date through here, so none of them can answer a different price for
 * the same cycle.
 */
function resolvePromotionMembershipFee(regular: number, date: string, a: MembershipFeeContext): ResolvedCharge {
  const promotions = a.promotions;
  let amount = regular;
  const benefits: SimulationBenefit[] = [];
  // A paid promotional period with no Membership Fee Benefit charges the
  // regular price but is still *inside* the promotion, so it is not the
  // "first regular billing milestone" the horizon stops at (#629 §6).
  let promotional = false;
  // #924 stage 3 — which promotional period the caller is being charged for.
  // The last covering Promotion wins, exactly as the amount above does: the
  // loop folds them in order, so the status reported is the one that decided
  // the number beside it.
  let periodStatus: PromotionTimelineStatus | undefined;
  // #3881 — set when the governing Promotion's Pay Beforehand lump decides this date.
  let prepaid: { periods: number; parts: PrepaidPeriodPart[] } | 'covered' | null = null;

  for (const promo of promotions) {
    if (!promotionCoversDate(promo, date)) continue;
    const { status, billingAction, billingValue } = classifyPromotionPeriod(promo, date);
    if (status !== 'pay_regular') {
      promotional = true;
      periodStatus = status;
    }
    prepaid = null;

    const lump = status === 'prepaid_promotion' ? promotionPrepaidLump(promo, date) : null;
    if (lump) {
      // Each prepaid period at the Membership Fee Benefit its own period carries: the timeline's
      // month-counted one, else a Duration counted in billing periods (#3777).
      const priced = lump.periods.map((p) => {
        if (p.billingAction != null && p.billingAction !== 'no_benefit') {
          return { action: p.billingAction, value: p.billingValue, duration: promotionDuration(promo) };
        }
        // A period's own date, never before the application (the timeline starts on the 1st).
        const on = p.startsOn < promo.appliedAt.slice(0, 10) ? promo.appliedAt.slice(0, 10) : p.startsOn;
        const fee = billingPeriodFeeBenefit(promo, on, status, a);
        return fee ? { action: fee.action, value: fee.value, duration: fee.duration } : null;
      });
      const lead = priced[0];
      if (lump.first) {
        // The first Pay Beforehand period collects every prepaid period up front (#946's rule,
        // one entity over).
        const before = amount;
        const parts: PrepaidPeriodPart[] = priced.map((b, i) => {
          const p = lump.periods[i];
          const on = p.startsOn < promo.appliedAt.slice(0, 10) ? promo.appliedAt.slice(0, 10) : p.startsOn;
          return b
            ? { on, amount: round2(applyPeriodBenefit(before, b.action, b.value)), source: 'promotion' as const }
            : { on, amount: round2(before), source: 'regular' as const };
        });
        amount = round2(parts.reduce((sum, part) => sum + part.amount, 0));
        prepaid = { periods: lump.periods.length, parts };
        if (lead) {
          benefits.push({ source: 'promotion', name: promo.name ?? null, action: lead.action, value: lead.value, period_status: status, ...durationField(lead.duration) });
        }
      } else {
        // A prepaid period the first one already paid for.
        amount = 0;
        prepaid = 'covered';
        benefits.push({ source: 'promotion', name: promo.name ?? null, action: 'waive', value: null, period_status: status, ...durationField(lead?.duration ?? promotionDuration(promo)) });
      }
    } else if (status === 'free_promotion' || status === 'bonus_promotion') {
      amount = 0;
      benefits.push({ source: 'promotion', name: promo.name ?? null, action: 'waive', value: null, period_status: status, ...durationField(promotionDuration(promo)) });
    } else if (billingAction != null && billingAction !== 'no_benefit') {
      amount = applyPeriodBenefit(amount, billingAction, billingValue);
      benefits.push({ source: 'promotion', name: promo.name ?? null, action: billingAction, value: billingValue, period_status: status, ...durationField(promotionDuration(promo)) });
    } else {
      // #3777 — a Duration counted in the plan's billing periods.
      const fee = billingPeriodFeeBenefit(promo, date, status, a);
      if (fee) {
        amount = applyPeriodBenefit(amount, fee.action, fee.value);
        promotional = true;
        periodStatus = fee.periodStatus;
        benefits.push({ source: 'promotion', name: promo.name ?? null, action: fee.action, value: fee.value, period_status: fee.periodStatus, ...durationField(fee.duration) });
      }
    }

    // The Promotion's own Membership Fee Benefit is already part of its
    // timeline (see cachePromotionTimeline), so only the *extra* entries a
    // pre-#635-stage-5 snapshot can carry are applied on top — a legacy
    // Charge Benefit on the membership fee, which applied for as long as the
    // promotion did and stacked with the Period Benefit. Nothing written
    // since stage 5 has more than one entry, so this loop is empty there.
    for (const b of promo.membershipFeeBenefits.slice(1)) {
      if (!b.enabled || b.action == null || b.action === 'no_benefit') continue;
      amount = applyPeriodBenefit(amount, b.action, b.value);
      benefits.push({ source: 'promotion', name: promo.name ?? null, action: b.action, value: b.value, period_status: status, ...durationField(promotionDuration(promo)) });
      promotional = true;
    }
  }

  const pending = promotions.some((p) => date < p.appliedAt && hasPromotionalEffect(p));
  if (prepaid === 'covered') {
    // A prepaid period the first one already paid for: no Membership Fee event (#946's `quantity: 0`).
    return { amount: 0, quantity: 0, prepaidCovered: true, benefits, promotional, pending, periodStatus };
  }
  if (prepaid) {
    return {
      amount: round2(amount), benefits, promotional, pending, periodStatus,
      prepaidPeriods: prepaid.periods, prepaidBreakdown: prepaid.parts,
    };
  }
  return { amount: round2(amount), benefits, promotional, pending, periodStatus };
}

/**
 * #3881 — a Promotion's Pay Beforehand periods, when there is more than one: they are paid up
 * front, so the first of them owes all of them and the rest bill nothing. `first` says whether
 * `date` falls in the first one. `null` for a single prepaid period (it is simply that period's
 * charge, exactly as before) and for a date outside them. A Promotion has no repeating cycle, so
 * the lump is owed once.
 */
function promotionPrepaidLump(
  promo: AppliedPromotionForBilling, date: string,
): { first: boolean; periods: PromotionTimelinePeriod[] } | null {
  const { periods } = timelineCache.get(promo) ?? cachePromotionTimeline(promo);
  const prepaid = promotionPrepaidLumpPeriods(periods);
  if (!prepaid) return null;
  const first = prepaid[0];
  const inFirst = date >= first.startsOn && (first.endsOn == null || date <= first.endsOn);
  return { first: inFirst, periods: prepaid };
}

/**
 * #3777 — a Membership Fee Benefit whose Duration counts the assigned plan's billing periods, on
 * `date` (`membershipFeeBenefitWindow.ts` holds the window rule). It applies in a Pay or Pre-paid
 * period of the Promotion's own timeline and, when the Promotion has no timeline at all, in the
 * periods its Duration covers; never in a Free or Bonus period (already waived) and never after a
 * configured timeline has ended. The window is counted from the later of the application and the
 * contract's real start (`contractStartsAt`, never the first schedule date an aligned stream moved
 * `startsAt` to), on the plan's cadence. A null Duration means the whole timeline, so with no
 * timeline it applies nowhere. `null` when it does not apply on `date`.
 */
function billingPeriodFeeBenefit(
  promo: AppliedPromotionForBilling, date: string, status: PromotionTimelineStatus, a: MembershipFeeContext,
): { action: PromotionBenefitAction; value: number | null; periodStatus: PromotionTimelineStatus; duration: BenefitDuration | null } | null {
  const b = promo.membershipFeeBenefits[0];
  if (!b || b.durationUnit !== 'billing_periods' || !b.enabled || b.action == null || b.action === 'no_benefit') return null;
  if (status === 'free_promotion' || status === 'bonus_promotion') return null;
  const timelineMonths = Math.max(0, Math.trunc(promo.freeMonths) || 0)
    + Math.max(0, Math.trunc(promo.paidMonths) || 0) + Math.max(0, Math.trunc(promo.bonusMonths) || 0);
  if (timelineMonths > 0 && status === 'pay_regular') return null;
  const cadence = a.planDuration.cadence;
  if (b.durationMonths == null) {
    if (timelineMonths === 0) return null;
  } else {
    const contractStart = a.contractStartsAt ?? a.startsAt;
    const start = promo.appliedAt > contractStart ? promo.appliedAt : contractStart;
    if (date < start || date >= membershipFeeBenefitWindowEnd(cadence, start, b.durationMonths)) return null;
  }
  const duration = b.durationMonths != null
    ? benefitDuration(b.durationMonths, cadenceDurationUnit(cadence))
    : promotionDuration(promo);
  return {
    action: b.action,
    value: b.value,
    periodStatus: status === 'pay_regular' ? 'pay_promotion' : status,
    duration,
  };
}

/** #3777 — the `BenefitDuration` unit one period of a plan cadence is, or `null` for one it cannot name. */
function cadenceDurationUnit(cadence: { interval: number; unit: string }): BenefitDurationUnit | null {
  const interval = Number(cadence.interval);
  if (interval === 1 && cadence.unit === 'month') return 'month';
  if (interval === 4 && cadence.unit === 'week') return 'four_weeks';
  if (interval === 1 && cadence.unit === 'week') return 'week';
  if (interval === 1 && cadence.unit === 'year') return 'year';
  return null;
}

/** Does this Promotion change the Membership Fee at all, in any period? */
function hasPromotionalEffect(promo: AppliedPromotionForBilling): boolean {
  return promo.freeMonths + promo.paidMonths + promo.bonusMonths > 0
    || promo.membershipFeeBenefits.length > 0;
}

/* ── Streams ─────────────────────────────────────────────────────────────── */

/**
 * One projected charge: what is owed, why it differs from the regular price,
 * and whether a Promotion still governs it (which is not the same thing — a
 * paid promotional period can charge the regular price).
 */
/** #2970 — the parts of a first charge: a prorated stretch and, on a Membership Fee, N full prepaid periods. */
export interface FeeChargeSplit {
  /** `null` only on the prepayment line `splitPrepaidMembershipFees()` makes of a split fee (#3440). */
  prorated: { days: number; period_days: number; start: string; end: string; amount: number } | null;
  prepaid: { periods: number; start: string; end: string; amount: number } | null;
}

/** #3960 — one prepaid period of a Promotion's Pay Beforehand lump. */
export interface PrepaidPeriodPart {
  /** The date the period is priced on (its start, never before the application). */
  on: string;
  amount: number;
  /** What decided the amount: the Promotion's benefit, the regular price, or the Plan's waiver. */
  source: 'promotion' | 'regular' | 'plan_waiver';
}

/** #3960 stage 2 — consecutive prepaid periods that resolve to the same price for the same reason. */
export interface PrepaidBreakdownGroup {
  source: PrepaidPeriodPart['source'];
  periods: number;
  /** The Membership Fee of each of these periods. */
  amount: number;
}

/**
 * Groups a lump's periods for a surface to explain: in period order, merging neighbours that
 * share a source and a price. The one place the grouping is decided; it prices nothing.
 */
export function groupPrepaidParts(parts: readonly PrepaidPeriodPart[]): PrepaidBreakdownGroup[] {
  const groups: PrepaidBreakdownGroup[] = [];
  for (const part of parts) {
    const amount = round2(part.amount);
    const last = groups[groups.length - 1];
    if (last && last.source === part.source && last.amount === amount) last.periods += 1;
    else groups.push({ source: part.source, periods: 1, amount });
  }
  return groups;
}

export interface ResolvedCharge {
  amount: number;
  benefits: SimulationBenefit[];
  /**
   * The charge is still inside a configured window — an applied Promotion's
   * timeline, or (since #635 stage 8) the assignment's own Billing & Duration —
   * so it is not the "first regular billing milestone" the horizon stops at,
   * whatever amount it carries.
   */
  promotional: boolean;
  /**
   * A Promotion has yet to start affecting this item — it was applied after
   * the item began being billed. Such a charge is at the regular price but is
   * not the "first regular billing milestone": the promotional charges are
   * still ahead of it.
   */
  pending: boolean;
  /**
   * #918 — how many units this occurrence covers, for the one stream whose
   * quantity is not the same every time: a Session Benefit's renewing
   * allowance grants `quantity x renewals in this billing cycle`, which on
   * monthly billing is 5 weeks in one cycle and 4 in the next.
   *
   * Absent on every other stream, which bills the item's own quantity each
   * time. `0` means the cycle contains no renewal at all — `walkStream()`
   * emits no event for it, because an allowance of nothing is not a billing
   * event. #946 is the Membership Fee's own use of that `0`: a prepaid period
   * the first charge already covers generates no billing event.
   */
  quantity?: number;
  /**
   * Which configured period decided this charge — the governing Promotion's
   * (`free_promotion`, `pay_promotion`, …) when one governs the date, else the
   * assignment's own Billing & Duration (`free_plan`, `prepaid_plan`, …).
   *
   * It is reported rather than re-derived because the precedence between the
   * two is this function's alone (#635's Q2 answer: where a Promotion governs
   * the date it decides the fee *alone*). A caller that classified the period
   * itself would label a cycle `free_plan` that the governing Promotion is in
   * fact charging the regular price for — which is exactly how a projection
   * comes to advertise a charge the nightly run does not make. Set on every
   * Membership Fee charge since #924 stage 3; absent on the Product
   * streams, which have no period of their own.
   */
  periodStatus?: PlanDurationStatus | PromotionTimelineStatus;
  /**
   * #2945 — the Membership Fee of a `per_member` plan whose beneficiaries carry their own Direct
   * Discount: one amount per fee unit, whose sum is the line's charge. Absent otherwise.
   */
  unitAmounts?: number[];
  /** #2970 — the first charge's prorated stretch and prepaid lump, per fee (before the units multiply). */
  proratedAmount?: number;
  prepaidAmount?: number;
  /**
   * #946 — how many Pre-paid periods this charge covers, set only on the one
   * Membership Fee charge that collects a Plan's Pre-paid Duration up front.
   * The line reports it so the simulation can say "3 periods prepaid" rather
   * than leaving a ×3 unexplained; `applyLineBenefit()`-style arithmetic it is
   * not, since the amount is already resolved.
   */
  prepaidPeriods?: number;
  /**
   * #3960 — the periods a Promotion's Pay Beforehand lump collects, one per prepaid period in
   * order, each at the Membership Fee its own period resolves to (the Promotion's price, the
   * regular price, or €0 where the Plan's Free / Bonus period waives it). Their sum is `amount`;
   * the aligned first charge prices its prorated stretch from the first and collects the rest.
   * Set only on the charge that collects a Promotion's lump.
   */
  prepaidBreakdown?: PrepaidPeriodPart[];
  /**
   * #3960 stage 2 — the full periods this charge's prepaid part collects, when they are not the
   * whole `prepaidBreakdown`: an aligned first charge prorates the lump's first period and
   * collects the others (or none of them). Absent, the lump is `prepaidBreakdown` itself.
   */
  prepaidLumpParts?: PrepaidPeriodPart[];
  /**
   * #3925 — a Pre-paid period (a Plan's or a Promotion's Pay Beforehand) the first one already
   * collected. Set beside `quantity: 0`; it is not a billing event, and only a display projection
   * that asks for it (`showPrepaidCovered`) draws it, as a €0.00 *Prepaid* line.
   */
  prepaidCovered?: boolean;
}

/**
 * One billable item projected over time. Every item — the Membership Fee and
 * each granted Product alike — is a stream, so the horizon rule (#629
 * §6: run until every item has shown one regular charge) is applied once.
 */
interface Stream {
  cadence: Cadence;
  section: SimulationSection;
  start: string;
  end: string | null;
  /** Amount + explanation for the n-th occurrence (0-based) on `date`. */
  resolve: (date: string, occurrence: number) => ResolvedCharge;
  line: (date: string, resolved: ResolvedCharge) => SimulationLine;
}

/**
 * Index of the first occurrence of `cadence` (counted from `start`) that falls
 * on or after `from`. Bounded so a cadence that fails to advance can't spin.
 */
function occurrenceIndexOf(start: string, from: string, cadence: Cadence): number {
  let cursor = start;
  let index = 0;
  while (cursor < from && index < MAX_OCCURRENCE_SCAN) {
    const next = cadence.advance(cursor);
    if (next <= cursor) break;
    cursor = next;
    index++;
  }
  return index;
}

/**
 * The date `cycles` complete cadence steps after `start` — the span a caller's
 * `minimumCycles` floor asks the projection to cover (#915). Bounded by the
 * same scan cap as `occurrenceIndexOf`, so a cadence that fails to advance
 * returns the last date it reached rather than spinning.
 */
function cyclesFrom(start: string, cycles: number, cadence: Cadence): string {
  let cursor = start;
  for (let i = 0; i < cycles && i < MAX_OCCURRENCE_SCAN; i++) {
    const next = cadence.advance(cursor);
    if (next <= cursor) break;
    cursor = next;
  }
  return cursor;
}

/**
 * #924 stage 4 — the date of the first occurrence of `start`'s own schedule
 * that falls on or after `from`; `start` itself when it is already there, which
 * is every stream of a hypothetical assignment and every stream beginning after
 * the anchor. Composed from the two helpers above rather than scanning again.
 */
function firstOccurrenceFrom(start: string, from: string, cadence: Cadence): string {
  return cyclesFrom(start, occurrenceIndexOf(start, from, cadence), cadence);
}

/** A non-recurring charge: one line, on the assignment's start date. */
interface SingleCharge {
  section: SimulationSection;
  date: string;
  line: SimulationLine;
}

/** #2834 — the assignment's fee units, never below one (a malformed value bills one fee). */
function feeUnits(a: SimulationAssignment): number {
  const n = Math.trunc(Number(a.membershipFeeUnits));
  return Number.isFinite(n) && n > 1 ? n : 1;
}

/**
 * #3726 — the last day of one complete cycle for an assignment that ends after
 * it, counted from where its fee stream counts the Billing & Duration (the
 * first schedule date of a plan joining a running schedule, else `startsAt`);
 * `null` for a contract that does not end. Exported so a simulation can report
 * the very end the engine stopped on.
 */
export function assignmentContractEnd(
  a: Pick<SimulationAssignment, 'startsAt' | 'alignTo' | 'recurringInterval' | 'recurringUnit' | 'planDuration'>,
): string | null {
  return planDurationContractEnd(a.planDuration, assignmentDurationStart(a));
}

/**
 * #3774 — the date an assignment's Billing & Duration is counted from: where the cycle, its
 * period statuses and its end are all measured. `startsAt` for a plan billed from its own start,
 * else `durationCountStart()` over the stretch of the schedule it joins.
 */
export function assignmentDurationStart(
  a: Pick<SimulationAssignment, 'startsAt' | 'alignTo' | 'recurringInterval' | 'recurringUnit' | 'planDuration'>,
): string {
  if (a.recurringInterval == null || a.recurringUnit == null) return a.startsAt.slice(0, 10);
  const stretch = alignedFeeStretch(a.startsAt.slice(0, 10), a.alignTo, a.recurringInterval, a.recurringUnit);
  return durationCountStart(a.startsAt, stretch, { interval: a.recurringInterval, unit: a.recurringUnit }, a.planDuration);
}

/**
 * #3774 — the one rule for where a plan joining its schedule mid-period counts its Billing &
 * Duration from, so the Membership Fee Simulation, the Billing Event Simulation and the
 * persisted obligations measure one cycle with one boundary.
 *
 * - No stretch (billed from its own start, or starting on a schedule date): `startsAt`.
 * - A contract that **ends after its cycle** (#3726), on a plain Monthly cadence, joined before
 *   the 15th (#3024's `PROMOTION_CYCLE_CUTOFF_DAY`): the schedule date on or before the start,
 *   so the enrollment month — the prorated stretch — *is* the first benefit period and the cycle
 *   ends one period earlier.
 * - Otherwise (joined on or after the 15th, another cadence, or a renewing contract, whose
 *   behaviour is unchanged): the first schedule date, #2125 M5c's rule — the stretch takes the
 *   first period's treatment without consuming it.
 */
export function durationCountStart(
  startsAt: string,
  stretch: AlignedFeeStretch | null,
  cadence: { interval: number | string; unit: string } | null,
  duration: PlanDuration,
): string {
  const start = startsAt.slice(0, 10);
  if (!stretch || !cadence) return start;
  if (stretchConsumesFirstPeriod(start, cadence, duration)) {
    return advanceBillingDate(stretch.joinDate, -Number(cadence.interval), cadence.unit as BillingUnit);
  }
  return stretch.joinDate;
}

function stretchConsumesFirstPeriod(
  startsAt: string, cadence: { interval: number | string; unit: string }, duration: PlanDuration,
): boolean {
  if (!duration.endsAfterCycle || duration.repeats) return false;
  if (Number(cadence.interval) !== 1 || cadence.unit !== 'month') return false;
  return promotionCycleShift({ interval: 1, unit: 'month' }, startsAt, true) === 0;
}

/**
 * #3726 — the last day the plan's own streams (its Membership Fee, its included
 * Products and its Session Benefits) bill on: the assignment's own `endsAt`, or
 * — for a contract that ends after one complete cycle — that cycle's last day
 * (`planDurationContractEnd()`), whichever comes first. The cycle is counted
 * from where the fee stream counts the Billing & Duration: the first schedule
 * date for a plan joining a running schedule, else `startsAt`.
 *
 * Additional Periodic Services (ad-hoc recurring Product lines) are their own
 * contracts and keep `endsAt` alone.
 */
function planStreamEnd(a: SimulationAssignment): string | null {
  const contractEnd = assignmentContractEnd(a);
  if (contractEnd == null) return a.endsAt;
  return a.endsAt != null ? minDate(a.endsAt, contractEnd) : contractEnd;
}

/**
 * #2125 stage 8 / M5c — where a plan joins a running schedule mid-period: the first schedule date
 * after its start, and the prorated stretch before it. `null` when the plan starts on a schedule
 * date or has no schedule to join. Exported so the Assigned Plan card's Membership Fee Simulation
 * (#3764) draws the very stretch the fee stream below charges.
 */
export interface AlignedFeeStretch {
  joinDate: string;
  proratedDays: number;
  periodDays: number;
}

export function alignedFeeStretch(
  startsAt: string, alignTo: string | null | undefined, interval: number | string, unit: string,
): AlignedFeeStretch | null {
  if (!alignTo) return null;
  const base = cadenceForBillingPolicy(Number(interval), unit as BillingUnit);
  const joinDate = nextAlignedDate(alignTo, startsAt, base.advance);
  if (!joinDate) return null;
  const p = prorate(1, { interval: Number(interval), unit: unit as BillingUnit }, startsAt, joinDate, { calendarMonth: true });
  return { joinDate, proratedDays: p.proratedDays, periodDays: p.periodDays };
}

/**
 * #3764 — the existing #3024 15th-day rule, applied to the Membership Fee's Promotions: a Monthly
 * plan joined mid-period on or after the 15th gives its prorated stretch the Promotion's first
 * period without consuming it, so the Promotion's months count from the first schedule date. A
 * Promotion whose timeline starts in the joining month is re-anchored on that date for every
 * charge after the stretch. Joined on the 1st-14th the stretch is the first month, as before.
 */
function promotionsPastStretch(
  ctx: MembershipFeeContext, stretch: AlignedFeeStretch, interval: number | string, unit: string,
): AppliedPromotionForBilling[] {
  const shift = promotionCycleShift({ interval: Number(interval), unit: unit as BillingUnit }, ctx.startsAt, true);
  if (shift === 0) return ctx.promotions;
  const joiningMonth = ctx.startsAt.slice(0, 7);
  return ctx.promotions.map((p) => (
    p.appliedAt.slice(0, 7) === joiningMonth && p.appliedAt.slice(0, 10) < stretch.joinDate
      ? { ...p, appliedAt: stretch.joinDate }
      : p
  ));
}

/**
 * The Membership Fee of one occurrence of a plan's fee stream: `resolveMembershipFee()` for a plan
 * billed from its own start, and for a plan joining a schedule mid-period (#2125 M5c) the prorated
 * stretch on occurrence 0 and the schedule's dates after it. The one implementation the engine's
 * fee stream and the Membership Fee Simulation (#3764) both price with.
 */
export function makeAlignedFeeResolver(
  regular: number, ctx: MembershipFeeContext, stretch: AlignedFeeStretch | null,
  cadence: { interval: number | string; unit: string } | null,
): (date: string, occurrence: number) => ResolvedCharge {
  if (!stretch || !cadence) return (date) => resolveMembershipFee(regular, date, ctx);
  const { joinDate } = stretch;
  // #3774 — a non-renewing Monthly plan joined before the 15th: the stretch is the first
  // benefit period itself, so every occurrence is classified from the period it falls in and the
  // stretch is that period, prorated.
  const countStart = durationCountStart(ctx.startsAt, stretch, cadence, ctx.planDuration);
  if (countStart < joinDate) {
    const counted = { ...ctx, startsAt: countStart, contractStartsAt: ctx.contractStartsAt ?? ctx.startsAt };
    return (date, occurrence) => {
      if (occurrence !== 0) return resolveMembershipFee(regular, date, counted);
      const own = promotionGovernedFee(regular, ctx.startsAt, ctx, counted);
      const first = resolveMembershipFee(regular, ctx.startsAt, counted);
      const periods = first.prepaidPeriods ?? 0;
      // #3960 — a Promotion's Pay Beforehand lump is priced period by period: the stretch is its
      // first period, prorated, and the others are collected at their own prices.
      const parts = first.prepaidBreakdown;
      // #3881 — a Promotion's Pay Beforehand lump is priced per period here too.
      const perPeriod = parts
        ? parts[0].amount
        : own ? own.amount / Math.max(1, own.prepaidPeriods ?? 1) : (periods > 0 ? first.amount / periods : first.amount);
      const amount = round2(perPeriod * stretch.proratedDays / stretch.periodDays);
      // A Pre-paid Duration starting with the enrollment month: the stretch is its first period,
      // prorated, and the rest of the lump is collected with it.
      const lump = parts
        ? round2(parts.slice(1).reduce((sum, part) => sum + part.amount, 0))
        : periods > 0 ? round2(perPeriod * (periods - 1)) : 0;
      const basis = own ? { ...own, prepaidPeriods: first.prepaidPeriods } : first;
      return {
        ...basis, amount: round2(amount + lump), proratedAmount: amount, prepaidAmount: lump,
        ...(parts ? { prepaidLumpParts: parts.slice(1) } : {}),
      };
    };
  }
  // #2125 M5c (Oscar, 2026-11-11) — an aligned plan's Billing & Duration is counted from its first
  // schedule date, never from the prorated stretch before it: the stretch does not consume a free,
  // pre-paid, paid or bonus period. Its first charge is the stretch, prorated by actual days at the
  // price of the period it leads into, **plus** the whole Pre-paid Duration when that period starts
  // one — so the first schedule date, already paid up front, then bills nothing.
  const durationContext = { ...ctx, startsAt: joinDate, contractStartsAt: ctx.contractStartsAt ?? ctx.startsAt };
  // #3764 — and on or after the 15th, neither does it consume a Promotion month.
  const laterContext = { ...durationContext, promotions: promotionsPastStretch(ctx, stretch, cadence.interval, cadence.unit) };
  return (date, occurrence) => {
    if (occurrence !== 0) {
      const resolved = resolveMembershipFee(regular, date, laterContext);
      // The first schedule date's Pre-paid lump was collected with the prorated stretch.
      // (#3881: a Promotion's own Pay Beforehand lump on that date was not — the stretch took one
      // period's price — so it is still charged.)
      if (date === joinDate && (resolved.prepaidPeriods ?? 0) > 0 && resolved.periodStatus !== 'prepaid_promotion') {
        return {
          amount: 0, quantity: 0, prepaidCovered: true, promotional: true, pending: resolved.pending, periodStatus: 'prepaid_plan',
          benefits: [{ source: 'membership_plan', name: null, action: 'waive', value: null, period_status: 'prepaid_plan' }],
        };
      }
      return resolved;
    }
    const lead = resolveMembershipFee(regular, joinDate, durationContext);
    const periods = lead.prepaidPeriods ?? 0;
    const lump = periods > 0 ? lead.amount : 0;
    // #3506 — a Promotion's timeline is its own (anchored on its application, never on the
    // schedule), so where it governs the stretch's own dates it prices the stretch: otherwise a
    // Promotion whose discounted month is the one the plan joins in was never applied at all. The
    // Plan's Billing & Duration still counts from the first schedule date, and its Pre-paid lump
    // is still the lead period's.
    const own = promotionGovernedFee(regular, ctx.startsAt, ctx, durationContext);
    const ownPrepaid = own?.periodStatus === 'prepaid_promotion' ? own.prepaidPeriods ?? 0 : 0;
    // #3960 — each prepaid period at its own resolved price, never their average.
    const ownParts = ownPrepaid > 0 ? own?.prepaidBreakdown : undefined;
    const perPeriod = ownParts
      ? ownParts[0].amount
      : own ? own.amount / Math.max(1, ownPrepaid) : (periods > 0 ? lead.amount / periods : lead.amount);
    const amount = round2(perPeriod * stretch.proratedDays / stretch.periodDays);
    // #3881 — the stretch is the first of a Promotion's Pay Beforehand periods: when the schedule
    // date after it is already a covered prepaid period, the stretch collects the rest up front.
    let promoLump = 0;
    let promoPrepaid: number | undefined;
    // #3960 stage 2 — the full periods the stretch collects up front, for the line's explanation.
    let lumpParts: PrepaidPeriodPart[] = [];
    if (ownPrepaid > 1) {
      const atJoin = resolveMembershipFee(regular, joinDate, laterContext);
      if (atJoin.quantity === 0 && atJoin.periodStatus === 'prepaid_promotion') {
        promoLump = ownParts
          ? round2(ownParts.slice(1).reduce((sum, part) => sum + part.amount, 0))
          : round2(perPeriod * (ownPrepaid - 1));
        promoPrepaid = ownPrepaid - 1;
        lumpParts = ownParts ? ownParts.slice(1) : [];
      }
    }
    const basis = own ? { ...own, prepaidPeriods: lead.prepaidPeriods ?? promoPrepaid } : lead;
    return {
      ...basis, amount: round2(amount + lump + promoLump), proratedAmount: amount, prepaidAmount: round2(lump + promoLump),
      // The Plan's own Pre-paid lump (`lead`) has no per-period breakdown: it is N × the regular fee.
      ...(ownParts ? { prepaidLumpParts: lump > 0 ? [] : lumpParts } : {}),
    };
  };
}

function buildMembershipFeeStream(a: SimulationAssignment): Stream | null {
  if (a.membershipFeePrice == null || a.recurringInterval == null || a.recurringUnit == null) return null;
  const regular = round2(a.membershipFeePrice);
  const base = cadenceForBillingPolicy(a.recurringInterval, a.recurringUnit);
  // #2125 stage 8 — a plan joining a running schedule: prorated first stretch, then the schedule's dates.
  const stretch = alignedFeeStretch(a.startsAt, a.alignTo, a.recurringInterval, a.recurringUnit);
  const joinDate = stretch?.joinDate ?? null;
  const proration = stretch;
  const cadence: Cadence = joinDate
    ? { ...base, advance: (d) => (d === a.startsAt ? joinDate : base.advance(d)) }
    : base;
  // #2945 — each fee unit's own benefit, when a beneficiary's fee carries a Direct Discount of its
  // own; `null` keeps the pre-#2945 path (one fee priced, then multiplied by the units).
  const unitBenefits = feeUnitBenefits(a.personalFeeBenefit, a.membershipFeeMemberDiscounts, feeUnits(a));
  const feeCadence = { interval: a.recurringInterval, unit: a.recurringUnit };
  const resolveFor = (ctx: SimulationAssignment) => makeAlignedFeeResolver(regular, ctx, stretch, feeCadence);
  const resolveOne = resolveFor(a);
  const resolveUnits = unitBenefits?.map((b) => resolveFor({ ...a, personalFeeBenefit: b })) ?? null;
  return {
    cadence,
    section: cadence.section,
    start: a.startsAt,
    end: planStreamEnd(a),
    resolve: (date, occurrence) => {
      if (!resolveUnits) return resolveOne(date, occurrence);
      // #2945 — every unit priced with its own benefit; the line charges their sum. The first
      // unit's resolution stands for the cycle (period, horizon, pre-paid), which the units share:
      // they differ only by the personal benefit, applied last.
      const units = resolveUnits.map((r) => r(date, occurrence));
      const seen = new Set<string>();
      const benefits = units.flatMap((u) => u.benefits).filter((b) => {
        const key = JSON.stringify(b);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
      const sum = (pick: (u: ResolvedCharge) => number | undefined) =>
        units.some((u) => pick(u) != null) ? round2(units.reduce((n, u) => n + (pick(u) ?? 0), 0)) : undefined;
      return {
        ...units[0], benefits, unitAmounts: units.map((u) => u.amount),
        proratedAmount: sum((u) => u.proratedAmount), prepaidAmount: sum((u) => u.prepaidAmount),
      };
    },
    line: (date, resolved) => {
      // #946 — one Membership Fee charge covers more than one period exactly
      // once: when it collects the Plan's Pre-paid Duration up front. The
      // regular price of *that* event is the fee times the periods it pays
      // for, so the line reads "Regular price · €210.00" rather than a €210
      // charge against a €70 regular price.
      const periods = resolved.prepaidPeriods ?? 1;
      // #2834 — a `per_member` plan owes one fee per beneficiary: the cycle's fee, priced once by
      // `resolveMembershipFee()`, times the units. The one place the fee is multiplied.
      const units = feeUnits(a);
      const prepaid = resolved.prepaidPeriods != null && resolved.prepaidPeriods > 0;
      return {
        kind: 'membership_fee',
        source: 'plan',
        label: a.planName ?? 'Membership Fee',
        user_membership_id: a.userMembershipId,
        plan_name: a.planName,
        product_id: null,
        // #2883 — the quantity is the number of fees (one per family, or one per beneficiary of a
        // `per_member` plan), never the Pre-paid periods: those are `prepaid_periods`, so a family
        // fee covering two months reads as one fee of €140 for two months, not as two of €70.
        quantity: units,
        unit_price: round2(regular * periods),
        regular_price: round2(regular * periods * units),
        benefits: resolved.benefits,
        actual_charge: resolved.unitAmounts
          ? round2(resolved.unitAmounts.reduce((sum, n) => sum + n, 0))
          : round2(resolved.amount * units),
        price_may_change: date >= advanceBillingDate(a.startsAt, 1, 'year'),
        prepaid_periods: resolved.prepaidPeriods ?? null,
        prepaid_breakdown: prepaidBreakdownOf(resolved),
        ...(resolved.prepaidCovered ? { prepaid_covered: true } : {}),
        prepaid_cadence: prepaid ? { interval: a.recurringInterval as number, unit: a.recurringUnit as string } : null,
        proration: proration && date === a.startsAt
          ? { prorated_days: proration.proratedDays, period_days: proration.periodDays } : null,
        fee_split: proration && joinDate && date === a.startsAt && resolved.proratedAmount != null
          ? feeChargeSplit(a, base.advance, proration, joinDate, resolved, units) : null,
      };
    },
  };
}

/**
 * #3960 stage 2 — the prepaid periods a Membership Fee line explains, or `null`. Fee units priced
 * differently (#2945's per-member Direct Discount) have no one per-period price to state, so such
 * a line reports none rather than the first unit's.
 */
export function prepaidBreakdownOf(resolved: ResolvedCharge): PrepaidBreakdownGroup[] | null {
  const parts = resolved.prepaidLumpParts ?? resolved.prepaidBreakdown;
  if (!parts || parts.length === 0) return null;
  if (resolved.unitAmounts && resolved.unitAmounts.some((n) => n !== resolved.unitAmounts![0])) return null;
  return groupPrepaidParts(parts);
}

/**
 * #2970 — the first charge's two parts, from the engine's own resolution. The prorated stretch runs
 * from the start date to the day before the first aligned billing date; the Pre-paid Duration is N
 * **full** periods beginning on that date, so the two never cover the same day.
 */
function feeChargeSplit(
  a: SimulationAssignment, advance: (d: string) => string, proration: { proratedDays: number; periodDays: number },
  joinDate: string, resolved: ResolvedCharge, units: number,
): FeeChargeSplit {
  const periods = resolved.prepaidPeriods ?? 0;
  let prepaidEnd = joinDate;
  for (let i = 0; i < periods; i++) prepaidEnd = advance(prepaidEnd);
  const prorated = round2((resolved.proratedAmount ?? 0) * (resolved.unitAmounts ? 1 : units));
  const lump = round2((resolved.prepaidAmount ?? 0) * (resolved.unitAmounts ? 1 : units));
  return {
    prorated: {
      days: proration.proratedDays, period_days: proration.periodDays,
      start: a.startsAt, end: dayBefore(joinDate), amount: prorated,
    },
    prepaid: periods > 0 ? { periods, start: joinDate, end: dayBefore(prepaidEnd), amount: lump } : null,
  };
}

/** #4916 — a recurring Product's prorated first charge, in the fee's own shape: its dates, days and amount. */
function productChargeSplit(
  start: string, joinDate: string, proration: { proratedDays: number; periodDays: number }, amount: number,
): FeeChargeSplit {
  return {
    prorated: {
      days: proration.proratedDays, period_days: proration.periodDays, start, end: dayBefore(joinDate), amount,
    },
    prepaid: null,
  };
}

/* ── Billable Products ─────────────────────────────────────────────── */

/** One Promotion grant, kept with the Promotion that granted it. */
interface GrantCoverage {
  promo: SimulationPromotion;
  grant: SimulationGrant;
}

/**
 * One Product the assignment bills, with every Promotion grant that
 * covers it. Merging on `productId` is what keeps a Plan's Period Benefit
 * and a Promotion granting the same item one charge — the Promotion covers
 * periods of it rather than adding a second locker.
 */
interface BillableItem {
  productId: number;
  name: string;
  category: ProductBenefitCategory;
  billingFrequency: ProductFrequency | null;
  unitPrice: number;
  /** Units billed each occurrence (Period Benefit) or once (one-off/session). */
  quantity: number;
  /**
   * #918 — the Session Benefit's renewal Frequency, when the Plan configured
   * one. A renewing frequency turns this item into a stream at the
   * assignment's own billing cadence (`buildSessionAllowanceStream`); `null`
   * and `once` keep the single charge on the start date.
   */
  sessionFrequency: SessionBenefitFrequency | null;
  /**
   * #896 — the item's own treatment: the Plan benefit's `(action, value)` pair
   * when the Plan carries it, and the neutral default for an item that exists
   * only because a Promotion granted it (there is no Plan row to configure one
   * on — the grant's own pair is what prices those units).
   */
  benefit: ProductBenefit;
  /** #2490 stage 3 / #4338 — the Plan line's Direct Adjustment; `null` for none and for a Promotion-only item. */
  directAdjustment: DirectAdjustment | null;
  coverage: GrantCoverage[];
  /**
   * #2657 stage 3 — an Individual Product held as one line per member: the member,
   * the offset of the line's slice in the grant pool (`unitOffset`) and the pool's
   * size (`productQuantity`). Since #3752 a member's line is a pool of its own (a
   * Promotion applied to the Plan grants its units to every covered member): offset 0
   * and its own quantity. Only unsplit lines of one Product still share one pool.
   */
  assignedMemberId: number | null;
  unitOffset: number;
  productQuantity: number;
  /** #3629 stage 3 — the member already holds this One per Member Product: the line costs 0. */
  alreadyOwned: boolean;
}

/**
 * The Plan's own benefits plus everything the applied Promotions grant, keyed
 * by Product.
 *
 * An item the Plan does not carry behaves exactly as it did before #635 stage
 * 3: quantity 1 for a periodical grant (the grant covers periods, it does not
 * say how many lockers) and the granted quantity for a one-off/session grant,
 * charged at 0 for as long as the grant covers it.
 */
function collectBillableItems(a: SimulationAssignment): BillableItem[] {
  const byCharge = new Map<string, BillableItem>();
  // A snapshotted grant whose Product has since been deleted carries no
  // id (0). Those never merge with each other — two forgotten items are still
  // two items — so each takes a key of its own.
  let orphan = 0;
  const keyOf = (productId: number) => (productId > 0 ? `item:${productId}` : `orphan:${orphan++}`);

  // #2657 stage 3: the lines of one Product (one per member for an Individual Product).
  const lineItems = new Map<number, BillableItem[]>();
  for (const benefit of a.planBenefits) {
    const quantity = Math.max(1, Math.trunc(benefit.quantity) || 1);
    const memberId = benefit.assignedMemberId ?? null;
    const siblings = benefit.productId > 0 ? (lineItems.get(benefit.productId) ?? []) : [];
    const item: BillableItem = {
      productId: benefit.productId,
      name: benefit.name,
      category: benefit.category,
      billingFrequency: benefit.billingFrequency,
      unitPrice: benefit.unitPrice,
      quantity,
      // #918: only a Session Benefit carries one; the other two sections are
      // `null` whatever their row holds.
      sessionFrequency: benefit.category === 'session' ? benefit.sessionFrequency : null,
      benefit: benefit.benefit,
      directAdjustment: planLineAdjustment(benefit),
      coverage: [],
      assignedMemberId: memberId,
      // #3752: a member's line is an Individual Product's (#3750 splits nothing else), and a
      // Promotion applied to the Plan grants its units to every covered member: the line draws
      // on a pool of its own from offset 0. Unsplit lines of one Product still share one pool.
      unitOffset: memberId != null ? 0 : siblings.reduce((sum, i) => sum + i.quantity, 0),
      productQuantity: quantity,
      alreadyOwned: memberId != null && benefit.alreadyOwned === true,
    };
    const key = benefit.productId > 0 ? `item:${benefit.productId}${memberId != null ? `:m${memberId}` : ''}` : keyOf(0);
    byCharge.set(key, item);
    if (benefit.productId > 0) {
      siblings.push(item);
      lineItems.set(benefit.productId, siblings);
    }
  }
  for (const items of lineItems.values()) {
    // #3752: a member's line keeps its own quantity as its pool's size (above).
    const pooled = items.filter((i) => i.assignedMemberId == null);
    const total = pooled.reduce((sum, i) => sum + i.quantity, 0);
    for (const i of pooled) i.productQuantity = total;
  }

  // #1923 — a periodical grant for a Product the member already holds as an
  // Additional Periodic Service prices that service's own stream
  // (`buildServiceStream`); giving it a stream of its own as well billed the
  // Product twice, on alternating dates once the two cadences drifted.
  for (const promo of a.promotions) {
    for (const grant of promo.grants) {
      const existing = grant.productId > 0 ? lineItems.get(grant.productId) : undefined;
      // #2374 — and a Product Promotion never bills a Product the member does not
      // hold: it discounts the lines they have, so a grant for another Product
      // (an optional one, or one not yet added) is not a charge of its own.
      if (promo.productTarget && grant.category === 'periodical' && grant.productId > 0 && !existing) continue;
      if (existing) {
        // Every line of the Product is covered: a periodical grant covers periods of each,
        // and a one-off/session grant's units are sliced across unsplit lines by `unitOffset`
        // while each member line of an Individual Product takes the grant whole (#3752).
        for (const item of existing) item.coverage.push({ promo, grant });
        continue;
      }
      const quantity = grant.category === 'periodical' ? 1 : Math.max(1, Math.trunc(grant.quantity) || 1);
      const item: BillableItem = {
        productId: grant.productId,
        name: grant.name,
        category: grant.category,
        billingFrequency: grant.billingFrequency,
        unitPrice: grant.unitPrice,
        quantity,
        // #918 is a Membership Plan field: a Promotion's session grant has no
        // renewal Frequency of its own, so an item that exists only because a
        // Promotion granted it keeps the single charge it has always been.
        sessionFrequency: null,
        // The item is the Promotion's alone — no Plan row configures it, so the
        // line prices at the catalogue price and the grant's own pair is what
        // changes it for the units/periods it covers.
        benefit: NO_PRODUCT_BENEFIT,
        directAdjustment: null,
        coverage: [{ promo, grant }],
        assignedMemberId: null,
        unitOffset: 0,
        productQuantity: quantity,
        alreadyOwned: false,
      };
      byCharge.set(keyOf(grant.productId), item);
      if (grant.productId > 0) lineItems.set(grant.productId, [item]);
    }
  }

  return [...byCharge.values()];
}

/**
 * A recurring line's charge on one occurrence: the grants whose periods cover
 * it fold over `base`, in order, and a grant whose first covered period is
 * still ahead leaves the occurrence `pending`. Shared by an item (a Plan
 * benefit or a Promotion-only grant) and by an Additional Periodic Service a
 * Product Promotion covers (#1923), so both price a covered period one way.
 */
function resolveCoveredCharge(
  coverage: Array<GrantCoverage & { firstCovered: number }>,
  base: number,
  baseBenefits: SimulationBenefit[],
  date: string,
  occurrence: number,
): { amount: number; benefits: SimulationBenefit[]; promotional: boolean; pending: boolean } {
  const covering = coverage.filter((c) => occurrence >= c.firstCovered
    && occurrence < c.firstCovered + c.grant.quantity
    && promotionCoversDate(c.promo, date));
  let amount = base;
  const benefits = [...baseBenefits];
  let promotional = false;
  for (const c of covering) {
    const { action, value } = c.grant.benefit;
    // A grant covering the period with no treatment configured charges the
    // normal price and explains nothing — and, deliberately, does not make
    // the occurrence promotional: the projection's horizon asks whether a
    // charge differs from the regular one, and this one does not.
    if (action === 'no_benefit') continue;
    // #4200 stage 3 — the member keeps the better offer: a grant that would price the period
    // above what it already costs (a Fixed Price over a line the plan waives) is not applied,
    // so the plan's own treatment stands and the Promotion explains nothing here.
    const candidate = applyPeriodBenefit(amount, action, value);
    if (candidate > amount) continue;
    amount = candidate;
    benefits.push({ source: 'promotion', name: c.promo.name, action, value, period_status: null, ...durationField(grantDuration(c.grant)) });
    promotional = true;
  }
  if (promotional) return { amount, benefits, promotional, pending: false };
  const pending = coverage.some((c) => occurrence < c.firstCovered
    && (c.promo.revokedAt == null || date <= c.promo.revokedAt));
  return { amount, benefits, promotional: false, pending };
}

/**
 * A recurring Product: billed at its own `billing_frequency` from the
 * assignment's start date, priced by the Plan's own treatment of the line, and
 * by a covering Promotion grant's treatment for the periods that grant covers
 * (#629 thread Q3, #635 §14, #896 §11).
 *
 * Until #896 stage 3 a covered period was free and an uncovered one cost the
 * full line. Both are now the `no_benefit`/`waive` cases of one rule:
 *
 *   line   = unit x quantity                      (`regular_price`, unchanged)
 *   base   = the Plan's own pair applied to it    (`no_benefit` for every row
 *                                                  written before migration 203)
 *   charge = each covering grant's pair applied to `base`, in turn
 *
 * The grants fold rather than replace, because two Promotions may cover the
 * same period and the member is entitled to both; folding a `waive` over
 * anything still gives 0, which is why every existing configuration keeps its
 * price to the cent.
 */
/** #2657 stage 3 — the member a line held per member is for, as the line reports it. */
const memberOf = (item: BillableItem): { assigned_member_id?: number; already_owned?: true } => ({
  ...(item.assignedMemberId != null ? { assigned_member_id: item.assignedMemberId } : {}),
  ...(item.alreadyOwned ? { already_owned: true as const } : {}),
});

/**
 * #3629 stage 3 — a member's line of a One per Member Product that member already holds: whatever
 * its treatment, grants and Direct Discount came to, the line charges 0, explained as the Plan's
 * own waive (the line keeps its quantity, so the units stay visible). Never promotional: it is
 * this contract's regular charge for that member.
 */
function withAlreadyOwned<T extends { amount: number; benefits: SimulationBenefit[] }>(resolved: T, item: BillableItem): T {
  if (!item.alreadyOwned) return resolved;
  return {
    ...resolved,
    amount: 0,
    benefits: [...resolved.benefits, {
      source: 'membership_plan', name: null, action: 'waive', value: null, period_status: null, code: 'already_owned',
    }],
  };
}

function isYearlyCadence(c: { interval: number | string; unit: string } | null): boolean {
  return c != null && Number(c.interval) === 1 && c.unit === 'year';
}

function buildItemStream(a: SimulationAssignment, item: BillableItem): Stream | null {
  const base = item.billingFrequency ? cadenceForProduct(item.billingFrequency) : null;
  if (!base) return null;
  // #2964 — an included Product billed on the plan's own cadence bills on the plan's schedule: a
  // plan joining the billing calendar mid-period charges it a prorated first stretch beside the
  // fee's, then on the calendar's dates. Same join date and proration as `buildMembershipFeeStream()`.
  const itemCadence = cadenceForFrequency(item.billingFrequency);
  const onPlanCadence = itemCadence != null && a.recurringInterval != null && a.recurringUnit != null
    && Number(itemCadence.interval) === Number(a.recurringInterval) && itemCadence.unit === a.recurringUnit;
  // #3046 — a yearly Product keeps its own contract anniversary: charged in full on its start date, never prorated.
  // #3075 — a Product on another cadence than the plan's (a 4-weekly line of a monthly plan) bills on
  // its own cadence's calendar grid (the 1st of the month, the 28-day grid), never on the start
  // date's anniversary: a prorated first stretch to the next grid date, then the grid.
  const itemAnchor = a.alignTo && itemCadence && !onPlanCadence && calendarGridOf(itemCadence) != null
    ? calendarAnchorOnOrBefore(itemCadence, a.startsAt) : a.alignTo;
  const joinDate = itemAnchor && !isYearlyCadence(itemCadence) && (onPlanCadence || itemAnchor !== a.alignTo)
    ? nextAlignedDate(itemAnchor, a.startsAt, base.advance) : null;
  // #3280 — a monthly stretch divides by the actual length of its own start month, as #3279 does.
  const proration = joinDate && itemCadence ? prorate(1, itemCadence, a.startsAt, joinDate, { calendarMonth: true }) : null;
  const cadence: Cadence = joinDate
    ? { ...base, advance: (d) => (d === a.startsAt ? joinDate : base.advance(d)) }
    : base;
  const unit = round2(item.unitPrice);
  const regular = round2(unit * item.quantity);
  // The Plan's own treatment of the line. It applies to every occurrence for
  // the life of the assignment, so — exactly like the Personal Membership Fee
  // Benefit (#772) — it never sets `promotional`: a discount that never ends
  // *is* this contract's regular charge, and treating it as promotional would
  // push the horizon to the safety cap for every discounted item.
  const lineBase = applyLineBenefit(unit, item.quantity, item.benefit);
  // #3024 — a Monthly line joined on or after the 15th: the stretch takes the promotion without
  // consuming a cycle.
  const cycleShift = itemCadence ? promotionCycleShift(itemCadence, a.startsAt, proration != null) : 0;
  const planBenefitLines: SimulationBenefit[] = item.benefit.action === 'no_benefit' ? [] : [{
    source: 'membership_plan', name: null,
    action: item.benefit.action, value: item.benefit.value, period_status: null,
  }];
  // The item is billed from the assignment's start date, but a grant only
  // starts covering periods once its Promotion was applied — which can be
  // later. Counting the granted periods from the first *covered* occurrence
  // keeps a Promotion applied mid-assignment worth its full quantity.
  const coverage = item.coverage.map((c) => ({
    ...c,
    firstCovered: occurrenceIndexOf(a.startsAt, c.promo.appliedAt, cadence),
  }));
  return {
    cadence,
    section: cadence.section,
    start: a.startsAt,
    end: planStreamEnd(a),
    resolve: (date, occurrence) => {
      const resolved = withAlreadyOwned(withLineDirectAdjustment(
        resolveCoveredCharge(coverage, lineBase, planBenefitLines, date, occurrence > 0 ? occurrence - cycleShift : occurrence),
        item.directAdjustment, item.quantity), item);
      if (!proration || occurrence !== 0) return resolved;
      return { ...resolved, amount: round2(resolved.amount * proration.proratedDays / proration.periodDays) };
    },
    line: (date, resolved) => ({
      kind: 'product',
      source: 'plan',
      label: item.name,
      user_membership_id: a.userMembershipId,
      plan_name: a.planName,
      product_id: item.productId > 0 ? item.productId : null,
      quantity: item.quantity,
      unit_price: unit,
      regular_price: regular,
      benefits: resolved.benefits,
      actual_charge: resolved.amount,
      price_may_change: date >= advanceBillingDate(a.startsAt, 1, 'year'),
      prepaid_periods: null,
      ...(proration && joinDate && date === a.startsAt ? {
        proration: { prorated_days: proration.proratedDays, period_days: proration.periodDays },
        fee_split: productChargeSplit(a.startsAt, joinDate, proration, resolved.amount),
      } : {}),
      ...memberOf(item),
    }),
  };
}

/**
 * #631 — an Additional Periodic Service.
 *
 * Billed at the Product's own cadence and price, from the later of the
 * assignment's start and the service's effective start date (#631 §5: a
 * service added after the plan started bills from its actual effective date),
 * and until the earlier of the assignment's end and the service's effective
 * removal date (#631 §3: removal affects future billing only — charges before
 * `endsOn` still stand).
 *
 * No Promotion resolution: these are additional services, never Promotion
 * benefits (#631 §7), so every occurrence is charged at the regular price and
 * carries no benefit explanation.
 */
/**
 * #4881 stage 3 — the day a version's own recurring lines end by its plans' end dates: the latest of them,
 * `null` (open-ended) while any plan is open-ended or there is none.
 */
export function versionLinesEndAt(planEnds: ReadonlyArray<string | null>): string | null {
  if (planEnds.length === 0 || planEnds.some((e) => e == null)) return null;
  return (planEnds as string[]).reduce(maxDate);
}

function buildServiceStream(a: SimulationAssignment, service: SimulationService): Stream | null {
  const base = service.billingFrequency ? cadenceForProduct(service.billingFrequency) : null;
  if (!base) return null;

  // #3167: an ad-hoc recurring Product is its own line, independent of the Membership Plan, so it
  // bills from its own start date even when the plan starts later; only a line with no date of its
  // own follows the plan's.
  const start = service.startsOn || a.startsAt;
  // #4881 stage 3: a line of a version holding several plans ends with the version, not with the plan
  // whose assignment it is listed on.
  const contractEnd = a.servicesEndAt !== undefined ? a.servicesEndAt : a.endsAt;
  const end = contractEnd != null && service.endsOn != null
    ? minDate(contractEnd, service.endsOn)
    : (contractEnd ?? service.endsOn);
  if (end != null && end < start) return null;

  // #1867 stage 4 — a line starting between two dates of its schedule bills a
  // prorated first stretch on its start date and then follows the schedule.
  const scheduleCadence = cadenceForFrequency(service.billingFrequency);
  // #3046 — a yearly Product keeps its own contract anniversary: charged in full, never prorated.
  const joinDate = service.alignTo && scheduleCadence && !isYearlyCadence(scheduleCadence)
    ? nextAlignedDate(rewindAnchor(service.alignTo, start, scheduleCadence), start, base.advance)
    : null;
  // #3279 — a monthly Product's first stretch is prorated over its own start month's actual length.
  const proration = joinDate && scheduleCadence
    ? prorate(1, scheduleCadence, start, joinDate, { calendarMonth: true }) : null;
  const cadence: Cadence = joinDate
    ? { ...base, advance: (d) => (d === start ? joinDate : base.advance(d)) }
    : base;

  // #3024 — see `buildItemStream`.
  const cycleShift = scheduleCadence ? promotionCycleShift(scheduleCadence, start, proration != null) : 0;
  const quantity = Math.max(1, Math.trunc(service.quantity) || 1);
  const unit = round2(service.unitPrice);
  // What the line is charged from: the unit price the direct discount was frozen on (#1521).
  const charged = round2(unit * quantity);
  // #3360 — the line's regular price is its **list** price: a direct discount frozen on the unit
  // price is stated as a reason of its own rather than hidden in the price before discounts. The
  // charge is still computed from the frozen unit price, so no amount moves.
  const direct = service.directDiscountPercent != null && service.directDiscountPercent > 0
    && service.listUnitPrice != null && service.listUnitPrice > 0 ? Number(service.directDiscountPercent) : null;
  const listUnit = direct != null ? round2(Number(service.listUnitPrice)) : unit;
  const regular = round2(listUnit * quantity);
  const directBenefits: SimulationBenefit[] = direct != null ? [{
    source: 'personal', name: null, action: 'percentage_discount', value: direct, period_status: null,
    code: 'direct_discount',
  }] : [];
  // #1923 — a Product Promotion's periodical grant for this Product covers the
  // service's own periods, counted from the first one on or after the day the
  // Promotion was applied.
  const coverage = a.promotions.filter((promo) => promo.productTarget).flatMap((promo) => promo.grants
    .filter((grant) => grant.category === 'periodical' && grant.productId === service.productId)
    .map((grant) => ({ promo, grant, firstCovered: occurrenceIndexOf(start, promo.appliedAt, base) })));
  return {
    cadence,
    section: cadence.section,
    start,
    end,
    resolve: (date, occurrence) => {
      const covered = resolveCoveredCharge(coverage, charged, directBenefits, date, occurrence > 0 ? occurrence - cycleShift : occurrence);
      // #4339: a fixed adjustment or a Waive, after the Promotions (lowest wins for a price).
      const resolved = withServiceDirectAdjustment(covered, service.directAdjustment ?? null, quantity);
      if (!proration || occurrence !== 0) return resolved;
      return { ...resolved, amount: round2(resolved.amount * proration.proratedDays / proration.periodDays) };
    },
    line: (date, resolved) => ({
      kind: 'product',
      source: 'product',
      label: service.name,
      user_membership_id: a.userMembershipId,
      plan_name: a.planName,
      product_id: service.productId,
      quantity,
      unit_price: listUnit,
      regular_price: regular,
      benefits: resolved.benefits,
      actual_charge: resolved.amount,
      price_may_change: date >= advanceBillingDate(start, 1, 'year'),
      prepaid_periods: null,
      proration: proration && date === start
        ? { prorated_days: proration.proratedDays, period_days: proration.periodDays } : null,
      ...(proration && joinDate && date === start
        ? { fee_split: productChargeSplit(start, joinDate, proration, resolved.amount) } : {}),
      ...(service.lineRef != null ? { line_ref: Number(service.lineRef) } : {}),
    }),
  };
}

/**
 * #3167 — a line that starts before its schedule's anchor (a Product added today to a plan whose
 * shared schedule opens on a later date) joins the same schedule: the anchor is stepped back by the
 * schedule's cadence to the last date of it on or before the line's start, so the line still bills
 * a prorated first stretch up to the schedule's next date. An anchor on or before `start` is kept.
 */
export function rewindAnchor(anchor: string, start: string, cadence: { interval: number; unit: string }): string {
  let cursor = anchor;
  for (let i = 0; i < MAX_OCCURRENCE_SCAN && cursor > start; i++) {
    cursor = advanceBillingDate(cursor, -cadence.interval, cadence.unit as any);
  }
  return cursor;
}

/**
 * The first date of the schedule anchored on `anchor` that falls strictly after
 * `start`, or `null` when `start` is itself one of the schedule's dates (nothing
 * to prorate) or precedes the anchor.
 */
export function nextAlignedDate(anchor: string, start: string, advance: (d: string) => string): string | null {
  if (anchor > start) return null;
  let cursor = anchor;
  for (let i = 0; i < MAX_OCCURRENCE_SCAN && cursor <= start; i++) {
    if (cursor === start) return null;
    const next = advance(cursor);
    if (next <= cursor) return null;
    cursor = next;
  }
  return cursor > start ? cursor : null;
}

/**
 * A one-off or session item: no schedule to project, so it is a single line on
 * the assignment's start date covering the whole quantity (#629 thread Q5 —
 * `per_session` items appear as "N sessions").
 *
 * Each Promotion grant prices as many units as it grants, capped at the
 * quantity actually billed, and whatever is left over is priced by the Plan's
 * own treatment: a Plan carrying 10 sessions and a Promotion waiving 4 of them
 * charges the remaining 6, while an item the Plan does not carry at all is
 * granted in full. Since #896 stage 3 "prices" is the grant's own
 * `(action, value)` pair rather than an implicit free — 4 waived units cost 0
 * exactly as before (migration 203 backfilled every existing grant to `waive`),
 * and 4 units at 20% off cost 80% of their share of the line.
 *
 * The units are allocated grant by grant, in the order the grants were
 * collected: each one may only treat units no earlier grant has taken, so two
 * Promotions granting 4 sessions each on a 6-session Plan discount 4 and 2, not
 * 8 of 6.
 */
/**
 * `quantity` units of a one-off/session line, priced — with `offset` saying how
 * many units of the same line earlier occurrences have already consumed.
 *
 * The allocation is interval arithmetic over the line's units: the first grant
 * owns units `[0, q1)`, the second `[q1, q1+q2)`, and everything past the last
 * grant is priced by the item's own treatment. For a single charge (`offset =
 * 0`, `quantity` = the whole line) that is exactly the rule #896 stage 3
 * described, to the cent.
 *
 * `offset` is what makes a **renewing** allowance (#918) keep the same meaning:
 * a Promotion granting 4 sessions grants 4 sessions in total, not 4 every
 * cycle, so once the first cycles have used them up the later ones price at the
 * Plan's own treatment.
 */
function allocateSessionUnits(
  item: BillableItem, unit: number, offset: number, quantity: number,
): { amount: number; benefits: SimulationBenefit[]; promotional: boolean } {
  const benefits: SimulationBenefit[] = [];
  let amount = 0;
  let covered = 0;
  let promotional = false;
  let cursor = 0;
  for (const c of item.coverage) {
    const granted = Math.max(0, Math.trunc(c.grant.quantity) || 0);
    const start = cursor;
    cursor += granted;
    if (granted <= 0) continue;
    const units = Math.min(offset + quantity, cursor) - Math.max(offset, start);
    if (units <= 0) continue;
    covered += units;
    const { action, value } = c.grant.benefit;
    // #4200 stage 3 — the units a grant covers take the lower of the grant's price and the
    // plan's own treatment of them: a Promotion never makes a plan line cost more.
    const grantPrice = applyLineBenefit(unit, units, c.grant.benefit);
    const planPrice = applyLineBenefit(unit, units, item.benefit);
    if (grantPrice > planPrice) {
      amount += planPrice;
      if (item.benefit.action !== 'no_benefit' && !benefits.some((b) => b.source === 'membership_plan')) {
        benefits.push({
          source: 'membership_plan', name: null,
          action: item.benefit.action, value: item.benefit.value, period_status: null,
        });
      }
      continue;
    }
    amount += grantPrice;
    // A grant that covers units without changing their price explains nothing,
    // and — as in `buildItemStream` — does not make the charge promotional:
    // the horizon asks whether a charge differs from the regular one.
    if (action !== 'no_benefit') {
      benefits.push({ source: 'promotion', name: c.promo.name, action, value, period_status: null });
      promotional = true;
    }
  }
  const remaining = quantity - covered;
  if (remaining > 0) {
    amount += applyLineBenefit(unit, remaining, item.benefit);
    if (item.benefit.action !== 'no_benefit' && !benefits.some((b) => b.source === 'membership_plan')) {
      benefits.push({
        source: 'membership_plan', name: null,
        action: item.benefit.action, value: item.benefit.value, period_status: null,
      });
    }
  }
  return withAlreadyOwned(
    withLineDirectAdjustment({ amount: round2(amount), benefits, promotional }, item.directAdjustment, quantity), item);
}

/** #4338 — a plan line's Direct Adjustment (`null` for none). */
export function planLineAdjustment(benefit: Pick<SimulationPlanBenefit, 'directAdjustment'>): DirectAdjustment | null {
  return benefit.directAdjustment ?? null;
}

/**
 * #2490 stage 3 / #4338 — the plan line's Direct Adjustment, applied to what the line costs after
 * its treatment and every covering grant (the standalone purchase's order), and reported as the
 * line's own `personal` benefit so it reads apart from a Promotion. A percentage and a Fixed
 * Discount stack; a Fixed Price and a Waive win only when lower, and then the line records only
 * that adjustment (decision 7) and stops being promotional (it never ends, like #772's benefit).
 * A fixed amount is per unit (`quantity`). Never makes a charge promotional.
 */
function withLineDirectAdjustment<T extends { amount: number; benefits: SimulationBenefit[]; promotional?: boolean }>(
  resolved: T, adj: DirectAdjustment | null, quantity: number,
): T {
  if (!adj) return resolved;
  const applied = applyDirectAdjustment(resolved.amount, adj, quantity);
  if (!applied.applied) return resolved;
  const reason = directAdjustmentReason(adj);
  if (adjustmentReplacesReasons(adj)) {
    return {
      ...resolved, amount: applied.amount, benefits: [reason],
      ...('promotional' in resolved ? { promotional: false } : {}),
    };
  }
  return { ...resolved, amount: applied.amount, benefits: [...resolved.benefits, reason] };
}

/**
 * #4339 — a recurring Product line's Waive, Fixed Discount or Fixed Price, applied to what the line
 * costs after its Promotions in one period (`lineDirectAdjustment.ts`). A Fixed Discount stacks; a
 * Fixed Price and a Waive win only when lower, and then replace the reasons the running price came
 * from, so the line records only what priced it. A percentage is not handled here: it is frozen on
 * the unit price (#1521) and reported through `directBenefits`. Never makes a charge promotional.
 */
function withServiceDirectAdjustment<T extends { amount: number; benefits: SimulationBenefit[] }>(
  resolved: T, adj: DirectAdjustment | null, quantity: number,
): T {
  if (!adj || adj.action === 'percentage_discount') return resolved;
  const applied = applyDirectAdjustment(resolved.amount, adj, quantity);
  if (!applied.applied) return resolved;
  const reason = directAdjustmentReason(adj);
  return {
    ...resolved,
    amount: applied.amount,
    benefits: adjustmentReplacesReasons(adj) ? [reason] : [...resolved.benefits, reason],
  };
}

function buildItemSingleCharge(a: SimulationAssignment, item: BillableItem): SingleCharge {
  const unit = round2(item.unitPrice);
  // #2657 stage 3: a member's line takes its slice of the Product's grant units.
  const { amount, benefits } = allocateSessionUnits(item, unit, item.unitOffset, item.quantity);
  return {
    section: item.category === 'session' ? 'session' : 'one_off',
    date: a.startsAt,
    line: {
      kind: 'product',
      source: 'plan',
      label: item.name,
      user_membership_id: a.userMembershipId,
      plan_name: a.planName,
      product_id: item.productId > 0 ? item.productId : null,
      quantity: item.quantity,
      unit_price: unit,
      regular_price: round2(unit * item.quantity),
      benefits,
      actual_charge: amount,
      price_may_change: false,
      prepaid_periods: null,
      ...memberOf(item),
    },
  };
}

/**
 * #918 — a Session Benefit whose Frequency renews it: `2 | Weekly` is not one
 * charge of 2 sessions on the start date, it is 2 sessions every week for the
 * life of the assignment.
 *
 * The projection does **not** list one line per week. The #918 thread's Q1
 * answer is explicit that the allowance is summarised on the billing event it
 * falls in — "if 4 weeks → 4x2 sessions | 50% Discount | 200€ (8 x 50€ x 50%)",
 * "if 1 month → num_weeks_month x 2" — so the stream runs at the **assignment's
 * own billing cadence** (`ASSIGNMENT_CADENCE`, the cadence the Membership Fee
 * is billed at) and each occurrence reports `quantity x` the renewals that fall
 * inside that cycle (`renewalsInPeriod()`). The renewals are one schedule from
 * the assignment's start date, so a weekly allowance reports the 5 renewals of
 * a 31-day cycle beginning on the 1st and the 4 of the next, rather than a
 * fractional 4.35.
 *
 * It keeps the `session` section rather than the cadence's, because what it
 * projects is still the Session Benefit the Plan configured — only its dates
 * come from the fee's cadence.
 *
 * An assignment with no cadence at all (no `billing_policies` pair and nothing
 * frozen) has no billing events to summarise onto, so the allowance falls back
 * to the single charge it was before this ticket rather than inventing a
 * schedule of its own.
 *
 * Nothing here is a new charge the gym was not already making: a Session
 * Benefit is a line of the contract, and this is the simulation reporting what
 * the configured Frequency says it grants. The ticket's "this is not a billing
 * event" is about the *allowance renewal* not being an extra event of its own —
 * which is exactly why the renewals are summarised onto the billing dates that
 * already exist instead of generating weekly ones.
 */
function buildSessionAllowanceStream(a: SimulationAssignment, item: BillableItem): Stream | null {
  const frequency = item.sessionFrequency;
  if (item.category !== 'session' || !isRenewingSessionFrequency(frequency)) return null;
  if (alignsToFourWeekGrid(a.startsAt, frequency)) return buildGridSessionAllowanceStream(a, item);
  if (a.recurringInterval == null || a.recurringUnit == null) return null;
  // #4132 — the allowance is charged on the plan's own billing dates: a plan joining its schedule
  // mid-period (`alignTo`) charges the renewals of its first stretch on its start date, then each
  // schedule date the renewals of that period, exactly the dates `buildMembershipFeeStream()` uses.
  // The renewals are still counted from the start date, so no renewal is lost or counted twice.
  const base = cadenceForBillingPolicy(a.recurringInterval, a.recurringUnit);
  const joinDate = alignedFeeStretch(a.startsAt, a.alignTo, a.recurringInterval, a.recurringUnit)?.joinDate ?? null;
  const cadence: Cadence = joinDate
    ? { ...base, advance: (d) => (d === a.startsAt ? joinDate : base.advance(d)) }
    : base;
  const unit = round2(item.unitPrice);
  const unitsIn = (from: string, to: string) =>
    item.quantity * renewalsInPeriod(a.startsAt, from, to, frequency);
  // #2657 stage 3: the units every line of the Product granted before this cycle, then the
  // earlier lines' units in this cycle — where the merged line's slice for this line began.
  const offsetAt = (date: string, cycleEnd: string) =>
    item.productQuantity * renewalsInPeriod(a.startsAt, a.startsAt, date, frequency)
    + item.unitOffset * renewalsInPeriod(a.startsAt, date, cycleEnd, frequency);

  return {
    cadence,
    section: 'session',
    start: a.startsAt,
    end: planStreamEnd(a),
    resolve: (date) => {
      const quantity = unitsIn(date, cadence.advance(date));
      if (quantity <= 0) return { amount: 0, benefits: [], promotional: false, pending: false, quantity };
      // The units this cycle grants come after everything the earlier cycles
      // granted, so a Promotion's session grant is spent once rather than
      // renewed with the allowance.
      const allocated = allocateSessionUnits(item, unit, offsetAt(date, cadence.advance(date)), quantity);
      return { ...allocated, pending: false, quantity };
    },
    line: (date, resolved) => {
      const quantity = resolved.quantity ?? item.quantity;
      // #3645: the renewals this cycle summed into `quantity`, stated only when there are several.
      const renewals = renewalsInPeriod(a.startsAt, date, cadence.advance(date), frequency);
      const sessionAllowance = renewals > 1 && quantity === item.quantity * renewals
        ? { per_renewal: item.quantity, renewals, frequency, cadence: { interval: a.recurringInterval!, unit: a.recurringUnit! } }
        : null;
      return {
        kind: 'product',
        source: 'plan',
        label: item.name,
        user_membership_id: a.userMembershipId,
        plan_name: a.planName,
        product_id: item.productId > 0 ? item.productId : null,
        quantity,
        unit_price: unit,
        regular_price: round2(unit * quantity),
        benefits: resolved.benefits,
        actual_charge: resolved.amount,
        price_may_change: date >= advanceBillingDate(a.startsAt, 1, 'year'),
        prepaid_periods: null,
        ...(sessionAllowance ? { session_allowance: sessionAllowance } : {}),
        ...memberOf(item),
      };
    },
  };
}

/**
 * #3687 — a Session Benefit renewing every 4 weeks follows the gym's 4-week grid
 * rather than the plan's cadence: a 4-weekly allowance summarised onto monthly
 * billing dates reported one renewal in most months and two in some, so the
 * Billing Event Simulation showed irregular amounts. The stream bills on the
 * grid's own dates (the cadence `buildItemStream()` gives a 4-weekly Product of
 * a monthly plan, #3075): the start date carries the prorated first allowance
 * (`initialSessionAllowance()`, rounded up to a whole session), each grid date
 * after it the line's quantity. A line's charge is its units priced as every
 * session line is (`allocateSessionUnits()`), so the quantity shown and the
 * amount charged always agree.
 */
function buildGridSessionAllowanceStream(a: SimulationAssignment, item: BillableItem): Stream {
  const frequency = item.sessionFrequency;
  const stretch = initialSessionStretch(a.startsAt, frequency);
  const base = cadenceForBillingPolicy(4, 'week');
  const cadence: Cadence = stretch
    ? { ...base, advance: (d) => (d === a.startsAt ? stretch.nextGridDate : base.advance(d)) }
    : base;
  const unit = round2(item.unitPrice);
  const initial = (q: number) => initialSessionAllowance(q, a.startsAt, frequency);
  const unitsAt = (occurrence: number) => (occurrence === 0 ? initial(item.quantity) : item.quantity);
  // #2657 stage 3: the units every line of the Product granted before this occurrence, then the
  // earlier lines' units in it — where the merged line's slice for this line begins.
  const offsetAt = (occurrence: number) => (occurrence === 0
    ? initial(item.unitOffset)
    : initial(item.productQuantity) + (occurrence - 1) * item.productQuantity + item.unitOffset);
  return {
    cadence,
    section: 'session',
    start: a.startsAt,
    end: planStreamEnd(a),
    resolve: (_date, occurrence) => {
      const quantity = unitsAt(occurrence);
      if (quantity <= 0) return { amount: 0, benefits: [], promotional: false, pending: false, quantity };
      return { ...allocateSessionUnits(item, unit, offsetAt(occurrence), quantity), pending: false, quantity };
    },
    line: (date, resolved) => {
      const quantity = resolved.quantity ?? item.quantity;
      return {
        kind: 'product',
        source: 'plan',
        label: item.name,
        user_membership_id: a.userMembershipId,
        plan_name: a.planName,
        product_id: item.productId > 0 ? item.productId : null,
        quantity,
        unit_price: unit,
        regular_price: round2(unit * quantity),
        benefits: resolved.benefits,
        actual_charge: resolved.amount,
        price_may_change: date >= advanceBillingDate(a.startsAt, 1, 'year'),
        prepaid_periods: null,
        ...(stretch && date === a.startsAt
          ? { proration: { prorated_days: stretch.days, period_days: stretch.periodDays } } : {}),
        ...memberOf(item),
      };
    },
  };
}

/* ── Projection ──────────────────────────────────────────────────────────── */

interface GeneratedEvent {
  section: SimulationSection;
  date: string;
  period_end: string | null;
  line: SimulationLine;
}

/**
 * Walks one stream, yielding events, until `stopAt` decides to stop. Returns
 * whether the cap was hit before the caller's stop condition was met.
 */
function walkStream(
  stream: Stream,
  cap: string,
  stopAt: (date: string, resolved: ResolvedCharge) => boolean,
  showPrepaidCovered = false,
): { events: GeneratedEvent[]; capped: boolean } {
  const events: GeneratedEvent[] = [];
  let cursor = stream.start;
  let occurrence = 0;
  while (cursor <= cap) {
    if (stream.end != null && cursor > stream.end) return { events, capped: false };
    const resolved = stream.resolve(cursor, occurrence);
    const next = stream.cadence.advance(cursor);
    // #918: a renewing session allowance whose cycle contains no renewal has
    // nothing to show — a line reading "0 sessions, €0.00" is not a billing
    // event. Every other stream leaves `quantity` unset and always emits.
    // #3925 — a covered Pre-paid period is drawn only by a display projection that asks for it.
    if (resolved.quantity == null || resolved.quantity > 0 || (showPrepaidCovered && resolved.prepaidCovered)) {
      events.push({
        section: stream.section,
        date: cursor,
        period_end: stream.cadence.ranged ? dayBefore(next) : null,
        line: stream.line(cursor, resolved),
      });
    }
    if (stopAt(cursor, resolved)) return { events, capped: false };
    // A cadence that doesn't advance would loop forever — treat as capped.
    if (next <= cursor) return { events, capped: true };
    cursor = next;
    occurrence++;
  }
  return { events, capped: true };
}

/**
 * The #629 §6 / thread-Q3 horizon: every item is projected until it has been
 * charged once at its regular price, and the whole simulation then runs to the
 * latest of those dates, so a yearly item pushes the monthly ones out with it.
 */
export function computeBillingSimulation(input: BillingSimulationInput): BillingSimulationResult {
  const assignments = input.assignments;
  const empty: BillingSimulationResult = {
    available: false, reason: null, currency: 'EUR',
    start_date: null, horizon_date: null, truncated: false, sections: [], total: 0,
  };

  if (assignments.length === 0) {
    return { ...empty, reason: 'No active Membership Plans to simulate.' };
  }

  const streams: Stream[] = [];
  const singles: SingleCharge[] = [];
  for (const a of assignments) {
    const fee = buildMembershipFeeStream(a);
    if (fee) streams.push(fee);
    for (const item of collectBillableItems(a)) {
      if (item.category === 'periodical') {
        const s = buildItemStream(a, item);
        if (s) streams.push(s);
      } else {
        // #918: a Session Benefit with a renewing Frequency is projected over
        // the assignment's billing dates; everything else is one charge on the
        // start date, exactly as before.
        const renewing = buildSessionAllowanceStream(a, item);
        if (renewing) streams.push(renewing);
        else singles.push(buildItemSingleCharge(a, item));
      }
    }
    for (const service of a.services) {
      const s = buildServiceStream(a, service);
      if (s) streams.push(s);
    }
  }

  if (streams.length === 0 && singles.length === 0) {
    return {
      ...empty,
      reason: 'Configure a plan price and billing frequency to preview the billing simulation.',
    };
  }

  const startDate = [
    ...streams.map((s) => s.start),
    ...singles.map((s) => s.date),
  ].reduce(minDate);
  // #924 stage 4 — where the horizon is measured from. For a hypothetical
  // assignment (a Plan or Promotion preview) that is the earliest stream start,
  // which is today; for a contract that already exists it is the caller's own
  // anchor, because a cap counted from a `starts_at` three years ago lands in
  // the past and would project nothing at all for the cycles still ahead.
  const horizonFrom = maxDate(startDate, input.horizonFrom ?? startDate);
  const safetyCap = advanceBillingDate(horizonFrom, input.maxMonths ?? MAX_SIMULATION_MONTHS, 'month');
  // #1130 stage 3 — a repeating cycle brings its own horizon. The safety cap is
  // raised to contain it, because a cycle longer than `MAX_SIMULATION_MONTHS`
  // would otherwise be cut mid-iteration and reported as truncated for a
  // projection that is in fact complete.
  const until = input.horizonUntil ? input.horizonUntil.slice(0, 10) : null;
  const cap = until != null ? maxDate(safetyCap, until) : safetyCap;

  // Pass 1 — each stream's own first regular (unbenefited) charge, and (#915)
  // the caller's floor of N complete cycles of that stream, whichever is later.
  const minimumCycles = Math.max(0, Math.trunc(input.minimumCycles ?? 0) || 0);
  let horizon = startDate;
  let truncated = false;
  if (until != null) {
    // The cycle *is* the horizon, so there is no pass 1 to run and nothing to
    // truncate: both of the rules it applies exist to find the end of a
    // configuration that ends, and this one does not. Bounding the per-stream
    // floor by it is deliberate — a yearly Product inside a 15-period cycle
    // shows the charges that fall within the two displayed iterations, and not
    // a third iteration's worth of dates the fee table beside it does not list.
    horizon = minDate(maxDate(startDate, until), cap);
  } else {
    for (const stream of streams) {
      const { events, capped } = walkStream(stream, cap, (_d, r) => !r.promotional && !r.pending);
      if (capped) truncated = true;
      const last = events[events.length - 1];
      if (last) horizon = maxDate(horizon, last.date);
      // Counted from this stream's first occurrence at or after the anchor, not
      // from its own start, for the same reason: N cycles of a stream that began
      // years ago are already behind us. For a stream that starts at the anchor —
      // every stream of a hypothetical assignment — the two are the same date, so
      // the Plan and Promotion previews are unaffected.
      const floor = cyclesFrom(
        firstOccurrenceFrom(stream.start, horizonFrom, stream.cadence), minimumCycles, stream.cadence,
      );
      const bounded = stream.end != null ? minDate(floor, stream.end) : floor;
      horizon = maxDate(horizon, minDate(bounded, cap));
    }
  }

  // Pass 2 — every stream now runs to the shared horizon.
  const generated: GeneratedEvent[] = [];
  for (const stream of streams) {
    const stop = stream.end != null ? minDate(horizon, stream.end) : horizon;
    const { events } = walkStream(stream, minDate(stop, cap), (d) => d >= stop, input.showPrepaidCovered === true);
    generated.push(...events.filter((e) => e.date <= stop));
  }
  for (const single of singles) {
    generated.push({ section: single.section, date: single.date, period_end: null, line: single.line });
  }

  const sections: SimulationSectionResult[] = [];
  for (const section of SECTION_ORDER) {
    const inSection = generated.filter((e) => e.section === section);
    if (inSection.length === 0) continue;

    const byDate = new Map<string, SimulationEvent>();
    for (const e of inSection) {
      const key = `${e.date}|${e.period_end ?? ''}`;
      let event = byDate.get(key);
      if (!event) {
        event = { date: e.date, period_end: e.period_end, lines: [], total: 0 };
        byDate.set(key, event);
      }
      event.lines.push(e.line);
    }
    const events = [...byDate.values()].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
    for (const event of events) event.total = round2(event.lines.reduce((sum, l) => sum + l.actual_charge, 0));
    sections.push({ section, events, total: round2(events.reduce((sum, e) => sum + e.total, 0)) });
  }

  return {
    available: true,
    reason: null,
    currency: 'EUR',
    start_date: startDate,
    horizon_date: horizon,
    truncated,
    sections,
    total: round2(sections.reduce((sum, s) => sum + s.total, 0)),
  };
}
