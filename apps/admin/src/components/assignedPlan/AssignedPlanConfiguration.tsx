'use client';

// #635 stage 6 — the Assigned Plan's own commercial configuration.
//
// §9: the Assigned Membership Plan exposes the same structure as the Membership
// Plan it came from — BILLING & DURATION plus ONE-OFF / SESSION / PERIOD
// BENEFITS. #4606: the card has one Edit, one Save and one Cancel — Edit opens
// every editable section here at once, each with its own draft, and the card's
// Save sends them together (`useEditSessionStep()`). Billing & Duration is the
// agreement as it was assigned and stays read-only, in Edit mode too.
//
// What is shown is the assignment's *snapshot* (§11–§14), never the live
// catalogue: the prices are the ones frozen when the plan was assigned, which
// is why each benefit line shows its own unit price rather than the Product
// Item's current one. Saving a section edits this member's snapshot alone
// (§15) — the source Plan and every other assignment of it are untouched — and
// since stage 3 that is also what the assignment bills, so the Billing
// Simulation moves with it.
//
// Nothing is computed here (CLAUDE.md: no business logic in the frontend): the
// server returns the section after each save and the card re-reads the rest.
//
// #924 stage 5 — these five are the card's own sections, not a nested group:
// they are the contiguous slice of `ASSIGNED_PLAN_SECTION_ORDER` named
// `ASSIGNED_PLAN_CONFIGURATION_SECTIONS` (assignedPlanProfile.ts), rendered with
// the same `CardSection` heading and hairline as every other section of the
// card, so an Assigned Plan reads at one level exactly as a Membership Plan does
// (§1). `cardEditing` is the card's Edit mode flag (#897); leaving the mode
// discards every draft.

import React, { useEffect, useState } from 'react';
import { useEditSessionStep } from '@/components/EditSession';
import { draftChanged } from '@/lib/editSession';
import { BENEFIT_SECTION_SAVE_ORDER, FEE_BENEFIT_SAVE_ORDER } from './editSessionOrder';
import { useTranslations } from 'next-intl';
import { BILLING_FREQUENCY_NAMESPACE, cadenceFrequencyLabel, planBillingFrequencyOf } from '@/lib/billingFrequency';
import { prepaidBreakdownLabel, type PrepaidBreakdownGroup } from '@/lib/prepaidBreakdown';
import { useApiClient } from '@/lib/apiClient';
import { useToast } from '@/components/Toast';
import { CardSection } from '@/components/CardSection';
import { BillingDurationExplanations } from '@/components/BillingDurationExplanations';
import { BillingDurationSummary, billingDurationItems } from '@/components/BillingDurationSummary';
import { benefitTreatmentLabel } from '@/components/ProductBenefits';
import {
  CircularThumbnail, DraftPromotionPicker, PlanPromotionRow, ProductDetailModal, PromotionDetailModal,
  useAppliedPromotionToggle,
} from './AssignedPlanPromotions';
import { thumbnailSrc } from './promotionPlacement';
import { memberAllocations, splitLineAmount } from '@/lib/planUnitAssignees';
import { planAccessLabel, type PlanAccessEntry } from '@/lib/planAccess';
import {
  feeRowAdjustment, feeRowFinalPrice, membershipFeeRowSlots, type FeeBeneficiary,
} from '@/lib/membershipFeeRows';
import { membershipFeeScopeLabelKey } from '@/lib/membershipFeeScope';
import {
  formControlStyle,
  formFieldLabelStyle,
  formHelpTextStyle,
  mutedTextColor,
} from '@/components/formChrome';
import {
  BenefitFrequencyColumn,
  ProductBenefitRow,
  ProductBenefitView,
} from '@/components/ProductBenefits';
import {
  LineEntry,
  canRemoveLine,
  entriesAdjustmentsValid,
  pairLineEntries,
  rowAdjustment,
  withEntryAdjustment,
} from './inlineLineEdit';
import { invalidBenefitValueRow, toBenefitItems } from '@/lib/benefitEditing';
import {
  DIRECT_ADJUSTMENT_CHOICES, NO_ADJUSTMENT, adjustmentOptionKey, adjustmentTakesValue, adjustmentValueIsAmount,
  feeAdjustmentDraft, feeBenefitRequest, withAdjustmentAction,
  type AdjustmentDraft,
} from '@/lib/directAdjustment';
import { useGym } from '@/context/GymContext';
import { gymRoles } from '@/config/permissions';
import { configurationEndpoints } from './configurationEndpoints';
import {
  offerAsLine, offerFromLine, offerViewRow, optionalToggleEnabled, sortPlanSectionRows, withOptionalProduct,
  type OptionalPlanOffer,
} from './optionalProducts';
import { YesNoToggle, YesNoToggleValue } from '@/components/YesNoToggle';
import type {
  AppliedPromotion,
  AssignedPlanSnapshot,
  AssignedPlanSnapshotBenefit,
  MembershipFeePromotion,
} from './types';
import { membershipFeePromotionColumns, type FeePromotionLabel } from '@/lib/membershipFeePromotions';

// Mirrors SNAPSHOT_EDITABLE_STATUSES in api/src/api/user-memberships.ts (a Draft
// is fully editable, #1108): a
// cancelled or expired assignment is history — it bills nothing further, so its
// configuration is read-only.
const EDITABLE_STATUSES = ['in_cart', 'active', 'paused'];

// Stage 13: Pre-paid Duration beside the Paid Duration it is a slice of —
// the same four fields, in the same order, as the Plan's own section. #892:
// each is a count of this assignment's own Billing Frequency periods.
const DURATION_FIELDS = ['free_periods', 'paid_periods', 'pay_beforehand_periods', 'bonus_periods'] as const;

type BenefitSection = 'oneoff' | 'session' | 'periodical';

const BENEFIT_SECTIONS: {
  section: BenefitSection;
  endpoint: string;
  titleKey: string;
  emptyKey: string;
  snapshotKey: keyof Pick<AssignedPlanSnapshot, 'oneoff_benefits' | 'session_benefits' | 'periodical_benefits'>;
  /**
   * #924 stage 1: true for all three sections, as on the Membership Plan card
   * (#916). The column is what a One-off line has no value for, and it must
   * still occupy its place with a "—" rather than disappear and shift every
   * column after it — the three sections have to read as one table.
   */
  showFrequency: boolean;
  /**
   * #918/#924 §5 — *which* Frequency the read-only column shows. The Session
   * section shows the renewal Frequency this assignment was agreed
   * ("2 sessions every week"), which the snapshot carries; the other two show
   * the Product's own billing frequency, as frozen on the line.
   *
   * The **editor** stays on the item frequency (the prop's default) whichever
   * section is open: the assignment's section `PUT` takes `product_id` +
   * `quantity` alone and deliberately keeps a kept line's agreed Frequency
   * (#918), so a control here would be one that changes nothing.
   */
  viewFrequencyColumn: BenefitFrequencyColumn;
}[] = [
  { section: 'oneoff', endpoint: 'oneoff-benefits', titleKey: 'benefits_oneoff', emptyKey: 'no_oneoff_benefits', snapshotKey: 'oneoff_benefits', showFrequency: true, viewFrequencyColumn: 'item' },
  { section: 'session', endpoint: 'session-benefits', titleKey: 'benefits_session', emptyKey: 'no_session_benefits', snapshotKey: 'session_benefits', showFrequency: true, viewFrequencyColumn: 'benefit' },
  { section: 'periodical', endpoint: 'periodical-benefits', titleKey: 'benefits_period', emptyKey: 'no_period_benefits', snapshotKey: 'periodical_benefits', showFrequency: true, viewFrequencyColumn: 'item' },
];

/**
 * #4606 — a Product section's draft: its rows as the grid draws them, each paired with the row
 * its replace-all `PUT` sends (`inlineLineEdit.ts`), and the held Optional lines the draft turned
 * off, which keep a row (off) so they can be turned back on before Save.
 */
interface SectionDraft {
  entries: LineEntry<AssignedPlanSnapshotBenefit>[];
  extraOffers: OptionalPlanOffer[];
}

interface Props {
  assignedPlanId: number;
  /**
   * #2966 stage 10 — a plan added to the member's cart, which has no assignment: the editor writes
   * through `/product-sets/:setId/plans/:planSnapshotId/…` instead (`configurationEndpoints()`), and
   * offers no Billing frequency. Absent for an assignment.
   */
  cartPlan?: { productSetId: number; planSnapshotId: number } | null;
  /** The assignment's stored status — a terminal one is read-only. */
  planStatus: string;
  snapshot: AssignedPlanSnapshot;
  /** #2483 — the applied Promotions (each from its own snapshot), to name the ones touching each line and the fee. */
  promotions?: AppliedPromotion[];
  /** #2483 — the fee quoted VAT-inclusive and the one the engine resolves for the current cycle. */
  feeInclTax?: number | null;
  feeTaxPercent?: number | null;
  currentFee?: number | null;
  /** #2802 — the access the plan grants each beneficiary, drawn as €0 rows under the fee. */
  planAccess?: PlanAccessEntry[];
  /**
   * #2834 stage 2 — the assignment's Membership Fee scope (its plan snapshot's) and its
   * beneficiaries: one fee row for a `per_family` plan, one per beneficiary for `per_member`.
   */
  feeScope?: string | null;
  beneficiaries?: FeeBeneficiary[];
  /** #2945 — the current-cycle fee of each beneficiary whose fee carries its own discount. */
  currentFeeByMember?: Record<string, number> | null;
  /** #3753 — the Promotions the engine applied to the current cycle's fee (`membership_fee_promotions`). */
  engineFeePromotions?: MembershipFeePromotion[] | null;
  /**
   * #3960 stage 3 — the Pay Beforehand lump an applied Promotion collects, as the Membership Fee
   * Simulation's engine resolved it (`example_timeline.prepaidLump.breakdown`). Worded under the
   * fee's Promotion Benefit; `null` when no applied Promotion prepays.
   */
  feePrepaidBreakdown?: PrepaidBreakdownGroup[] | null;
  /**
   * Whether the card is in Edit mode (#797/#897). Outside it every section is
   * read-only. #4606: in it every editable section is open at once.
   */
  cardEditing: boolean;
  /** #4606: the card's one Save is running, so no draft changes under it. */
  saving?: boolean;
  canWrite: boolean;
  readOnlyTitle?: string;
  /**
   * #2853 — the Draft's plan takes Promotions now (`promotions_selectable`, the
   * apply path's rule), with the plan and the owner the catalogue is read for:
   * in Edit mode the Plan Promotions section then offers every available one.
   */
  promotionsSelectable?: boolean;
  membershipPlanId?: number | null;
  ownerMemberId?: number | null;
  /** Re-reads the expanded card (and with it the Billing Events section). */
  onChanged: () => void;
}

function fmtMoney(v: number | string | null) {
  return v != null ? `€${Number(v).toFixed(2)}` : '—';
}

/** #4435 — `POST …/fee-benefit/preview`'s answer, the fee rows' figures as `GET /user-memberships/:id` reports them. */
interface FeeBenefitPreview {
  membership_fee: number | null;
  membership_fee_by_member: Record<string, number> | null;
}

/** How long typing pauses before the preview is asked for. */
const FEE_PREVIEW_DEBOUNCE_MS = 300;

/** #4338 stage 2 — a frozen line's Direct Adjustment (`lib/directAdjustment.ts`). */
function adjustmentDraftOf(b: AssignedPlanSnapshotBenefit): AdjustmentDraft {
  return rowAdjustment({
    direct_adjustment_action: b.direct_adjustment_action ?? null,
    direct_adjustment_value: b.direct_adjustment_value ?? null,
  } as ProductBenefitRow);
}

/**
 * A frozen benefit line as the shared editor's draft row. The snapshot keeps
 * the item's name and frequency as they were agreed, so the picker shows what
 * was agreed even after the Product is renamed or retired; `status` is
 * 'active' because the snapshot does not carry the catalogue's current state
 * and a frozen line is never "inactive" as far as this assignment goes.
 */
function toDraftRow(b: AssignedPlanSnapshotBenefit): ProductBenefitRow {
  return {
    product_id: b.product_id,
    quantity: b.quantity,
    product_name: b.item_name,
    product_type: b.item_type,
    product_billing_frequency: b.item_billing_frequency,
    product_status: 'active',
    // #2093 stage 2: the agreed treatment and renewal Frequency travel with the
    // draft, so the shared engine edits them and an unedited line round-trips.
    action: b.action,
    value: b.value,
    ...(b.frequency !== undefined && { frequency: b.frequency }),
    // #2624 stage 2: whether the line may be removed, and its own Direct
    // Discount, the one thing staff change on an agreed line (§5).
    mandatory: b.mandatory !== false,
    // #4338 stage 2: the line's Direct Adjustment as the server reports it, so an unedited line
    // round-trips the stored pair and never clears it.
    ...(() => {
      const adj = adjustmentDraftOf(b);
      return {
        direct_adjustment_action: adj.action === '' ? NO_ADJUSTMENT : adj.action,
        direct_adjustment_value: adj.value === '' ? null : adj.value,
      };
    })(),
    // #2657 stage 3: a line held per member keeps its member, so its own Direct
    // Discount and ✕ edit that member's line alone.
    ...(b.assigned_member_id != null && {
      assigned_member_id: b.assigned_member_id,
      member_name: b.unit_assignees?.[0]?.name ?? null,
    }),
    // #3629 stage 3: that member already held this One per Member Product (the line is 0).
    ...(b.already_owned && { already_owned: true }),
  };
}

/**
 * #924 stage 1 — the same frozen line as the shared read-only grid's row.
 *
 * Everything the card shows is the snapshot's: the agreed treatment, the agreed
 * renewal Frequency and the two prices the server computed from the frozen
 * price (§17). It is built on `toDraftRow()` rather than beside it, so the half
 * that reads and the half that writes cannot disagree about what a line is
 * (#797) — what the editor adds to it is nothing, and what it leaves out of the
 * payload is the point: `toBenefitItems()` sends only the keys a draft row
 * carries, and the assignment's `PUT` takes quantity alone.
 */
function toViewRow(
  b: AssignedPlanSnapshotBenefit, promotionNames: Map<number, string[]>,
  promotionBenefits: Map<number, string[]>,
): ProductBenefitRow {
  return {
    ...toDraftRow(b),
    applied_tax_percent: b.applied_tax_percent ?? null,
    applied_promotions: promotionNames.get(b.product_id) ?? [],
    applied_promotion_benefits: promotionBenefits.get(b.product_id) ?? [],
    direct_discount_line_incl_tax: b.direct_discount_line_incl_tax ?? null,
    frequency: b.frequency,
    original_price_incl_tax: b.original_price_incl_tax,
    final_price_incl_tax: b.final_price_incl_tax,
    original_line_price_incl_tax: b.original_line_price_incl_tax,
    final_line_price_incl_tax: b.final_line_price_incl_tax,
  };
}

/**
 * #2657 stage 2 — a frozen line as the rows of the Member column: one row per family
 * member who holds units of an Individual Product, each with the units it holds, and one
 * row for a Shared Product (`memberAllocations()`), whose Member reads *Family* (#3642,
 * `familyLabel`, the per-family fee row's own word). The per-unit
 * prices are the server's as they are; the line totals are the server's spread over the
 * rows' units so the rows add up to the line (`splitLineAmount()`). Each row keeps its
 * source line for the thumbnail.
 */
function toAllocationRows(
  b: AssignedPlanSnapshotBenefit, promotionNames: Map<number, string[]>,
  promotionBenefits: Map<number, string[]>, familyLabel: string,
): { line: AssignedPlanSnapshotBenefit; row: ProductBenefitRow }[] {
  const base = toViewRow(b, promotionNames, promotionBenefits);
  const allocations = memberAllocations(b);
  if (allocations.length === 1) {
    const a = allocations[0];
    return [{ line: b, row: { ...base, member_name: a.family ? familyLabel : a.member_name } }];
  }
  const qty = allocations.map((a) => a.quantity);
  const original = splitLineAmount(b.original_line_price_incl_tax, qty);
  const final = splitLineAmount(b.final_line_price_incl_tax, qty);
  const discount = splitLineAmount(b.direct_discount_line_incl_tax, qty);
  return allocations.map((a, i) => ({
    line: b,
    row: {
      ...base,
      member_name: a.member_name,
      quantity: a.quantity,
      original_line_price_incl_tax: original[i],
      final_line_price_incl_tax: final[i],
      direct_discount_line_incl_tax: discount[i],
    },
  }));
}

export function AssignedPlanConfiguration({
  assignedPlanId, planStatus, snapshot, promotions = [], feeInclTax = null, feeTaxPercent = null, currentFee = null, planAccess = [], feeScope = null, beneficiaries = [], currentFeeByMember = null, engineFeePromotions = null, feePrepaidBreakdown = null, cardEditing, saving = false, canWrite, readOnlyTitle,
  promotionsSelectable = false, membershipPlanId = null, ownerMemberId = null, onChanged, cartPlan = null,
}: Props) {
  const endpoints = configurationEndpoints(cartPlan
    ? { kind: 'cart_plan', productSetId: cartPlan.productSetId, planSnapshotId: cartPlan.planSnapshotId }
    : { kind: 'assignment', assignedPlanId });
  const t = useTranslations('assigned_plans_page');
  // #1128: the frozen cadence reads as the frequency it is ("Monthly"), not as
  // the stored pair ("1 × Month").
  const tFreq = useTranslations(BILLING_FREQUENCY_NAMESPACE);
  const tp = useTranslations('promotions');
  const tPlans = useTranslations('plans');
  const { apiFetch } = useApiClient();
  const { toast } = useToast();

  // #2483 — which applied Promotions grant each Product, and which touch the
  // Membership Fee. Names only: every amount stays the server's.
  const applied = promotions.filter((p) => p.status === 'applied');
  const promotionNamesByProduct = new Map<number, string[]>();
  const promotionBenefitsByProduct = new Map<number, string[]>();
  for (const p of applied) {
    for (const g of [...p.session_grants, ...p.oneoff_grants, ...p.periodical_grants]) {
      if (g.product_id == null) continue;
      const names = promotionNamesByProduct.get(g.product_id) ?? [];
      const benefits = promotionBenefitsByProduct.get(g.product_id) ?? [];
      if (!names.includes(p.promotion_name)) {
        names.push(p.promotion_name);
        // The grant's own frozen action/value (#635 §16), worded in the Promotion's voice.
        benefits.push(benefitTreatmentLabel(tp as any, 'promotion', { action: g.action, value: g.value } as any));
      }
      promotionNamesByProduct.set(g.product_id, names);
      promotionBenefitsByProduct.set(g.product_id, benefits);
    }
  }
  const feePromotions = applied
    .filter((p) => p.membership_fee_benefits.some((b) => b.enabled && b.action && b.action !== 'no_benefit'));
  // #3753 — the engine's own answer for this cycle first (a Free/Bonus promotional period
  // included), then any applied Promotion with a configured fee benefit not pricing this cycle.
  const feePromotionColumns = membershipFeePromotionColumns(engineFeePromotions, feePromotions.map((p) => ({
    promotion_name: p.promotion_name,
    benefits: p.membership_fee_benefits
      .filter((b) => b.enabled && b.action && b.action !== 'no_benefit')
      .map((b) => ({ action: b.action as string, value: b.value ?? null })),
  })));
  const feePromotionText = (l: FeePromotionLabel) => (l.kind === 'period'
    ? t(`timeline_${l.periodStatus}` as any)
    : benefitTreatmentLabel(tp as any, 'promotion', { action: l.action, value: l.value } as any));
  const sharedFeeAdjustment = feeAdjustmentDraft(snapshot.personal_fee_benefit);
  // #4435 — the fee rows' Final Price for the adjustment being typed, from
  // `POST …/fee-benefit/preview`; null shows the stored price (not editing, nothing changed, an
  // invalid value, or a target with no preview). Never persisted: Save is still the only write.
  const [feePreview, setFeePreview] = useState<FeeBenefitPreview | null>(null);
  // #2626 — the Membership Fee as one row of the shared Product grid. The
  // Benefit column is the Personal Membership Fee Benefit (#772, the direct
  // benefit agreed with this member); the Promotions touching the fee and their
  // own frozen treatment fill the Promotion columns; the two prices are the
  // VAT-inclusive fee and the one the billing engine resolves for this cycle.
  const feeRow: ProductBenefitRow = {
    product_id: 0,
    quantity: 1,
    product_name: t('fee_breakdown_fee'),
    product_type: 'membership_fee',
    product_billing_frequency: planBillingFrequencyOf(
      snapshot.recurring_billing_interval, snapshot.recurring_billing_unit,
    ),
    product_status: 'active',
    // #4338 stage 2: the fee has no Plan Benefit of its own; the Personal Membership Fee Benefit
    // (#772) is its Direct Adjustment, the one thing staff edit on the fee in place.
    action: 'no_benefit',
    value: null,
    direct_adjustment_action: sharedFeeAdjustment.action === '' ? NO_ADJUSTMENT : sharedFeeAdjustment.action,
    direct_adjustment_value: sharedFeeAdjustment.value === '' ? null : sharedFeeAdjustment.value,
    mandatory: true,
    applied_tax_percent: feeTaxPercent,
    applied_promotions: feePromotionColumns.names,
    applied_promotion_benefits: feePromotionColumns.benefits.map(feePromotionText),
    // #3960 stage 3 — the lump's periods under the configured benefit; the server's groups, only worded here.
    promotion_benefit_note: feePromotionColumns.benefits.length > 0
      ? prepaidBreakdownLabel(feePrepaidBreakdown, tFreq as never, (amount) => fmtMoney(amount)) : null,
    direct_discount_line_incl_tax: null,
    original_price_incl_tax: feeInclTax ?? (snapshot.membership_fee_price != null ? Number(snapshot.membership_fee_price) : null),
    final_price_incl_tax: feePreview ? feePreview.membership_fee : currentFee,
    // #3093: a pre-paid duration charges several periods up front, so the Base Price says
    // how many it is multiplied by (display only; the Final Price is the engine's).
    original_price_note: Number(snapshot.pay_beforehand_periods) > 1
      ? t('fee_prepaid_multiplier', { count: Number(snapshot.pay_beforehand_periods) }) : null,
    original_line_price_incl_tax: null,
    final_line_price_incl_tax: null,
  };
  // #2834 stage 2 (#2800's rule) — `per_family`: one fee row, Member column *Family*;
  // `per_member`: one fee row per beneficiary, naming that beneficiary. Each row is one
  // fee at the server's price; the engine is what multiplies the charge.
  // #2945 — each row reads its own Direct Adjustment and the fee priced with it.
  const feeSlots = membershipFeeRowSlots(feeScope, beneficiaries);
  const initialFeeAdjustments = feeSlots.map((slot) => feeRowAdjustment(slot, sharedFeeAdjustment));
  const feeRows: ProductBenefitRow[] = feeSlots.map((slot) => {
    const adj = feeRowAdjustment(slot, sharedFeeAdjustment);
    return {
      ...feeRow,
      member_name: slot.family ? t('fee_member_family') : slot.member_name,
      direct_adjustment_action: adj.action === '' ? NO_ADJUSTMENT : adj.action,
      direct_adjustment_value: adj.value === '' ? null : adj.value,
      // #4435 — while the adjustment is edited, the server's preview of the typed one.
      final_price_incl_tax: feePreview
        ? feeRowFinalPrice(slot, feePreview.membership_fee, feePreview.membership_fee_by_member)
        : feeRowFinalPrice(slot, currentFee, currentFeeByMember),
    };
  });
  // #2802 — the access the plan grants (its centers, On-line), one row per beneficiary at
  // quantity 1 and €0. The entries are the server's, from the plan's own access
  // configuration; the rows are display only and no total reads them.
  const accessRows: ProductBenefitRow[] = planAccess.flatMap((entry, i) => {
    const label = planAccessLabel(entry);
    if (!label) return [];
    return [{
      product_id: -(i + 1),
      quantity: 1,
      product_name: t(label.key as any, label.values as any),
      product_type: 'plan_access',
      // #3094: access follows the Membership Fee's Billing Frequency.
      product_billing_frequency: feeRow.product_billing_frequency,
      product_status: 'active',
      action: 'no_benefit',
      value: null,
      member_name: entry.member_name,
      applied_tax_percent: null,
      applied_promotions: [],
      applied_promotion_benefits: [],
      direct_discount_line_incl_tax: null,
      original_price_incl_tax: 0,
      final_price_incl_tax: 0,
      original_line_price_incl_tax: null,
      final_line_price_incl_tax: null,
    } as ProductBenefitRow];
  });

  // #2657 — a Promotion applies to the whole plan, so each application (standing
  // or spent) is drawn once, in its own row below Period Benefits, rather than
  // under every Product line it grants (#2478). One toggle per card.
  const promotionToggle = useAppliedPromotionToggle(assignedPlanId, onChanged);
  const toggleGate = { cardEditing, canWrite, readOnlyTitle };
  // #2853: a Draft's Plan Promotions are chosen from the live catalogue, in Edit mode.
  const draftPicker = cardEditing && planStatus === 'in_cart' && promotionsSelectable
    && membershipPlanId != null && ownerMemberId != null;
  const [productDetail, setProductDetail] = useState<AssignedPlanSnapshotBenefit | null>(null);
  const [promotionDetail, setPromotionDetail] = useState<AppliedPromotion | null>(null);

  // #2835: the fee's Direct Adjustment as chosen in its own cells. #2945: one per fee row, so a
  // per-member plan's rows are edited independently.
  const [feeAdjustments, setFeeAdjustments] = useState<AdjustmentDraft[]>([]);
  // #4606: every Product section's draft, present while the card is in Edit mode.
  const [sectionDrafts, setSectionDrafts] = useState<Partial<Record<BenefitSection, SectionDraft>>>({});

  const editable = cardEditing && canWrite && EDITABLE_STATUSES.includes(planStatus);
  // #4338 stage 2 — only a Gym Manager changes a Direct Adjustment; every other profile reads it,
  // In Cart included. The API refuses the change too (`403 direct_adjustment_admin_only`).
  const { activeGym, isSuperadmin } = useGym();
  const isGymManager = isSuperadmin || (activeGym != null && gymRoles(activeGym).includes('admin'));
  const editTitle = canWrite ? undefined : readOnlyTitle;
  // #4338 stage 2: the Direct Adjustments are a Gym Manager's to change.
  const adjustmentsEditable = editable && isGymManager;

  /**
   * The rows a section's replace-all `PUT` sends for its stored lines: one per member of an
   * Individual Product (#2657 stage 3), one for a Shared one.
   */
  function sectionDraftRows(rows: AssignedPlanSnapshotBenefit[]): ProductBenefitRow[] {
    return rows.flatMap((b) => {
      const row = toDraftRow(b);
      if (b.assigned_member_id != null) return [row];
      const allocations = memberAllocations(b);
      if (allocations.every((a) => a.member_id == null)) return [row];
      return allocations.map((a) => ({ ...row, assigned_member_id: a.member_id, member_name: a.member_name, quantity: a.quantity }));
    });
  }

  // #2835: a section keeps its grid in Edit mode; each drawn row is paired with the row its `PUT`
  // sends. #2657 stage 3: an Individual Product is edited one member's line at a time — a line the
  // server still holds unsplit opens as its members' rows, exactly the rows the grid already draws,
  // and saving them is what stores one line per member.
  function seedSection(rows: AssignedPlanSnapshotBenefit[]): SectionDraft {
    const views = rows.flatMap((b) => toAllocationRows(b, promotionNamesByProduct, promotionBenefitsByProduct, t('fee_member_family')));
    return { entries: pairLineEntries(views, sectionDraftRows(rows)), extraOffers: [] };
  }

  function sectionRows(section: BenefitSection): AssignedPlanSnapshotBenefit[] {
    const def = BENEFIT_SECTIONS.find((d) => d.section === section)!;
    return snapshot[def.snapshotKey] ?? [];
  }

  function sectionDirty(section: BenefitSection, draft: SectionDraft | undefined): boolean {
    return draft != null && draftChanged(sectionDraftRows(sectionRows(section)), draft.entries.map((e) => e.draft));
  }

  // #4606: entering Edit mode seeds every section's draft at once; leaving it (the card's Cancel
  // or Done Editing) discards them. A re-read of the card while editing (a Promotion applied in
  // place) re-seeds only the sections the draft has not changed, so nothing chosen is lost.
  useEffect(() => {
    if (!editable) {
      setSectionDrafts({});
      setFeeAdjustments([]);
      setFeePreview(null);
      return;
    }
    setSectionDrafts((prev) => {
      const next: Partial<Record<BenefitSection, SectionDraft>> = {};
      for (const { section, snapshotKey } of BENEFIT_SECTIONS) {
        const current = prev[section];
        next[section] = current && sectionDirty(section, current) ? current : seedSection(snapshot[snapshotKey] ?? []);
      }
      return next;
    });
    setFeeAdjustments((prev) => (prev.length === initialFeeAdjustments.length && draftChanged(initialFeeAdjustments, prev)
      ? prev : initialFeeAdjustments));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editable, snapshot]);

  // #4435 — recalculate the fee rows' Final Price as the adjustment is typed: the same body Save
  // would send (`feeBenefitRequest()`), priced by the server's resolver, debounced, the latest
  // answer winning. Nothing is written; Cancel clears it and the stored price shows again.
  const feePreviewKey = adjustmentsEditable && feeAdjustments.length > 0 ? JSON.stringify(feeAdjustments) : null;
  useEffect(() => {
    if (feePreviewKey == null || endpoints.feeBenefitPreview == null) return;
    const payload = feeBenefitRequest(feeSlots, initialFeeAdjustments, feeAdjustments, sharedFeeAdjustment);
    if (payload === 'invalid' || payload === 'unchanged') { setFeePreview(null); return; }
    let stale = false;
    const timer = setTimeout(() => {
      apiFetch<FeeBenefitPreview>(endpoints.feeBenefitPreview!, { method: 'POST', body: JSON.stringify(payload) })
        .then((res) => { if (!stale) setFeePreview(res); })
        .catch(() => { if (!stale) setFeePreview(null); });
    }, FEE_PREVIEW_DEBOUNCE_MS);
    return () => { stale = true; clearTimeout(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [feePreviewKey, endpoints.feeBenefitPreview]);

  // #4606: the card's one Save sends these, in `editSessionOrder.ts`'s order. The fee's Direct
  // Adjustment is its Personal Membership Fee Benefit (#772, #2835, #4338 stage 2): replace-all,
  // only the rows staff changed (#2945).
  const feeRequest = () => feeBenefitRequest(feeSlots, initialFeeAdjustments, feeAdjustments, sharedFeeAdjustment);
  useEditSessionStep('fee_benefit', FEE_BENEFIT_SAVE_ORDER, adjustmentsEditable, {
    dirty: feeAdjustments.length > 0 && feeRequest() !== 'unchanged',
    validate: () => (feeRequest() === 'invalid' ? t('direct_adjustment_invalid') : null),
    save: async () => {
      const payload = feeRequest();
      if (payload === 'invalid' || payload === 'unchanged') return;
      await apiFetch(endpoints.feeBenefit, { method: 'PUT', body: JSON.stringify(payload) });
    },
  });

  function sectionStep(section: BenefitSection) {
    const def = BENEFIT_SECTIONS.find((d) => d.section === section)!;
    const draft = sectionDrafts[section];
    const rows = draft ? draft.entries.map((e) => e.draft) : [];
    return {
      dirty: sectionDirty(section, draft),
      validate: () => {
        if (!draft) return null;
        if (!entriesAdjustmentsValid(draft.entries)) return t('direct_adjustment_invalid');
        // #2093: every line is validated before anything is sent.
        const row = invalidBenefitValueRow(rows);
        return row ? t('benefit_value_required', { item: row.product_name }) : null;
      },
      save: async () => {
        await apiFetch(endpoints.benefits(section, def.endpoint), { method: 'PUT', body: JSON.stringify({ items: toBenefitItems(rows) }) });
      },
    };
  }
  useEditSessionStep('oneoff', BENEFIT_SECTION_SAVE_ORDER.oneoff, editable, sectionStep('oneoff'));
  useEditSessionStep('session', BENEFIT_SECTION_SAVE_ORDER.session, editable, sectionStep('session'));
  useEditSessionStep('periodical', BENEFIT_SECTION_SAVE_ORDER.periodical, editable, sectionStep('periodical'));

  function updateSection(section: BenefitSection, fn: (draft: SectionDraft) => SectionDraft) {
    setSectionDrafts((prev) => {
      const draft = prev[section];
      return draft ? { ...prev, [section]: fn(draft) } : prev;
    });
  }

  /**
   * #4158 / #4606 — turning an Optional Product on adds the Plan's line to the section's draft;
   * turning it off removes every line of it. Nothing is written until the card's Save, and the
   * prices that follow are the server's, re-read after it: until then a line just turned on shows
   * no Final Price.
   */
  function includeOptional(section: BenefitSection, offer: OptionalPlanOffer) {
    updateSection(section, (draft) => {
      const [row] = withOptionalProduct([], offer);
      const view = { ...offerViewRow(offer), final_price_incl_tax: null, final_line_price_incl_tax: null } as ProductBenefitRow;
      return {
        entries: [...draft.entries, { line: offerAsLine(offer), view, draft: row }],
        extraOffers: draft.extraOffers.filter((o) => o.product_id !== offer.product_id),
      };
    });
  }

  function excludeOptional(section: BenefitSection, productId: number) {
    updateSection(section, (draft) => {
      const removed = draft.entries.filter((e) => e.draft.product_id === productId && canRemoveLine(e.draft));
      if (removed.length === 0) return draft;
      const listed = (snapshot.optional_offers?.[section] ?? []).some((o) => o.product_id === productId)
        || draft.extraOffers.some((o) => o.product_id === productId);
      // A line the stored assignment holds has no offer from the server; one just turned on (its
      // line carries the offer's negative id) came from an offer that is still listed.
      const held = removed.find((e) => e.line.id > 0);
      return {
        entries: draft.entries.filter((e) => !removed.includes(e)),
        extraOffers: listed || !held ? draft.extraOffers : [...draft.extraOffers, offerFromLine(held.line, held.draft)],
      };
    });
  }

  /**
   * #892 — a duration reads in the unit it is counted in. An assignment billed
   * monthly (or one with no cadence at all, which prices as `1 month`) still
   * reads "2 months"; anything else reads as billing periods, with the Billing
   * Frequency row right below naming what one of them is. The cadence is
   * free-form here — this is the assignment's own snapshot, not the Plan's
   * two-choice dropdown — so it is never spelled into the value itself.
   */
  function durationText(value: number | null): string {
    if (value == null) return t('not_configured');
    const monthly = snapshot.recurring_billing_unit == null
      || (Number(snapshot.recurring_billing_interval) === 1 && snapshot.recurring_billing_unit === 'month');
    return monthly ? t('months_value', { n: value }) : t('periods_value_plain', { n: value });
  }

  // #4338 stage 2 — the two inline controls a line offers a Gym Manager: its Direct Adjustment
  // and its Adjustment Value, enabled only for % Discount, Fixed Discount and Fixed Price. Both wear
  // the Theme's input chrome (`formControlStyle`). The server still validates the value.
  function adjustmentSelect(adj: AdjustmentDraft, onChange: (a: AdjustmentDraft) => void, product: string) {
    return (
      <select
        value={adj.action}
        onChange={(e) => onChange(withAdjustmentAction(adj, e.target.value))}
        disabled={saving}
        aria-label={`${t('col_direct_adjustment')} — ${product}`}
        data-direct-adjustment
        style={{ ...inputSt, width: '100%', padding: '4px 6px' }}
      >
        {DIRECT_ADJUSTMENT_CHOICES.map((c) => (
          <option key={c || 'none'} value={c}>{c === '' ? '—' : t(adjustmentOptionKey(c) as any)}</option>
        ))}
      </select>
    );
  }

  function adjustmentValueInput(adj: AdjustmentDraft, onChange: (a: AdjustmentDraft) => void, product: string) {
    // #4399 — an adjustment that takes no value (none, Waive) has nothing to enter, so the cell
    // reads `—` in the Theme's muted text, as every unset value does, never a disabled grey box.
    if (!adjustmentTakesValue(adj.action)) {
      return <span data-adjustment-value-unset style={{ color: mutedTextColor }}>—</span>;
    }
    return (
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
        <input
          type="number" min="0" max={adj.action === 'percentage_discount' ? '100' : undefined} step="0.01"
          value={adj.value}
          onChange={(e) => onChange({ ...adj, value: e.target.value })}
          disabled={saving}
          aria-label={`${t('col_adjustment_value')} — ${product}`}
          data-adjustment-value
          style={{ ...inputSt, width: 80, padding: '4px 6px', textAlign: 'right' }}
        />
        <span aria-hidden="true">{adjustmentValueIsAmount(adj.action) ? t('adjustment_value_amount_suffix') : '%'}</span>
      </span>
    );
  }

  /**
   * #4338 stage 2 — a fee grid cell while the fee is edited by a Gym Manager: its own control on a
   * fee row (#2945: one per row), `—` on an access row; otherwise the read-only value.
   */
  function feeAdjustmentCell(
    row: ProductBenefitRow, idx: number,
    control: (adj: AdjustmentDraft, onChange: (a: AdjustmentDraft) => void, product: string) => React.ReactNode,
  ): React.ReactNode | undefined {
    if (!adjustmentsEditable) return undefined;
    if (row.product_type !== 'membership_fee') return '—';
    if (idx >= feeAdjustments.length) return undefined;
    return control(feeAdjustments[idx], (a) => setFeeAdjustments((cur) => cur.map((x, i) => (i === idx ? a : x))),
      row.member_name ? `${row.product_name} — ${row.member_name}` : row.product_name);
  }

  return (
    <>
      {/* §7/§9 — Billing & Duration, the Promotion's Free Period / Paid
          Duration / Bonus Duration, plus the cadence and the regular
          Membership Fee this assignment was agreed at. #4606: read-only,
          in Edit mode too — it is the agreement as it was assigned. */}
      <CardSection
        label={t('section_billing_duration')}
      >
        <div style={{ marginBottom: 10 }}>
          {/* #1243 — the Membership Plan card's own compact summary, so the
              frozen agreement reads horizontally instead of one row per value. */}
          <BillingDurationSummary
            items={billingDurationItems([
              ...DURATION_FIELDS.map((field) => ({
                key: field,
                label: t(`label_${field}` as any),
                value: durationText(snapshot[field] as number | null),
              })),
              {
                key: 'billing_frequency',
                label: t('label_billing_frequency'),
                value: snapshot.recurring_billing_interval != null && snapshot.recurring_billing_unit
                  ? cadenceFrequencyLabel(
                    snapshot.recurring_billing_interval,
                    snapshot.recurring_billing_unit,
                    tFreq,
                  )
                  : t('not_configured'),
              },
              {
                key: 'membership_fee',
                label: t('label_membership_fee'),
                value: fmtMoney(snapshot.membership_fee_price),
              },
              // #2834 stage 2 — whether that fee is charged per member or per family.
              {
                key: 'membership_fee_scope',
                label: tPlans('label_fee_scope'),
                value: tPlans(membershipFeeScopeLabelKey(feeScope) as any),
              },
            ])}
          />
          <BillingDurationExplanations
            config={{
              free_periods: snapshot.free_periods,
              paid_periods: snapshot.paid_periods,
              pay_beforehand_periods: snapshot.pay_beforehand_periods,
              bonus_periods: snapshot.bonus_periods,
              recurring_billing_interval: snapshot.recurring_billing_interval,
              recurring_billing_unit: snapshot.recurring_billing_unit,
            }}
          />
        </div>
      </CardSection>

      {/* #772 — the Personal Membership Fee Benefit. Its own section, right
          under the fee it discounts: it is neither a Promotion benefit (it
          never expires) nor part of the frozen snapshot (it is agreed with
          this member, not captured from the catalogue). */}
      <CardSection
        label={t('section_membership_fee_benefit')}
      >
      {/* #2835: the same grid in both modes; Edit turns the fee's Direct
          Discount (%) cell into an input and nothing else. */}
      {/* #2626 — the Membership Fee is a product row of the same shared grid
          the three Product sections render, so the breakdown #2483 drew as a
          list of label/value rows reads in the same columns: the fee, the tax,
          the Promotions touching it, the Personal Membership Fee Benefit in
          the Benefit column and the price the engine resolves for the current
          cycle. Every figure is the server's; nothing is priced here. */}
        <ProductBenefitView
          t={(key, values) => t(key as any, values as any)}
          emptyKey="no_oneoff_benefits"
          rows={[...feeRows, ...accessRows]}
          showFrequency
          benefitContext="plan"
          showPrices
          showBreakdown
          showMember
          showDirectDiscount
          renderDirectAdjustment={(row, idx) => feeAdjustmentCell(row, idx, adjustmentSelect)}
          renderAdjustmentValue={(row, idx) => feeAdjustmentCell(row, idx, adjustmentValueInput)}
          renderRowAction={() => null}
          // #4337: the three Product sections below carry the Included column (#4158), so the
          // fee grid keeps that column too, empty, or its columns sit at other positions (#916).
          renderIncluded={() => null}
        />
      {adjustmentsEditable && <p style={hintSt}>{t('personal_fee_benefit_hint')}</p>}
      </CardSection>

      {/* §3–§5/§9 — the three Product-keyed sections, in the order the
          Plans page lists them so both surfaces read the same way. */}
      {BENEFIT_SECTIONS.map(({
        section, titleKey, emptyKey, snapshotKey, showFrequency, viewFrequencyColumn,
      }) => {
        const rows = snapshot[snapshotKey] ?? [];
        const draft = editable ? sectionDrafts[section] : undefined;
        // #2657 stage 2 — one row per member for an Individual Product, one for a Shared one.
        // #2835 / #4606: in Edit mode, the draft's rows (an Optional line turned off gone, a
        // typed adjustment on its cell); otherwise the snapshot's.
        // `entry` is the row's index in `draft.entries`, which the Direct Adjustment cells edit.
        const heldRows = draft
          ? draft.entries.map((e, i) => ({ line: e.line, row: e.view, offer: null as OptionalPlanOffer | null, entry: i as number | null }))
          : rows.flatMap((r) => toAllocationRows(r, promotionNamesByProduct, promotionBenefitsByProduct, t('fee_member_family'))
            .map((v) => ({ ...v, offer: null as OptionalPlanOffer | null, entry: null as number | null })));
        // #4158: the Plan's Optional Products this Draft does not hold stay on the card, off, at
        // €0.00, so staff can always turn one back on.
        const offers = [...(snapshot.optional_offers?.[section] ?? []), ...(draft?.extraOffers ?? [])]
          .filter((o) => !heldRows.some((h) => h.row.product_id === o.product_id));
        // #4612: Mandatory first, then Optional, each A→Z — the same order in both modes.
        const viewRows = sortPlanSectionRows([
          ...heldRows,
          ...offers.map((o) => ({ line: offerAsLine(o), row: offerViewRow(o), offer: o as OptionalPlanOffer | null, entry: null as number | null })),
        ], (v) => v.row);
        const toggleEnabled = optionalToggleEnabled({
          cardEditing: editable, canWrite, planStatus, saving,
        });
        return (
          <CardSection
            key={section}
            label={t(titleKey as any)}
          >
            {/* #2835: one grid in both modes. Edit keeps every row, column and
                price where it was; only the Direct Discount (%) cell becomes an
                input. An Optional line carries an Included toggle instead of a ✕ (#4158). */}
              <ProductBenefitView
                t={(key, values) => t(key as any, values as any)}
                emptyKey={emptyKey}
                rows={viewRows.map((v) => v.row)}
                showFrequency={showFrequency}
                frequencyColumn={viewFrequencyColumn}
                benefitContext="plan"
                showPrices
                showBreakdown
                showMember
                showLineMandatory
                showDirectDiscount
                renderDirectAdjustment={(row, idx) => {
                  const entry = viewRows[idx]?.entry ?? null;
                  return draft && adjustmentsEditable && entry != null
                    ? adjustmentSelect(rowAdjustment(row), (a) => updateSection(section, (d) => ({ ...d, entries: withEntryAdjustment(d.entries, entry, a) })), row.product_name)
                    : undefined;
                }}
                renderAdjustmentValue={(row, idx) => {
                  const entry = viewRows[idx]?.entry ?? null;
                  return draft && adjustmentsEditable && entry != null
                    ? adjustmentValueInput(rowAdjustment(row), (a) => updateSection(section, (d) => ({ ...d, entries: withEntryAdjustment(d.entries, entry, a) })), row.product_name)
                    : undefined;
                }}
                renderRowAction={() => null}
                renderIncluded={(row, idx) => {
                  // #4158: an Optional line is a toggle (included, or an offer that is not); a
                  // Mandatory line has none. Off reads Final Price €0.00 (the offer row's).
                  if (!canRemoveLine(row)) return null;
                  const offer = viewRows[idx]?.offer ?? null;
                  const included = offer == null;
                  const label = t('optional_product_included', { product: row.product_name });
                  return toggleEnabled
                    ? (
                      <YesNoToggle
                        checked={included}
                        onChange={(next) => {
                          if (next && offer) includeOptional(section, offer);
                          else if (!next) excludeOptional(section, row.product_id);
                        }}
                        yesLabel={t('optional_product_on')}
                        noLabel={t('optional_product_off')}
                        ariaLabel={label}
                      />
                    )
                    : (
                      <YesNoToggleValue
                        checked={included}
                        yesLabel={t('optional_product_on')}
                        noLabel={t('optional_product_off')}
                        ariaLabel={label}
                        // #4612: outside Edit the switch reads visibly disabled, still a value.
                        disabled
                      />
                    );
                }}
                renderItemPrefix={(_row, idx) => {
                  const line = viewRows[idx].line;
                  return (
                    <CircularThumbnail
                      src={thumbnailSrc(line.image_thumbnail_url, line.image_url)}
                      label={t('product_open_details', { product: line.item_name })}
                      onOpen={() => setProductDetail(line)}
                    />
                  );
                }}
              />
            {draft && (
              <>
                {adjustmentsEditable && <p style={hintSt}>{t('assigned_line_edit_hint')}</p>}
                <p style={hintSt}>{t('snapshot_edit_hint')}</p>
              </>
            )}
          </CardSection>
        );
      })}

      {/* #2657 — the plan's Promotions, each drawn once, right below Period
          Benefits: a Promotion belongs to the whole Membership Plan. The
          square thumbnail opens the detail modal with the original image. */}
      <CardSection label={t('section_plan_promotions')}>
        {/* #3169 — on an In Cart plan in Edit mode the checkbox list below the plan is the one
            rendering of its Promotions (applied ones checked), so no applied row is drawn twice. */}
        {draftPicker && membershipPlanId != null && ownerMemberId != null ? (
          <DraftPromotionPicker
            assignedPlanId={assignedPlanId}
            membershipPlanId={membershipPlanId}
            ownerMemberId={ownerMemberId}
            applied={promotions}
            canWrite={canWrite}
            onChanged={onChanged}
            onOpenPromotion={setPromotionDetail}
          />
        ) : promotions.length === 0 ? (
          <p style={hintSt}>{t('no_plan_promotions')}</p>
        ) : promotions.map((p) => (
          <PlanPromotionRow
            key={p.id}
            promotion={p}
            checkbox={promotionToggle.checkbox(p, toggleGate)}
            onOpen={() => setPromotionDetail(p)}
          />
        ))}
      </CardSection>

      {promotionToggle.dialogs}
      <ProductDetailModal product={productDetail} onClose={() => setProductDetail(null)} />
      <PromotionDetailModal promotion={promotionDetail} onClose={() => setPromotionDetail(null)} />
    </>
  );
}

// #929: the card's chrome is `components/formChrome.ts`, so this page restates
// no field label, no control box and no hint sentence of its own.
const labelSt = formFieldLabelStyle;
const inputSt = formControlStyle;
const hintSt: React.CSSProperties = { ...formHelpTextStyle, margin: '8px 0 0' };
