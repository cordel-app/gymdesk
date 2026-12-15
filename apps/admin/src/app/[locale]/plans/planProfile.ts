import { customOrderReorderable } from '@/lib/displayOrder';
import { hasTextInAnyLanguage, localizedText, rowTextValues, toMultilingualTexts, toTranslationsPayload, type MultilingualTexts, type TextTranslations } from '@/lib/multilingualText';
import type { CSSProperties } from 'react';
import {
  BillingEventSimulationBenefit,
  BillingEventSimulationData,
  BillingEventSimulationDate,
  BillingEventSimulationLine,
  simulationPriceLabelKey,
} from '@/lib/billingEventSimulation';
import {
  ExampleTimelineCycleInfo,
  exampleTimelineCycleNote,
  exampleTimelineRowCycle,
  exampleTimelineRowTone,
  formatExampleTimelineBilling,
} from '@/lib/exampleTimeline';
import {
  PLAN_BILLING_FREQUENCIES,
  PLAN_BILLING_FREQUENCY_CADENCES,
  PlanBillingFrequency,
  billingFrequencyLabel,
  billingFrequencyLabelKey,
  legacyCadenceText,
  planBillingFrequencyOf,
} from '@/lib/billingFrequency';

/**
 * #816 — the single declaration of the Membership Plan's expanded-card shape.
 *
 * Expanding a Membership Plan used to *read* four sections and *write* through
 * five section-level `Edit` buttons sitting inside the same card, while the
 * plan's own General fields (name, description, the two statuses, the member
 * limit) had no read-only rendering at all — expanding showed them only once
 * `⋮ → Edit` had replaced the whole body with the form. #816 puts Plans on the
 * #797/#798/#800 pattern: expanding reads the complete plan, `⋮ → Edit` is the
 * single entry point into every editor, and the section-level controls appear
 * only once the card is in Edit mode.
 *
 * So two things live here once:
 *
 * * `PLAN_SECTION_ORDER` — the order §2 specifies, as a property of the
 *   declaration rather than of the JSX, so a moved section is a failing test
 *   and not a review comment.
 * * `PLAN_GENERAL_SECTION` — the GENERAL field set both halves render: the
 *   keys and their order, the read-only labels, the formatting, and the
 *   persisted-row → form-values mapping the Edit action seeds with, plus the
 *   `PUT /membership-plans/:id` body it submits back.
 *
 * `member_count` is `editable: false`: the card has always shown "Members using
 * this plan" and no control has ever written it — it is a derived count, not a
 * column. Price, VAT, the durations, the cadence, the three Benefit sections
 * and the Centers are *not* part of this field set: each is its own resource
 * with its own endpoint and its own section-level editor (#635 §10), and #816
 * changes where those editors are reachable from, never what they submit.
 */

export const LIFECYCLE_STATUSES = ['draft', 'active', 'paused', 'inactive'] as const;

/**
 * #3986: the Plans list's Status filter. `ACTIVE_DRAFT_STATUS_FILTER` is the
 * combined "Active, Draft" option and the filter's default on entering the
 * section; it is sent to `GET /membership-plans` as one comma-separated
 * `lifecycle_status`. `''` is "All statuses"; each single status keeps its own
 * option.
 */
export const ACTIVE_DRAFT_STATUS_FILTER = 'active,draft';
export const DEFAULT_PLAN_STATUS_FILTER = ACTIVE_DRAFT_STATUS_FILTER;
export const ENROLLMENT_STATUSES = ['public', 'staff_only'] as const;
export const MEMBER_LIMITS = ['1', '2', 'family'] as const;

export type PlanLifecycleStatus = (typeof LIFECYCLE_STATUSES)[number];
export type PlanEnrollmentStatus = (typeof ENROLLMENT_STATUSES)[number];
export type PlanMemberLimit = (typeof MEMBER_LIMITS)[number];

/**
 * The order the expanded card renders its sections in (§2). #818 renamed the
 * last one: the Billing Events Forecast became the Example timeline, in the
 * same place.
 *
 * #962 renamed what that section is *called* — it reads **Membership Fee
 * Simulation** now, the same words the Promotion card and the Assigned Plan
 * card use for the same projection (`assigned_plans_page.section_fee_simulation`),
 * so the key is `section_fee_simulation` in all three namespaces. The
 * projection itself is untouched: the domain module is still
 * `planExampleTimeline.ts`, the API field is still `example_timeline`, and the
 * shared table is still `components/ExampleTimeline.tsx`.
 *
 * Price History is **not** in this list any more (#881). It used to trail the
 * Example timeline as a section of its own; it is now a collapsible card
 * rendered inside PRICING, which is where a plan's prices belong — see
 * `PLAN_PRICING_SUBSECTIONS`.
 */
export const PLAN_SECTION_ORDER = [
  'section_general',
  'section_pricing',
  'section_billing_duration',
  'section_oneoff_benefits',
  'section_session_benefits',
  'section_plan_period_benefits',
  'section_centers',
  // #1514 — the plan's image, after the Centers and before the projections.
  'section_media',
  'section_fee_simulation',
  // #915 — the Billing Event Simulation sits after the Membership Fee
  // Simulation: that one answers "what does each billing *period* do to the
  // Membership Fee", this answers "what is billed, in full, on each *date*".
  'section_billing_event_simulation',
] as const;

export type PlanSectionKey = (typeof PLAN_SECTION_ORDER)[number];

/**
 * What PRICING renders *within* itself, after its own fields (#881). Declared
 * here for the same reason as the section order: a sub-section that moves is a
 * failing test rather than a review comment, and "is Price History a section or
 * part of Pricing?" is answered in one place rather than by reading the JSX.
 *
 * A key here is deliberately absent from `PLAN_SECTION_ORDER` — rendering it in
 * both would show the history twice.
 */
export const PLAN_PRICING_SUBSECTIONS = ['section_prices'] as const;

export type PlanPricingSubsectionKey = (typeof PLAN_PRICING_SUBSECTIONS)[number];

/** The `membership_plans` columns the inline General form manages. */
export interface PlanGeneralProfile {
  name: string;
  description: string | null;
  /** #3983: Name and Description in the other languages (`membership_plan_translations`). */
  translations?: TextTranslations | null;
  lifecycle_status: PlanLifecycleStatus;
  enrollment_status: PlanEnrollmentStatus;
  member_limit: PlanMemberLimit;
  /** #3991: staff recommend the plan; the Members App shows a Recommended chip. 0/1 as stored. */
  recommended?: boolean | number | null;
}

/** Everything the GENERAL section renders — the editable columns plus the derived count. */
export interface PlanGeneralRow extends PlanGeneralProfile {
  member_count: number;
}

export type PlanGeneralFieldKey = keyof PlanGeneralRow;

/** How a value is rendered read-only. The Edit form's control is its own concern. */
export type PlanGeneralFieldFormat = 'text' | 'status' | 'member_limit' | 'count' | 'yes_no';

export interface PlanGeneralField {
  key: PlanGeneralFieldKey;
  /** Key in the admin `plans` translation namespace. */
  labelKey: string;
  format: PlanGeneralFieldFormat;
  /** `false` for a column the card shows but no control writes. */
  editable: boolean;
}

export interface PlanGeneralSection {
  /** Key in the admin `plans` translation namespace. */
  titleKey: Extract<PlanSectionKey, 'section_general'>;
  fields: PlanGeneralField[];
}

/**
 * §3's field list, in §3's order. The read-only view maps all of it; the inline
 * form maps `.filter((f) => f.editable)`, so the form's field order is a
 * property of this declaration too.
 *
 * The labels are the plain keys, never the form's: `label_name` is "Name *",
 * which is nonsense beside a value nobody can change (#797 rule 2).
 */
export const PLAN_GENERAL_SECTION: PlanGeneralSection = {
  titleKey: 'section_general',
  fields: [
    { key: 'name', labelKey: 'col_name', format: 'text', editable: true },
    { key: 'description', labelKey: 'col_description', format: 'text', editable: true },
    // #4016: set by the card's Status toggle (top-right of the expanded card), never by a GENERAL form control.
    { key: 'lifecycle_status', labelKey: 'label_lifecycle_status', format: 'status', editable: false },
    { key: 'enrollment_status', labelKey: 'label_enrollment_status', format: 'status', editable: true },
    { key: 'member_limit', labelKey: 'label_member_limit', format: 'member_limit', editable: true },
    { key: 'recommended', labelKey: 'label_recommended', format: 'yes_no', editable: true },
    { key: 'member_count', labelKey: 'members_using_plan', format: 'count', editable: false },
  ],
};

export const PLAN_GENERAL_FIELDS: PlanGeneralField[] = PLAN_GENERAL_SECTION.fields;

/** The fields the inline Edit form renders a control for, in §3's order. */
export const PLAN_GENERAL_EDITABLE_FIELDS: PlanGeneralField[] = PLAN_GENERAL_FIELDS.filter((f) => f.editable);

/** The admin empty-value convention — never `null`, never `undefined`. */
export const EMPTY_VALUE = '—';

/** What PRICING reads for the Current price: the stored gross plus the server's split. */
export interface PlanCurrentPriceRow {
  current_price: string | null;
  amount_excl_tax: number | null;
  amount_incl_tax: number | null;
}

/**
 * #817 §2 — the Current price reads as the customer price *and* its net, e.g.
 *
 *     €60.00 VAT included (net €49.59 + tax €10.41 = €60.00)
 *
 * Both numbers come from the server (`amount_incl_tax` / `amount_excl_tax`,
 * `computePriceFields()` over the rate the Plan actually bills at — its own, or
 * the gym's system rate when it is on "Default"), so the split shown here cannot
 * drift from the one the Pricing editor previews or the one Products
 * report. Nothing is recomputed in the frontend: the tax amount (#3745) is the
 * difference of those two server figures, taken in cents by `planTaxAmount()`,
 * so net + tax = total holds exactly, with no rate applied here.
 *
 * A Plan whose gym has no tax rate at all has no split to show: it falls back to
 * the gross alone rather than to `—`, because the price *is* configured. No
 * price at all is the only `—`.
 */
export function formatPlanCurrentPrice(
  row: PlanCurrentPriceRow,
  /** `plans.tax_included_suffix` — "VAT included". */
  taxIncludedSuffix: string,
  /** `plans.price_preview` — "net €{excl} + tax €{tax} = €{incl}", already interpolated. */
  formatSplit: (excl: string, tax: string, incl: string) => string,
): string {
  if (row.current_price == null) return EMPTY_VALUE;
  if (row.amount_incl_tax == null || row.amount_excl_tax == null) {
    const gross = parseFloat(row.current_price);
    return Number.isFinite(gross) ? `€${gross.toFixed(2)}` : EMPTY_VALUE;
  }
  const incl = row.amount_incl_tax.toFixed(2);
  const tax = planTaxAmount(row.amount_excl_tax, row.amount_incl_tax).toFixed(2);
  return `€${incl} ${taxIncludedSuffix} (${formatSplit(row.amount_excl_tax.toFixed(2), tax, incl)})`;
}

/**
 * #3745 — the tax shown between the net and the VAT-inclusive total: the total
 * minus the net, in whole cents, so the three displayed figures always add up
 * (net + tax = total) whatever rounding produced the net.
 */
export function planTaxAmount(amountExclTax: number, amountInclTax: number): number {
  return (Math.round(amountInclTax * 100) - Math.round(amountExclTax * 100)) / 100;
}

/**
 * #3641 — what the Pricing editor submits as the plan's VAT-inclusive price.
 *
 * Zero is a price (a free plan), so `0` / `0.00` are accepted; a negative or
 * malformed value is refused, and an empty field is refused with its own key,
 * because an unpriced plan used to open the editor on a grey `0.00`
 * *placeholder* that read as a value and was submitted as nothing. The Save
 * then answered "must be a non-negative number" for what looked like zero.
 * A decimal comma (`0,00`) is read as a point. The API judges the number again.
 */
export type PlanPriceInput = { ok: true; price: number } | { ok: false; errorKey: 'error_price' | 'error_price_required' };

export function parsePlanPriceInput(raw: string): PlanPriceInput {
  const text = raw.trim().replace(',', '.');
  if (text === '') return { ok: false, errorKey: 'error_price_required' };
  if (!/^\d+(\.\d+)?$/.test(text)) return { ok: false, errorKey: 'error_price' };
  const price = Number(text);
  return Number.isFinite(price) && price >= 0 ? { ok: true, price } : { ok: false, errorKey: 'error_price' };
}

/** The value the Pricing editor opens on: the current price, else an explicit `0.00` — never a placeholder. */
export function initialPlanPriceInput(currentPrice: string | null): string {
  if (currentPrice == null) return '0.00';
  const n = parseFloat(currentPrice);
  return Number.isFinite(n) ? n.toFixed(2) : '0.00';
}

/**
 * The read-only rendering of one GENERAL field. `translateStatus` is the page's
 * `status.*` lookup and `translateMemberLimit` its `plans.member_limit_*` one,
 * so the read-only values read as the labels the form's own selects show.
 */
export function formatPlanGeneralField(
  row: Partial<PlanGeneralRow>,
  field: PlanGeneralField,
  translateStatus: (key: string) => string,
  translateMemberLimit: (value: string) => string,
  /** #3983: the staff member's language; Name and Description read in it (`pickTextLocale()`). */
  profileLocale?: string,
): string {
  if (profileLocale && (field.key === 'name' || field.key === 'description')) {
    const text = localizedText(rowTextValues(row, field.key), profileLocale);
    return text.trim() === '' ? EMPTY_VALUE : text;
  }
  const raw = row[field.key];
  // #3991: a Yes/No setting is never empty — an unset flag is No.
  if (field.format === 'yes_no') return isPlanFlagOn(raw) ? 'yes' : 'no';
  if (raw === null || raw === undefined || raw === '') return EMPTY_VALUE;
  if (field.format === 'status') return translateStatus(String(raw));
  if (field.format === 'member_limit') return translateMemberLimit(String(raw));
  return String(raw);
}

/** The inline form's values. Every control is controlled, so no value is ever null. */
export interface PlanGeneralFormValues extends MultilingualTexts {
  name: string;
  description: string;
  lifecycle_status: PlanLifecycleStatus;
  enrollment_status: PlanEnrollmentStatus;
  member_limit: PlanMemberLimit;
  recommended: boolean;
}

/** #3991: a stored 0/1 (or a boolean) read as a Yes/No flag; anything unset is No. */
export function isPlanFlagOn(raw: unknown): boolean {
  return raw === true || raw === 1 || raw === '1';
}

export const EMPTY_PLAN_GENERAL_FORM: PlanGeneralFormValues = {
  ...toMultilingualTexts('', '', null),
  lifecycle_status: 'draft',
  enrollment_status: 'staff_only',
  member_limit: '1',
  recommended: false,
};

/**
 * The persisted row → inline form values. `⋮ → Edit` seeds the form with this
 * and nothing else, so the form and the read-only view can only ever show the
 * same data.
 */
export function toPlanGeneralFormValues(row: PlanGeneralProfile): PlanGeneralFormValues {
  return {
    ...toMultilingualTexts(row.name, row.description, row.translations),
    lifecycle_status: row.lifecycle_status,
    enrollment_status: row.enrollment_status,
    member_limit: row.member_limit,
    recommended: isPlanFlagOn(row.recommended),
  };
}

/**
 * The `PUT /membership-plans/:id` body, byte for byte what the pre-#816 inline
 * form sent: trimmed, and an emptied description cleared to `null` rather than
 * stored as `''`. #816 changes when the form is reachable, never what it
 * submits — price and VAT in particular stay out of it, because saving them is
 * what opens a new price and files the old one in the history (#547).
 */
export function toPlanGeneralUpdatePayload(values: PlanGeneralFormValues) {
  return {
    name: values.name.trim(),
    description: values.description.trim() || null,
    // #3983: the other languages, the Products `translations` payload.
    translations: toTranslationsPayload(values.tr),
    lifecycle_status: values.lifecycle_status,
    enrollment_status: values.enrollment_status,
    member_limit: values.member_limit,
    recommended: values.recommended,
  };
}

/**
 * The one validation rule the form applies client-side: a Plan must keep a name
 * in at least one language (#4362 stage 3: English may be empty, the API's rule).
 */
export function isPlanGeneralFormValid(values: PlanGeneralFormValues): boolean {
  return hasTextInAnyLanguage(values, 'name');
}

/**
 * The Members-per-Membership chip, so the read-only row and any future control
 * read as the same badge rather than two colours that drift apart (#799 rule 11).
 */
export const memberLimitChipStyle: CSSProperties = {
  fontSize: 11,
  fontWeight: 700,
  padding: '2px 7px',
  borderRadius: 999,
  background: '#eef0ff',
  color: '#4b45c6',
};

// ─── Billing frequency (#820, labels #1128) ───────────────────────────────────
//
// The Billing & Duration section used to configure the cadence with a number box
// plus the whole `recurring_billing_unit` ENUM ("every 3 days", "every 2 years").
// #820 replaced both controls with a single dropdown of the two cadences a gym
// bills on.
//
// What is stored does not change: the pair still goes to
// `PUT /membership-plans/:id/billing-policy` as `recurring_billing_interval` +
// `recurring_billing_unit`, which is what every assignment snapshots and what
// `advanceBillingDate()` steps. The API is the enforcer
// (`api/src/domain/planBillingFrequency.ts` — the same two pairs, rejected with
// a 400 otherwise).
//
// The pair itself, the match and the **label** moved to `@/lib/billingFrequency`
// with #1128, because an Assigned Plan card renders the same cadence from
// `components/assignedPlan/` (which cannot import a page module) and because a
// Membership Plan has no frequency terminology of its own: `Monthly` and
// `Every 4 weeks` are the same words a Product billed on that period reads. This
// declaration re-exports them rather than restating them, and adds the one thing
// that is the Plan's own — the *period noun* a duration is counted in.

export {
  PLAN_BILLING_FREQUENCIES,
  planBillingFrequencyOf,
};
export type { PlanBillingFrequency };

/**
 * What each option stores, the `billing_frequency.*` key that labels the
 * frequency, and the `plans.*` key that names one of its periods.
 *
 * The two keys are two different sentences and may not be merged: the Billing
 * Frequency row reads `Every 4 weeks`, while a Paid Duration of two reads
 * `2 × 4 Weeks` (#892) — `2 × Every 4 weeks` is not English.
 */
export const PLAN_BILLING_FREQUENCY_OPTIONS: Record<
  PlanBillingFrequency,
  { interval: number; unit: string; labelKey: string; periodLabelKey: string }
> = {
  month: {
    ...PLAN_BILLING_FREQUENCY_CADENCES.month,
    labelKey: billingFrequencyLabelKey('month') as string,
    periodLabelKey: 'period_unit_month',
  },
  four_weeks: {
    ...PLAN_BILLING_FREQUENCY_CADENCES.four_weeks,
    labelKey: billingFrequencyLabelKey('four_weeks') as string,
    periodLabelKey: 'period_unit_four_weeks',
  },
};

/** A new Plan is created monthly (`DEFAULT_BILLING_POLICY`). */
export const DEFAULT_PLAN_BILLING_FREQUENCY: PlanBillingFrequency = 'month';

/** `{ interval, unit }` — what the choice stores. */
export function planBillingFrequencyCadence(freq: PlanBillingFrequency): { interval: number; unit: string } {
  const { interval, unit } = PLAN_BILLING_FREQUENCY_CADENCES[freq];
  return { interval, unit };
}

/**
 * The `PUT /membership-plans/:id/billing-policy` body, built here rather than in
 * the JSX so the section's Save and the default policy a new Plan is created
 * with cannot spell the pair out differently (#800's rule: the payload belongs
 * beside the form mapping).
 */
export function planBillingPolicyBody(freq: PlanBillingFrequency, autoRenew: boolean) {
  const { interval, unit } = planBillingFrequencyCadence(freq);
  return { recurring_billing_interval: interval, recurring_billing_unit: unit, auto_renew: autoRenew };
}

/**
 * `Every 2 months` — the pre-#820 rendering, kept for a legacy cadence that no
 * option matches. Re-exported from `@/lib/billingFrequency` under its original
 * name so the Plans page and an Assigned Plan card describe such a cadence with
 * one sentence.
 */
export const legacyBillingFrequencyText = legacyCadenceText;

// ─── Billing & Duration, in Billing Frequency periods (#892) ─────────────────
//
// A Membership Plan's Free Period / Paid Duration / Pre-paid Duration / Bonus
// Duration are **counts of the Plan's own Billing Frequency periods**, never of
// calendar months (`api/src/domain/planDuration.ts` is where that rule is
// applied to money; this is only how the number reads on screen). So the four
// fields are declared once, with the Billing Frequency the unit comes from, and
// the read-only summary, the Details modal and the editor's own suffix all
// render through `formatPlanDurationPeriods()`.

/** The four fields, in the order both halves of the section show them. */
export const PLAN_DURATION_FIELDS = [
  'free_periods', 'paid_periods', 'pay_beforehand_periods', 'bonus_periods',
] as const;

export type PlanDurationField = (typeof PLAN_DURATION_FIELDS)[number];

/** A stored `billing_policies` pair, as the Plan payload carries it. */
export interface PlanDurationCadenceSummary {
  recurring_billing_interval: number;
  recurring_billing_unit: string;
}

/**
 * How one period reads: `Month`, `4 Weeks`, or — for a Plan with no billing
 * policy, or one on a cadence outside #820's two — `null`, which is what makes
 * the value fall back to the neutral "{n} period(s)" form rather than naming a
 * frequency the Plan is not billed on. A legacy cadence is *not* spelled into
 * the duration ("2 × Every 2 months" reads as nonsense); the Billing Frequency
 * row beside it already says what the Plan bills on.
 */
export function planDurationUnitLabel(
  cadence: PlanDurationCadenceSummary | null | undefined,
  t: (key: string, values?: Record<string, unknown>) => string,
): string | null {
  if (!cadence) return null;
  const freq = planBillingFrequencyOf(cadence.recurring_billing_interval, cadence.recurring_billing_unit);
  return freq ? t(PLAN_BILLING_FREQUENCY_OPTIONS[freq].periodLabelKey) : null;
}

/**
 * What a duration field reads as: `2 × 4 Weeks` (§9 of the ticket), `2 month(s)`
 * when the Plan bills monthly — a count of monthly periods *is* a count of
 * months, and "2 × Month" would be a worse way to say so — and `2 period(s)`
 * when no frequency can be named. An unset field is "Not configured", never 0.
 */
export function formatPlanDurationPeriods(
  value: number | null | undefined,
  cadence: PlanDurationCadenceSummary | null | undefined,
  t: (key: string, values?: Record<string, unknown>) => string,
): string {
  if (value == null) return t('not_configured');
  const freq = cadence
    ? planBillingFrequencyOf(cadence.recurring_billing_interval, cadence.recurring_billing_unit)
    : null;
  if (freq === 'month') return t('months_value', { n: value });
  const unit = planDurationUnitLabel(cadence, t);
  return unit != null
    ? t('periods_value', { n: value, frequency: unit })
    : t('periods_value_plain', { n: value });
}

// ─── Example timeline (#818) ──────────────────────────────────────────────────
//
// The Plan card's simulation is the Promotion card's: one row per billing
// period, with Period / Dates / Status / Billing. The rows themselves come from
// the server (`example_timeline`, `api/src/domain/planExampleTimeline.ts`) —
// which period is Free / Pre-paid / Pay / Bonus / regular is a billing rule and
// is never re-derived here. What lives in this declaration is how a row reads:
// its status label and its Billing cell.
//
// The labels say **(benefit)**, not (promotion): these are the Plan's own
// durations and no Promotion is involved, and the Plan's read-only rows already
// refuse the Promotion's vocabulary (#816 §14).

export const PLAN_TIMELINE_STATUSES = [
  'free_plan',
  'prepaid_plan',
  'pay_plan',
  'bonus_plan',
  'pay_regular',
] as const;

export type PlanTimelineStatus = (typeof PLAN_TIMELINE_STATUSES)[number];

/** The `plans.*` key labelling each status. */
export const PLAN_TIMELINE_STATUS_LABEL_KEYS: Record<PlanTimelineStatus, string> = {
  free_plan: 'timeline_free_benefit',
  prepaid_plan: 'timeline_prepaid_benefit',
  pay_plan: 'timeline_pay_benefit',
  bonus_plan: 'timeline_bonus_benefit',
  pay_regular: 'timeline_pay_regular',
};

/** One row of the server's projection. */
export interface PlanTimelinePeriod {
  period: number;
  status: PlanTimelineStatus;
  startsOn: string;
  endsOn: string | null;
  /** The VAT-inclusive price this period charges, `null` for no charge. */
  amount: number | null;
  waived: boolean;
  /**
   * #946 — how many Pre-paid periods `amount` covers, on the single row that
   * collects the Plan's Pre-paid Duration up front; `null` on every other row.
   */
  prepaidPeriods: number | null;
  /**
   * #4378 — on the prorated stretch row (period 0) of a Plan enrolled between two dates of its
   * billing calendar: the engine's days, so the row reads as the partial period it is.
   */
  proration?: { proratedDays: number; periodDays: number };
}

export interface PlanExampleTimeline {
  available: boolean;
  reason: string | null;
  currency: string;
  anchorDate: string | null;
  periods: PlanTimelinePeriod[];
  /**
   * #1130 stage 2 — the cycle the periods belong to: how long one iteration is
   * and whether it starts again (the Plan's Auto Renew). `null` for a Plan with
   * no Billing & Duration configured, which has no cycle to group by.
   */
  cycle?: ExampleTimelineCycleInfo | null;
}

/**
 * The Billing cell — the shared rule (`lib/exampleTimeline.ts`), under the name
 * this page already used. Since #924 stage 3 the Assigned Plan card's
 * Membership Fee Simulation renders the same table, so the formatting lives in
 * one place; only the labels are the page's.
 *
 * A waived period (Free, Bonus, or a Pre-paid one already
 * collected) reads "No charge"; a charged one quotes the Plan's current price
 * as the server computed it, VAT included — never recomputed here (#817). A
 * Plan with no price yet has nothing to quote, so it reads as the admin's empty
 * value rather than as €0.00, which would claim the member is charged nothing.
 *
 * #946 — the first Pre-paid period charges the fee for every period it pays
 * for, so its cell quotes that amount (the server's, again) and names the count
 * beside it: `€210.00 VAT included · 3 periods prepaid`. Without the note the
 * row would read as a single period costing three times the Plan's price.
 */
export function formatPlanTimelineBilling(
  row: Pick<PlanTimelinePeriod, 'amount' | 'waived'>,
  /** `plans.timeline_no_charge` — "No charge". */
  noChargeLabel: string,
  /** `plans.tax_included_suffix` — "VAT included". */
  taxIncludedSuffix: string,
  /** `plans.timeline_prepaid_periods`, already pluralised by the page; `null` otherwise. */
  prepaidNote?: string | null,
): string {
  return formatExampleTimelineBilling(row, noChargeLabel, taxIncludedSuffix, prepaidNote);
}

/**
 * Row tinting, the Promotion table's own three tones: green for a period that
 * charges nothing, grey for the regular ones, amber for the Plan's paid
 * durations in between.
 *
 * It reads the row rather than its status alone since #946: the first Pre-paid
 * period *charges* (it collects the whole Pre-paid Duration), and green is this
 * table's "no charge" tone — so a charged period of a configured duration takes
 * the amber one, exactly as a Pay period of the Paid Duration does.
 */
export function planTimelineRowTone(
  row: Pick<PlanTimelinePeriod, 'status' | 'waived'>,
): 'free' | 'regular' | 'benefit' {
  return exampleTimelineRowTone(row);
}

/**
 * #1130 stage 2 — the Cycle column, and the marker under the table.
 *
 * Both are the shared rules (`lib/exampleTimeline.ts`), re-exported here for
 * the same reason the Billing cell is: a card under `components/` cannot import
 * a page module, and the Assigned Plan card renders the very same table. Which
 * iteration a row sits in and whether the cycle repeats are the engine's
 * answers — this page only turns the note's *kind* into one of its own keys.
 */
export { exampleTimelineRowCycle as planTimelineRowCycle };
export type { ExampleTimelineCycleInfo };

/** The `plans.*` key for each cycle marker. */
export const PLAN_TIMELINE_CYCLE_NOTE_KEYS = {
  repeats: 'timeline_cycle_repeats',
  once: 'timeline_cycle_once',
} as const;

/** `plans.timeline_cycle_*`, or `null` where there is no cycle to say anything about. */
export function planTimelineCycleNoteKey(cycle: ExampleTimelineCycleInfo | null | undefined): string | null {
  const note = exampleTimelineCycleNote(cycle ?? null);
  return note ? PLAN_TIMELINE_CYCLE_NOTE_KEYS[note] : null;
}

/* ── Billing Event Simulation (#915) ──────────────────────────────────────── */
//
// The wire shape and the price label are the shared projection's since #922 —
// the Promotion card renders the same section off the same types (see
// `lib/billingEventSimulation.ts` and the component beside it). Re-exported
// under the names this page already used, so the Plan keeps its own vocabulary
// (the keys resolve in the `plans.*` namespace) without a second declaration of
// the shape. A row's `period_status` is a `PlanTimelineStatus` here but typed as
// a plain string there, because the shared shape is both cards'.

export type PlanSimulationBenefit = BillingEventSimulationBenefit;
export type PlanSimulationLine = BillingEventSimulationLine;
export type PlanSimulationDate = BillingEventSimulationDate;
export type PlanBillingEventSimulation = BillingEventSimulationData;
export const planSimulationPriceLabelKey = simulationPriceLabelKey;

// ─── Location (#3744) ─────────────────────────────────────────────────────────

/**
 * #3744: what the Plans table's Center column says about a plan. The location
 * is the plan's center access (#2383/#2420) — nothing is stored beside it — so
 * this only names the case; the page resolves the words.
 */
export type PlanLocationSummary =
  | { kind: 'online' }
  | { kind: 'all_centers' }
  | { kind: 'member_default_center' }
  | { kind: 'centers'; names: string[]; online: boolean };

export function planLocationSummary(plan: {
  center_access_mode?: string | null;
  centers?: { name: string }[] | null;
  online_access?: number | boolean | null;
}): PlanLocationSummary {
  const mode = plan.center_access_mode ?? 'specific_centers';
  if (mode === 'online') return { kind: 'online' };
  if (mode === 'all_centers') return { kind: 'all_centers' };
  if (mode === 'member_default_center') return { kind: 'member_default_center' };
  const names = (plan.centers ?? []).map((c) => c.name);
  const online = Number(plan.online_access ?? 0) === 1;
  // A legacy specific plan naming nothing is unrestricted (resolveCenterAccess()).
  if (names.length === 0 && !online) return { kind: 'all_centers' };
  return { kind: 'centers', names, online };
}

/** An Online plan's location never changes; a physical one never becomes Online (#3744). */
export function isOnlinePlan(plan: { center_access_mode?: string | null }): boolean {
  return plan.center_access_mode === 'online';
}

/** #3884: the center applicability a physical plan is configured with (create form and Centers editor). */
export const PHYSICAL_CENTER_ACCESS_MODES = ['all_centers', 'member_default_center', 'specific_centers'] as const;
export type PhysicalCenterAccessMode = (typeof PHYSICAL_CENTER_ACCESS_MODES)[number];

/** #3884: the create form's location — a type, then (physical) the center applicability. */
export type PlanCreationLocationForm = {
  /** `''` (not chosen), `'physical'` or `'online'`. */
  type: '' | 'physical' | 'online';
  mode: PhysicalCenterAccessMode;
  centerIds: number[];
};

export function emptyPlanCreationLocation(): PlanCreationLocationForm {
  return { type: '', mode: 'all_centers', centerIds: [] };
}

/**
 * #3884: the `POST /membership-plans` location fields, or the locale key of the
 * error that blocks saving. The API judges the same rules
 * (`parsePlanCreationLocation()`); this only stops an empty request early.
 */
export function planCreationLocationPayload(
  form: PlanCreationLocationForm,
): { body: Record<string, unknown> } | { errorKey: string } {
  if (form.type === 'online') return { body: { location: 'online' } };
  if (form.type !== 'physical') return { errorKey: 'plans.error_location_required' };
  if (form.mode !== 'specific_centers') return { body: { location: 'physical', center_access_mode: form.mode } };
  if (form.centerIds.length === 0) return { errorKey: 'plans.error_specific_centers_required' };
  return { body: { location: 'physical', center_access_mode: 'specific_centers', center_ids: form.centerIds } };
}

/**
 * #3884: whether the Centers editor's Save is blocked by an empty Specific
 * centers selection. A plan already holding that legacy configuration (specific
 * centers, none named, no On-line) keeps it — the API's
 * `emptySpecificCentersRefused()` says the same.
 */
export function centersEditBlocked(
  plan: { center_access_mode?: string | null; centers?: unknown[] | null; online_access?: number | boolean | null },
  mode: string,
  selectedIds: number[],
): boolean {
  if (mode !== 'specific_centers' || selectedIds.length > 0) return false;
  const legacyEmpty = (plan.center_access_mode ?? 'specific_centers') === 'specific_centers'
    && (plan.centers ?? []).length === 0 && Number(plan.online_access ?? 0) !== 1;
  return !legacyEmpty;
}

/** #3744: the Plans table's sortable columns, as `GET /membership-plans?sort=` names them. */
/** `position` is #3989's custom order (no header), the list's default. */
export type PlanSortKey = 'position' | 'name' | 'description' | 'created_by' | 'created_at' | 'status' | 'enrollment' | 'center';
/** The keys a column header sorts by. */
export const PLAN_SORT_KEYS: readonly PlanSortKey[] = ['name', 'description', 'created_by', 'created_at', 'status', 'enrollment', 'center'];
export const DEFAULT_PLAN_SORT = { key: 'position' as PlanSortKey, direction: 'asc' as const };

/**
 * #3989: a Plan may be dragged only while the list shows the custom order
 * (a column header sorting it would hide where the plan lands) and the user
 * can write plans.
 */
export function plansReorderable(sort: { key: PlanSortKey; direction: 'asc' | 'desc' }, canWrite: boolean): boolean {
  return customOrderReorderable(sort, 'position', canWrite);
}

// ─── Card summary (#4071) ─────────────────────────────────────────────────────

/** One Product line of a Membership Plan as the Cards view summarises it. */
export interface PlanCardBenefit {
  key: string;
  /** The product name, prefixed `N × ` when more than one unit is included. */
  label: string;
  /** The Product's own billing frequency label; `null` when none applies. */
  frequencyLabel: string | null;
  /** The plan line is optional (`mandatory === false`), never inferred otherwise. */
  optional: boolean;
}

/**
 * #4071: the Cards view's product summary. The frequency is the Product's own
 * (`product_billing_frequency`, through the shared `billing_frequency` labels),
 * never the Plan's cadence, and Optional is the plan line's `mandatory` flag.
 * Order and labels are the rows' own.
 */
export function planCardBenefits(
  rows: ReadonlyArray<{
    product_id: number;
    product_name: string;
    quantity: number;
    product_billing_frequency?: string | null;
    mandatory?: boolean | number | null;
  }>,
  tFreq: (key: string) => string,
): PlanCardBenefit[] {
  return rows.map((r) => ({
    key: `${r.product_id}`,
    label: r.quantity > 1 ? `${r.quantity} × ${r.product_name}` : r.product_name,
    frequencyLabel: billingFrequencyLabel(r.product_billing_frequency, tFreq),
    optional: r.mandatory === false || r.mandatory === 0,
  }));
}
