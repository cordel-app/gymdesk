// #2426 — what the Members App's **Add Plan** card says about a Membership Plan
// before the member chooses it: Billing & Duration, every Product the plan
// carries with its regular and final price, the pre-paid commitment end date,
// the Initial Payment and the two-cycle Billing Event Simulation.
//
// This module decides NOTHING about money. The plan's enriched read
// (`enrichPlan()` in `api/src/api/membership-plans.ts`) already holds the
// engine's output — the benefit rows with their `applyLineBenefit()` prices and
// the Billing Event Simulation over `computeBillingSimulation()` — and this is
// only the member-facing re-shaping of it. The Initial Payment is the
// simulation's own first date, so it cannot differ from the first billing
// event the simulation lists. The only date it computes is the pre-paid
// commitment end, by `advanceBillingDate()`, the step the nightly run takes.
//
// Pure — no DB, no HTTP.

import { advanceBillingDate, type BillingDateUnit } from './billingDate';
import type { BillingEventDate } from './billingEventSimulation';
import { isRecurringFrequency } from './productClassification';

export interface MemberPlanOverviewProduct {
  section: 'session' | 'oneoff' | 'periodical';
  product_id: number;
  name: string;
  quantity: number;
  /** The Product's billing frequency, or a Session Benefit's renewal frequency. */
  frequency: string | null;
  /**
   * #3504 — whether the item recurs: a Product billed every period, or a
   * Session Benefit that renews (`isRecurringFrequency()`, #550's one list).
   * `false` is One-off; an unset frequency is One-off too, never guessed.
   */
  recurring: boolean;
  mandatory: boolean;
  action: string | null;
  value: number | null;
  original_price_incl_tax: number | null;
  final_price_incl_tax: number | null;
  original_line_price_incl_tax: number | null;
  final_line_price_incl_tax: number | null;
  /** #2495 — an optional line the member un-ticked: shown, but charged nowhere. */
  declined: boolean;
  /** #2495 — the Product's thumbnail and full image, for the circular thumbnail. */
  image_url: string | null;
  image_full_url: string | null;
  /**
   * #3504 — the Professional Services the Product gives access to, filled by
   * `attachPlanItemAccess()` (an empty list: it grants none). This module only
   * reserves the field, since the services are a read of the database.
   */
  access: Array<{ id: number; name: string }>;
  /**
   * #4200 stage 2 — what the first simulated billing event does to this item, the
   * engine's figures verbatim: its charge, the proration basis of a partial first
   * period and the adjustments applied to it. `null` when the item is not charged
   * on the first date (a declined optional, a later-dated Product).
   */
  first_charge: MemberPlanFirstCharge | null;
}

/** #4200 stage 2 — one item's line on the first simulated billing event. */
export interface MemberPlanFirstCharge {
  regular_price: number;
  actual_charge: number;
  proration: { prorated_days: number; period_days: number } | null;
  /** Each benefit the engine applied, in order: `benefit` (the plan's own) or `promotion`. */
  adjustments: Array<{ source: 'benefit' | 'promotion'; name: string | null; action: string | null; value: number | null }>;
}

/** #4200 stage 2 — the Membership Fee, the first item of *Included Products and Services*. */
export interface MemberPlanOverviewFee {
  /** The plan's VAT-inclusive fee per billing period. */
  price: number;
  /** `per_family` (one fee) or `per_member` (one per beneficiary), the plan's own scope. */
  scope: 'per_family' | 'per_member';
  first_charge: MemberPlanFirstCharge | null;
}

/** #4200 stage 2 — the centers the Membership Fee gives access to (the plan's center access). */
export interface MemberPlanCenterAccess {
  mode: string;
  /** The specific centers' names (`specific_centers`), in name order. */
  centers: string[];
  /** Online access (the `online` mode, or a legacy Specific-centers plan that also ticked On-line). */
  online: boolean;
  /** The member's own default center's name, filled by the route for `member_default_center`. */
  default_center_name: string | null;
}

export interface MemberPlanOverview {
  billing_duration: {
    free_periods: number;
    paid_periods: number;
    prepaid_periods: number;
    bonus_periods: number;
    billing_interval: number | null;
    billing_unit: string | null;
    auto_renew: boolean;
  };
  products: MemberPlanOverviewProduct[];
  /** #4200 stage 2 — `null` for a plan with no fee. */
  membership_fee: MemberPlanOverviewFee | null;
  center_access: MemberPlanCenterAccess;
  /** Last day of the pre-paid commitment, or `null` when the plan has none. */
  prepaid_end_date: string | null;
  /** The first billing event's total, or `null` when nothing can be simulated. */
  initial_payment: number | null;
  /**
   * #4042 — whether `initial_payment` carries a selected optional Product: the
   * first simulated date holds a line of an optional, non-declined Product.
   */
  initial_includes_optionals: boolean;
  /**
   * #4042 — the plan's recurring charge with the selected optional Products
   * billed on the plan's own cadence (`optionalFrequencyMatchesPlan()`): the
   * plan's VAT-inclusive fee plus each such line's engine-priced final line
   * price. `null` when no selected optional matches the cadence, or the plan
   * has no fee, so the card keeps the plan's own price.
   */
  recurring_total_incl_optionals: number | null;
  simulation: {
    available: boolean;
    tax_included: boolean;
    dates: BillingEventDate[];
  };
}

const num = (v: unknown, fallback = 0): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
};
const numOrNull = (v: unknown): number | null => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));

/**
 * The last day of the pre-paid commitment: the plan's start advanced by the
 * Free Period plus the Pre-paid Duration, in the plan's own Billing frequency,
 * minus a day (the period after the last pre-paid one is the first that
 * charges). `null` when the plan pre-pays nothing or has no cadence — no
 * artificial date is invented.
 */
export function prepaidEndDate(
  startsAt: string, freePeriods: number, prepaidPeriods: number,
  cadence: { interval: number; unit: BillingDateUnit } | null,
): string | null {
  if (!cadence || prepaidPeriods <= 0 || !(cadence.interval > 0)) return null;
  const covered = (Math.max(0, freePeriods) + prepaidPeriods) * cadence.interval;
  const next = advanceBillingDate(startsAt, covered, cadence.unit);
  const d = new Date(`${next}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

/**
 * #4042 — the Product frequency a plan cadence bills on, or `null` for a
 * cadence no Product frequency names (the four `domain/productFrequency.ts`
 * periods plus the retired `week`).
 */
export function planCadenceFrequency(interval: number | null, unit: string | null): string | null {
  if (interval === 1 && unit === 'month') return 'month';
  if (interval === 4 && unit === 'week') return 'four_weeks';
  if (interval === 1 && unit === 'year') return 'year';
  if (interval === 1 && unit === 'week') return 'week';
  return null;
}

/** #4042 — an optional line is added to the plan's recurring total only on the plan's own cadence. */
export function optionalFrequencyMatchesPlan(
  p: Pick<MemberPlanOverviewProduct, 'section' | 'frequency'>, interval: number | null, unit: string | null,
): boolean {
  const cadence = planCadenceFrequency(interval, unit);
  return cadence != null && p.section !== 'oneoff' && p.frequency === cadence;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * #4200 stage 2 — an engine line of the first simulated date as the card reads
 * it: the charge, the proration basis (a Product's `proration`, or the prorated
 * stretch of a Membership Fee's `fee_split`) and the adjustments, classified by
 * source. A Plan's Free/Bonus waiver and a personal benefit read as `benefit`.
 * Nothing is priced here.
 */
export function firstChargeOf(line: any | null | undefined): MemberPlanFirstCharge | null {
  if (!line) return null;
  const proration = line.proration && Number(line.proration.period_days) > 0
    ? { prorated_days: num(line.proration.prorated_days), period_days: num(line.proration.period_days) }
    : line.fee_split?.prorated && Number(line.fee_split.prorated.period_days) > 0
      ? { prorated_days: num(line.fee_split.prorated.days), period_days: num(line.fee_split.prorated.period_days) }
      : null;
  const adjustments = (Array.isArray(line.benefits) ? line.benefits : [])
    .filter((b: any) => b && b.action && b.action !== 'no_benefit')
    .map((b: any) => ({
      source: b.source === 'promotion' ? 'promotion' as const : 'benefit' as const,
      name: b.name ?? null,
      action: b.action ?? null,
      value: numOrNull(b.value),
    }));
  return { regular_price: num(line.regular_price), actual_charge: num(line.actual_charge), proration, adjustments };
}

export function buildMemberPlanOverview(enriched: any, startsAt: string): MemberPlanOverview {
  const policy = enriched.billing_policy ?? null;
  const interval = policy ? numOrNull(policy.recurring_billing_interval) : null;
  const unit = policy ? (policy.recurring_billing_unit as string | null) : null;
  const free = num(enriched.free_periods);
  const prepaid = num(enriched.pay_beforehand_periods);

  const sections: Array<[MemberPlanOverviewProduct['section'], any[]]> = [
    ['oneoff', enriched.oneoff_benefits ?? []],
    ['session', enriched.session_benefits ?? []],
    ['periodical', enriched.periodical_benefits ?? []],
  ];
  const declinedKeys = new Set<string>(Array.isArray(enriched.declined_benefit_keys) ? enriched.declined_benefit_keys : []);
  const products: MemberPlanOverviewProduct[] = [];
  for (const [section, rows] of sections) {
    for (const r of rows) {
      const frequency: string | null = (section === 'session' ? r.frequency : r.product_billing_frequency) ?? null;
      products.push({
        section,
        product_id: num(r.product_id),
        name: String(r.product_name ?? ''),
        quantity: num(r.quantity, 1),
        frequency,
        recurring: isRecurringFrequency(frequency),
        mandatory: r.mandatory === undefined ? true : Boolean(Number(r.mandatory)) || r.mandatory === true,
        action: r.action ?? null,
        value: numOrNull(r.value),
        original_price_incl_tax: numOrNull(r.original_price_incl_tax),
        final_price_incl_tax: numOrNull(r.final_price_incl_tax),
        original_line_price_incl_tax: numOrNull(r.original_line_price_incl_tax),
        final_line_price_incl_tax: numOrNull(r.final_line_price_incl_tax),
        declined: false,
        image_url: r.product_image_thumbnail_url ?? r.product_image_url ?? null,
        image_full_url: r.product_image_url ?? null,
        access: [],
        first_charge: null,
      });
      const last = products[products.length - 1];
      last.declined = !last.mandatory && declinedKeys.has(`${section}:${last.product_id}`);
    }
  }

  const sim = enriched.billing_event_simulation ?? { available: false, tax_included: false, dates: [] };
  const dates: BillingEventDate[] = Array.isArray(sim.dates) ? sim.dates : [];

  const firstDateLines: any[] = sim.available && dates[0] && Array.isArray(dates[0].lines) ? dates[0].lines : [];
  for (const p of products) {
    if (p.declined) continue;
    p.first_charge = firstChargeOf(firstDateLines.find(
      (l) => l.kind === 'product' && l.product_id != null && Number(l.product_id) === p.product_id));
  }
  const feePrice = numOrNull(enriched.amount_incl_tax) ?? numOrNull(enriched.current_price);
  const membershipFee: MemberPlanOverviewFee | null = feePrice == null ? null : {
    price: feePrice,
    scope: enriched.membership_fee_scope === 'per_member' ? 'per_member' : 'per_family',
    first_charge: firstChargeOf(firstDateLines.find((l) => l.kind === 'membership_fee')),
  };
  const centerAccess: MemberPlanCenterAccess = {
    mode: String(enriched.center_access_mode ?? 'specific_centers'),
    centers: (Array.isArray(enriched.centers) ? enriched.centers : [])
      .map((c: any) => String(c.name ?? '')).filter((n: string) => n !== '')
      .sort((a: string, b: string) => a.localeCompare(b)),
    online: enriched.center_access_mode === 'online'
      || (enriched.center_access_mode !== 'all_centers' && enriched.center_access_mode !== 'member_default_center'
        && (enriched.online_access === true || Number(enriched.online_access) === 1)),
    default_center_name: null,
  };

  const selectedOptionals = products.filter((p) => !p.mandatory && !p.declined);
  const selectedIds = new Set(selectedOptionals.map((p) => p.product_id));
  const firstLines = sim.available && dates[0] && Array.isArray(dates[0].lines) ? dates[0].lines : [];
  const initialIncludesOptionals = firstLines.some(
    (l) => l.kind === 'product' && l.product_id != null && selectedIds.has(Number(l.product_id)));
  const matching = selectedOptionals.filter((p) => optionalFrequencyMatchesPlan(p, interval, unit)
    && p.final_line_price_incl_tax != null);
  const fee = numOrNull(enriched.amount_incl_tax) ?? numOrNull(enriched.current_price);
  const recurringTotal = matching.length > 0 && fee != null
    ? round2(matching.reduce((sum, p) => sum + (p.final_line_price_incl_tax as number), fee))
    : null;
  return {
    billing_duration: {
      free_periods: free,
      paid_periods: num(enriched.paid_periods),
      prepaid_periods: prepaid,
      bonus_periods: num(enriched.bonus_periods),
      billing_interval: interval,
      billing_unit: unit,
      auto_renew: policy ? Boolean(Number(policy.auto_renew)) : false,
    },
    products,
    membership_fee: membershipFee,
    center_access: centerAccess,
    prepaid_end_date: prepaidEndDate(
      startsAt, free, prepaid,
      interval != null && unit ? { interval, unit: unit as BillingDateUnit } : null,
    ),
    initial_payment: sim.available && dates[0] ? num(dates[0].total) : null,
    initial_includes_optionals: initialIncludesOptionals,
    recurring_total_incl_optionals: recurringTotal,
    simulation: { available: Boolean(sim.available), tax_included: Boolean(sim.tax_included), dates },
  };
}
