'use client';

import { inactiveProductsMessage } from '@/lib/inactiveProducts';
import { YesNoToggle, YesNoToggleValue } from '@/components/YesNoToggle';
import { useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { BILLING_FREQUENCY_NAMESPACE, prepaidPaymentLabel } from '@/lib/billingFrequency';
import { useRouter } from 'next/navigation';
import { useLocale } from 'next-intl';
import { useApiClient } from '@/lib/apiClient';
import { useGym } from '@/context/GymContext';
import { MemberImageField, MemberImagePreview, memberImagePreviewSrc } from '@/components/MemberImageField';
import { useModuleAccess } from '@/lib/useModuleAccess';
import { useGymFormatSettings } from '@/lib/useGymFormatSettings';
import { formatGymDate, formatGymDateOnly, type GymFormatSettings } from '@/lib/gymFormat';
import { useToast } from '@/components/Toast';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { StatusBadge } from '@/components/StatusBadge';
import { StatusToggle } from '@/components/StatusToggle';
import { FilterBar, FilterField, filterButtonStyle, filterControlStyle } from '@/components/FilterBar';
import { SortableHeaderLabel, headerAriaSort, sortableHeaderBandStyle } from '@/components/SortableHeader';
import { appendListSortParams, nextSort, type ListSort } from '@/lib/listSort';
import { ContextMenu, ContextMenuItem } from '@/components/ContextMenu';
import { btnSmall, cardSurfaceStyle, primaryBtnSmall, primaryBtnStyle, readOnlyStyle } from '@/components/ui';
import { CardSectionHeader, cardSectionTitleStyle } from '@/components/CardSectionHeader';
import {
  LIST_GRID_ROW_CLASS, LIST_MIN_WIDTH_CLASS, type ListGridColumn,
  listCellClasses, listScrollerClass,
} from '@/components/listChrome';
import { AssignPlanToMembersEditor } from './AssignPlanToMembersEditor';
import { ViewAuditLogButton } from '@/components/ViewAuditLogButton';
import { PlanImageModal } from './PlanImageModal';
import { MemberAvatar } from '@/components/MemberAvatar';
import { PlanCard } from './PlanCard';
import { SortableItems, SortableItem } from '@/components/SortableItems';
import { FieldTranslationsModal, GlobeButton } from '@/components/exercises/FieldTranslationsModal';
import { localeLabel } from '@/lib/localeLabels';
import {
  MULTILINGUAL_LOCALES, applyTextValues, localizedText, profileEditLocale, profileFallbackText,
  rowTextValues, setTextValue,
  hasTextInAnyLanguage, textValues, toMultilingualTexts, toTranslationsPayload,
  type MultilingualField, type MultilingualLocale, type MultilingualTexts,
} from '@/lib/multilingualText';
import { PlanCenterAccessFields } from './PlanCenterAccessFields';
import { PlanViewToggle, usePlanViewMode } from './PlanViewToggle';
import { computeVatPreview } from '@/lib/priceVat';
import { ExampleTimeline } from '@/components/ExampleTimeline';
import { BillingDurationExplanations } from '@/components/BillingDurationExplanations';
import { BillingEventSimulationPanel } from '@/components/BillingEventSimulationPanel';
import { BillingDurationSummary, billingDurationItems } from '@/components/BillingDurationSummary';
import {
  ProductBenefitEditor,
  ProductBenefitView,
  ProductBenefitRow,
  BenefitFrequencyColumn,
  ProductOption,
} from '@/components/ProductBenefits';
import { invalidBenefitValueRow, toBenefitItems } from '@/lib/benefitEditing';
import { draftChanged, errorMessage, partiallySaved, runEditSession, type EditSessionStep } from '@/lib/editSession';
import { SaveFailedDialog } from '@/components/EditSession';
import {
  DEFAULT_PLAN_SORT,
  PLAN_SORT_KEYS,
  plansReorderable,
  isOnlinePlan,
  planCreationLocationPayload,
  emptyPlanCreationLocation,
  centersEditBlocked,
  type PlanCreationLocationForm,
  planLocationSummary,
  type PlanSortKey,
  DEFAULT_PLAN_BILLING_FREQUENCY,
  EMPTY_PLAN_GENERAL_FORM,
  ENROLLMENT_STATUSES,
  LIFECYCLE_STATUSES,
  ACTIVE_DRAFT_STATUS_FILTER,
  DEFAULT_PLAN_STATUS_FILTER,
  MEMBER_LIMITS,
  PLAN_BILLING_FREQUENCIES,
  PLAN_BILLING_FREQUENCY_OPTIONS,
  PLAN_DURATION_FIELDS,
  PLAN_GENERAL_EDITABLE_FIELDS,
  PLAN_GENERAL_FIELDS,
  PLAN_TIMELINE_STATUS_LABEL_KEYS,
  PlanBillingFrequency,
  PlanDurationField,
  PlanExampleTimeline,
  PlanBillingEventSimulation as PlanBillingEventSimulationData,
  PlanGeneralField,
  PlanGeneralFormValues,
  PlanGeneralRow,
  formatPlanCurrentPrice,
  planTaxAmount,
  formatPlanDurationPeriods,
  formatPlanGeneralField,
  formatPlanTimelineBilling,
  initialPlanPriceInput,
  isPlanGeneralFormValid,
  legacyBillingFrequencyText,
  memberLimitChipStyle,
  parsePlanPriceInput,
  planBillingFrequencyOf,
  planBillingPolicyBody,
  planCardBenefits,
  planTimelineCycleNoteKey,
  planTimelineRowCycle,
  planTimelineRowTone,
  toPlanGeneralFormValues,
  toPlanGeneralUpdatePayload,
} from './planProfile';
import { ApplyPriceResult, applyPriceRefusedList } from './applyPriceResult';
import { formActionsRowStyle, formErrorStyle, inlineActionsRowStyle, secondaryBtnSmall, inputControlColors } from '@/components/formChrome';
import {
  MEMBERSHIP_FEE_SCOPES, membershipFeeScopeLabelKey, toMembershipFeeScope,
} from '@/lib/membershipFeeScope';

// ─── Types ────────────────────────────────────────────────────────────────────

// #635 stage 13 (migration 189): Initial Billing, Initial Service and
// Recurring Service are gone — nothing billed off them. What survives is the
// Billing frequency, which the BILLING & DURATION section now carries, and
// Auto-renew beside it.
interface BillingPolicy {
  id: number;
  recurring_billing_interval: number;
  recurring_billing_unit: string;
  auto_renew: boolean | number;
}

interface Center { id: number; name: string; status?: string; }
// #547: `status` is the price's place in the plan's history — 'active' is the
// price in force, 'applied' the price in force that has already been pushed onto
// the plan's Assigned Plans, 'inactive' a superseded price kept for history.
type PriceStatus = 'active' | 'applied' | 'inactive';
interface PriceRow {
  id: number;
  price: string;
  valid_from: string;
  valid_to: string | null;
  status: PriceStatus;
  applied_at: string | null;
  tax_rate_percent: string | null;
}
// `type` / `billing_frequency` / `status` / `benefit_category` back the #635
// Benefit pickers; `benefit_category` is computed server-side (#550) and is the
// only classification source of truth — never re-derived here.
interface Product extends ProductOption {
  charge_type_name: string | null;
  charge_type_code: string | null;
  amount: string | null;
  availability: string;
}
interface TaxRate { id: number; name: string; rate_percent: string; status: 'active' | 'inactive'; is_system: boolean | number; is_default?: boolean | number; }

// #816: the plan's own General columns are declared once, in `planProfile.ts`,
// and the row type extends that declaration — the expanded card's read-only
// GENERAL section and the inline Edit form render the same field list from it.
interface Plan extends PlanGeneralRow {
  id: number;
  current_price: string | null;
  promotion_count: number;
  billing_policy: BillingPolicy | null;
  centers: Center[];
  center_access_mode?: 'specific_centers' | 'all_centers' | 'member_default_center' | 'online';
  online_access?: number | boolean;
  price_history: PriceRow[];
  image_url?: string | null;
  image_thumbnail_url?: string | null;
  created_at: string;
  created_by: string | null;
  modified_at: string | null;
  modified_by: string | null;
  deleted_at: string | null;
  // #635 stage 1: the three Product-keyed Benefit sections, served with
  // the plan so a card renders them without three extra round trips.
  session_benefits: ProductBenefitRow[];
  oneoff_benefits: ProductBenefitRow[];
  periodical_benefits: ProductBenefitRow[];
  // #635 §7: Billing & Duration. null = never configured, which reads
  // differently from an explicit 0. #892: each one is a count of this Plan's
  // own Billing Frequency periods, not of calendar months.
  free_periods: number | null;
  paid_periods: number | null;
  bonus_periods: number | null;
  pay_beforehand_periods: number | null;
  tax_rate_id: number | null;
  /** #2834 — one Membership Fee per assignment (`per_family`) or per beneficiary (`per_member`). */
  membership_fee_scope?: string | null;
  tax_behavior: 'inclusive' | 'exclusive';
  tax_rate_name: string | null;
  tax_rate_percent: string | null;
  amount_excl_tax: number | null;
  amount_incl_tax: number | null;
  // #818: the Example timeline — read-only, computed by the backend on every
  // read, never persisted. Its rows are the Plan's own billing periods.
  example_timeline: PlanExampleTimeline;
  /**
   * #3744 stage 2: the Products this plan's sections may newly select, decided by
   * the API from the plan's location (Online plans take Online products only,
   * physical plans non-online ones). Absent on an older API: nothing narrowed.
   */
  selectable_product_ids?: number[];
  // #915 — read-only, computed on every read, persisted nowhere.
  billing_event_simulation: PlanBillingEventSimulationData;
}

// Applied automatically to every new plan; staff can adjust it afterwards in
// the Billing & Duration section. #820: the cadence comes from the Billing
// frequency declaration rather than being spelled out again here.
const DEFAULT_BILLING_POLICY = planBillingPolicyBody(DEFAULT_PLAN_BILLING_FREQUENCY, true);

// #635 §7 + stage 13: Billing & Duration — the Promotion's four fields, in the
// Promotion's own order. Pre-paid Duration is a slice of the Paid Duration, so
// it sits next to it. #892 moved the list into `planProfile.ts`, beside the
// Billing Frequency that gives the four numbers their unit.
const DURATION_FIELDS = PLAN_DURATION_FIELDS;
type DurationField = PlanDurationField;

// The section's draft: the four durations, plus the cadence and Auto-renew it
// absorbed from the retired Billing Policy section.
//
// #820: the cadence is one choice — `billing_frequency` — not a number and a
// unit. `legacy_cadence` carries the text of a stored cadence that is neither
// option (a Plan configured before #820) so the editor can say what saving will
// change it to instead of silently relabelling it; it is seeded on open and
// never edited.
type DurationForm = Record<DurationField, string> & {
  billing_frequency: PlanBillingFrequency;
  legacy_cadence: string | null;
  auto_renew: boolean;
};

const EMPTY_DURATION_FORM: DurationForm = {
  free_periods: '', paid_periods: '', pay_beforehand_periods: '', bonus_periods: '',
  billing_frequency: DEFAULT_PLAN_BILLING_FREQUENCY,
  legacy_cadence: null,
  auto_renew: DEFAULT_BILLING_POLICY.auto_renew,
};

// #635 §3–§5: the three Product-keyed Benefit sections a Plan now has,
// same shape and same endpoints' contract as the Promotion ones (#550). Each is
// edited and saved on its own (§10) — `showFrequency` is read-only either way,
// since a periodical item's period is the Product's own billing frequency.
type BenefitSection = 'session' | 'oneoff' | 'periodical';
const BENEFIT_SECTIONS: {
  section: BenefitSection;
  endpoint: string;
  titleKey: string;
  emptyKey: string;
  addKey: string;
  showFrequency: boolean;
  /**
   * #918: the Session Benefits section's Frequency column is the *benefit's*
   * own renewal Frequency ("2 sessions per week") and is editable; the other two
   * keep showing the Product's read-only billing frequency. One column
   * either way, so the three sections stay the one table #916 made them.
   */
  frequencyColumn: BenefitFrequencyColumn;
}[] = [
  // #916: `showFrequency` is true for all three sections, not only the
  // recurring one. The column is what a One-off or Session item has no value
  // for, and the ticket is explicit that it must still occupy its place (with a
  // "—") rather than disappear and shift every column after it — the three
  // sections have to read as one table.
  { section: 'oneoff', endpoint: 'oneoff-benefits', titleKey: 'section_oneoff_benefits', emptyKey: 'no_oneoff_benefits', addKey: 'add_oneoff_benefit', showFrequency: true, frequencyColumn: 'item' },
  { section: 'session', endpoint: 'session-benefits', titleKey: 'section_session_benefits', emptyKey: 'no_session_benefits', addKey: 'add_session_benefit', showFrequency: true, frequencyColumn: 'benefit' },
  { section: 'periodical', endpoint: 'periodical-benefits', titleKey: 'section_plan_period_benefits', emptyKey: 'no_plan_period_benefits', addKey: 'add_period_benefit', showFrequency: true, frequencyColumn: 'item' },
];

function savedBenefits(plan: Plan, section: BenefitSection): ProductBenefitRow[] {
  if (section === 'session') return plan.session_benefits ?? [];
  if (section === 'oneoff') return plan.oneoff_benefits ?? [];
  return plan.periodical_benefits ?? [];
}

type PricingForm = { price: string; tax_rate_id: string; membership_fee_scope: string };
const EMPTY_PRICING_FORM: PricingForm = { price: '', tax_rate_id: '', membership_fee_scope: 'per_family' };
type CenterAccessMode = 'specific_centers' | 'all_centers' | 'member_default_center' | 'online';
const EMPTY_BENEFIT_DRAFTS: Record<BenefitSection, ProductBenefitRow[]> = { oneoff: [], session: [], periodical: [] };

/**
 * #4606 — every draft the plan's one edit session holds, as `⋮ → Edit` seeded it. Save compares
 * each against this to decide which sections to send.
 */
interface PlanEditDrafts {
  general: PlanGeneralFormValues;
  pricing: PricingForm;
  duration: DurationForm;
  benefits: Record<BenefitSection, ProductBenefitRow[]>;
  centers: { mode: CenterAccessMode; ids: number[] };
}

function durationFormOf(plan: Plan): DurationForm {
  const bp = plan.billing_policy;
  return {
    free_periods: plan.free_periods != null ? String(plan.free_periods) : '',
    paid_periods: plan.paid_periods != null ? String(plan.paid_periods) : '',
    pay_beforehand_periods: plan.pay_beforehand_periods != null ? String(plan.pay_beforehand_periods) : '',
    bonus_periods: plan.bonus_periods != null ? String(plan.bonus_periods) : '',
    // #820: the stored pair maps onto one of the two options, or onto none —
    // a Plan configured before the rule. It is not coerced silently: the
    // dropdown falls back to the default and the notice below it names the
    // cadence the Plan is on today.
    billing_frequency: (bp && planBillingFrequencyOf(bp.recurring_billing_interval, bp.recurring_billing_unit))
      || DEFAULT_PLAN_BILLING_FREQUENCY,
    legacy_cadence: bp && !planBillingFrequencyOf(bp.recurring_billing_interval, bp.recurring_billing_unit)
      ? legacyBillingFrequencyText(bp.recurring_billing_interval, bp.recurring_billing_unit)
      : null,
    auto_renew: bp ? !!bp.auto_renew : DEFAULT_BILLING_POLICY.auto_renew,
  };
}

/** The four durations as `PUT /membership-plans/:id` takes them: an emptied field is null. */
function durationBody(form: DurationForm): Record<DurationField, number | null> {
  const body = {} as Record<DurationField, number | null>;
  for (const field of DURATION_FIELDS) {
    const raw = form[field].trim();
    body[field] = raw === '' ? null : parseInt(raw, 10);
  }
  return body;
}

function sameDurations(a: DurationForm, b: DurationForm): boolean {
  return DURATION_FIELDS.every((f) => a[f].trim() === b[f].trim());
}

type InlineNew = MultilingualTexts & {
  name: string;
  description: string;
  member_limit: Plan['member_limit'];
  /** #3884: the location type and, for a physical plan, its center applicability. */
  location: PlanCreationLocationForm;
  saving: boolean;
  error: string | null;
};

function emptyInlineNew(): InlineNew {
  return {
    ...toMultilingualTexts('', '', null), member_limit: '1',
    location: emptyPlanCreationLocation(), saving: false, error: null,
  };
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function fmtDate(iso: string, s: GymFormatSettings) {
  return formatGymDate(iso, s);
}

// #818: a plain YYYY-MM-DD boundary from the Example timeline, read in the
// viewer's locale. Parsed field by field rather than with `new Date(str)`, which
// reads a bare date as UTC midnight and can render the previous day west of
// Greenwich — the same reason the Promotions page parses its timeline dates.
function fmtTimelineDate(dateStr: string, s: GymFormatSettings) {
  return formatGymDateOnly(dateStr, s);
}

// ─── Page ─────────────────────────────────────────────────────────────────────

// ─── List columns ─────────────────────────────────────────────────────────────

/**
 * #1011 stage 3 — the row and the header band are laid out from one declaration
 * rather than restating widths at each other, as the three grid lists of stage 2
 * do (#637's shape).
 *
 * `mobile` says what each column is on a phone. The Plan's name is the row's
 * identity; of its two badges the **lifecycle** status is the Plan's own
 * standing and rides beside the name, while Enrollment — who may be assigned it
 * — is read in the expanded card, for the reason Members keeps one of its two
 * (stage 2): a name and two badges leave a 390px row with nothing legible in it.
 */
interface ListColumn extends ListGridColumn {
  /** Header label, a key in the `plans` namespace. Absent = no title. */
  labelKey?: string;
  /** Fixed track width in px — also the minimum for a flexible column. */
  width: number;
  /** Set on a flexible column: it becomes minmax(width, growfr). */
  grow?: number;
}

const LIST_COLUMNS: ListColumn[] = [
  { key: 'name', labelKey: 'col_name', width: 140, grow: 2, mobile: 'name' },
  { key: 'description', labelKey: 'col_description', width: 160, grow: 3, mobile: 'secondary' },
  // #3744: the plan's location (a physical Center, several, all, or Online).
  { key: 'center', labelKey: 'col_center', width: 120, grow: 2, mobile: 'secondary' },
  { key: 'created_by', labelKey: 'col_created_by', width: 120, grow: 2, mobile: 'secondary' },
  { key: 'created_at', labelKey: 'col_created_at', width: 100, mobile: 'secondary' },
  { key: 'status', labelKey: 'col_status', width: 90, mobile: 'keep' },
  { key: 'enrollment', labelKey: 'col_enrollment', width: 90, mobile: 'secondary' },
  // The chevron is the row's own affordance rather than a value, so it stays.
  { key: 'expand', width: 13, mobile: 'keep' },
  { key: 'actions', width: 32, mobile: 'actions' },
];

/** The mobile class a column's header cell and its row cells share (#1011). */
const CELL_CLASS = listCellClasses(LIST_COLUMNS);

const LIST_COLUMN_GAP = 12;
/** This list's own horizontal inset — a card row, wider than a table cell's. */
const ROW_PADDING_X = 20;

const LIST_GRID_COLUMNS = LIST_COLUMNS
  .map((c) => (c.grow ? `minmax(${c.width}px, ${c.grow}fr)` : `${c.width}px`))
  .join(' ');

/** Tracks + gaps + a row's horizontal padding: below this the list scrolls. */
const LIST_MIN_WIDTH =
  LIST_COLUMNS.reduce((sum, c) => sum + c.width, 0)
  + LIST_COLUMN_GAP * (LIST_COLUMNS.length - 1)
  + ROW_PADDING_X * 2;

/** #4072: the element a plan's Details scrolls to, in the view it is shown in. */
function planDomId(id: number, view: string): string {
  return view === 'cards' ? `plan-card-${id}` : `plan-row-${id}`;
}

export default function PlansPage() {
  const gymFmt = useGymFormatSettings();
  const t = useTranslations();
  const tDeps = useTranslations('dependencies');
  const locale = useLocale();
  const router = useRouter();
  const { apiFetch } = useApiClient();
  const { activeGymId, activeGym, loading: gymLoading, isSuperadmin } = useGym();
  const { toast } = useToast();

  // #820: how a stored cadence reads on screen — "Monthly" / "Every 4 weeks" for
  // the two configurable ones (#1128's own words, shared with every Product
  // billed on the same period), and the plain "Every 2 months" form for a Plan
  // configured before the rule, which still bills on it and must still say so.
  // The `plans.*` namespace, for helpers that are shared with a screen using
  // `useTranslations('plans')` (the Details modal) and so name their keys
  // unprefixed.
  const planT = (key: string, values?: Record<string, unknown>): string =>
    t(`plans.${key}` as any, values as any);

  // #1128: every billing frequency on this page reads from the one namespace
  // that labels them, so a Plan cannot name a cadence differently from the
  // Products billed on it.
  const tFreq = (key: string): string => t(`${BILLING_FREQUENCY_NAMESPACE}.${key}` as any);

  const billingFrequencyText = (interval: number, unit: string): string => {
    const freq = planBillingFrequencyOf(interval, unit);
    return freq
      ? tFreq(PLAN_BILLING_FREQUENCY_OPTIONS[freq].labelKey)
      : legacyBillingFrequencyText(interval, unit);
  };

  const [plans, setPlans] = useState<Plan[]>([]);
  // #1810: the Billing Event Simulation is collapsed by default; the "Show €0"
  // choice is shared with the chart under it.
  const [loading, setLoading] = useState(true);

  // Status filter (aligned with the Promotions list header — the list endpoint
  // already supports ?lifecycle_status=, so this is presentation-only wiring)
  const [statusFilter, setStatusFilter] = useState<string>(DEFAULT_PLAN_STATUS_FILTER);
  // #3744: the Center filter ('' = all, 'online', or a Center id) and the
  // clicked header's sort, both applied by the API.
  const [locationFilter, setLocationFilter] = useState('');
  // #3888: the name search, typed in `nameInput` and sent as `?q=` once the
  // typing pauses; the API matches the plan's stored name whatever the UI
  // language is.
  const [nameInput, setNameInput] = useState('');
  const [nameFilter, setNameFilter] = useState('');
  useEffect(() => {
    const timer = setTimeout(() => setNameFilter(nameInput.trim()), 300);
    return () => clearTimeout(timer);
  }, [nameInput]);
  const [sort, setSort] = useState<ListSort<PlanSortKey>>(DEFAULT_PLAN_SORT);
  const toggleSort = (key: PlanSortKey) => setSort((current) => nextSort(current, key));
  // #1369: Cards (default) or the expandable List; both read the same `plans`.
  const [viewMode, setViewMode] = usePlanViewMode();

  // Accordion expand (view mode)
  const [expanded, setExpanded] = useState<Set<number>>(new Set());

  // Inline edit
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editForm, setEditForm] = useState<PlanGeneralFormValues>(EMPTY_PLAN_GENERAL_FORM);
  const [editSaving, setEditSaving] = useState(false);
  const [statusSavingId, setStatusSavingId] = useState<number | null>(null);
  const [editError, setEditError] = useState<string | null>(null);

  // Inline create
  const [inlineNew, setInlineNew] = useState<InlineNew | null>(null);
  const newNameRef = useRef<HTMLInputElement>(null);

  // #3983: Name and Description are multilingual; the globe opens every language.
  // #4362: both the edit and the create form's main controls edit the staff
  // member's own language (`profileEditLocale()`); a create with a Spanish
  // profile writes Spanish and leaves English empty (stage 3).
  const [editTextLocale, setEditTextLocale] = useState<Record<MultilingualField, MultilingualLocale>>({ name: 'en', description: 'en' });
  const [newTextLocale, setNewTextLocale] = useState<Record<MultilingualField, MultilingualLocale>>({ name: 'en', description: 'en' });
  const [langModal, setLangModal] = useState<{ field: MultilingualField; target: 'edit' | 'new' } | null>(null);
  const langLocales = MULTILINGUAL_LOCALES.map((c) => ({ code: c, label: localeLabel(c, (key) => t(key as any)) }));
  const textFieldLabel = (f: MultilingualField) => t(f === 'name' ? 'plans.col_name' : 'plans.col_description');
  const planName = (plan: Plan) => localizedText(rowTextValues(plan, 'name'), locale) || plan.name;

  // Confirm delete
  const [deleting, setDeleting] = useState<Plan | null>(null);

  // Assign Plan to Member(s) (#376)
  const [assigningPlan, setAssigningPlan] = useState<Plan | null>(null);

  // Details modal (#512)
  // #2408: the plan image viewer (full image + description, pricing, billing, products).
  const [imageOf, setImageOf] = useState<Plan | null>(null);

  // #4606: `⋮ → Edit` opens every editable section of the plan at once, each
  // with its own draft below, and the card's one Save sends them together
  // (`runEditSession()`). Only one plan is edited at a time (`editingId`), so
  // the drafts need no plan id of their own.
  //
  // Pricing — price is always VAT-inclusive (#547)
  const [pricingForm, setPricingForm] = useState<PricingForm>(EMPTY_PRICING_FORM);
  // #3641 — one error line under the Pricing fields, replaced on every Save, never a stack of toasts.
  const [pricingError, setPricingError] = useState<string | null>(null);
  const [applyPricingFor, setApplyPricingFor] = useState<Plan | null>(null);
  const [applyingPricing, setApplyingPricing] = useState(false);

  // Centers
  const [centerAccessMode, setCenterAccessMode] = useState<CenterAccessMode>('specific_centers');
  const [allCenters, setAllCenters] = useState<Center[]>([]);
  const [selectedCenterIds, setSelectedCenterIds] = useState<number[]>([]);

  // Charge benefits
  const [products, setProducts] = useState<Product[]>([]);

  // Billing & Duration (#635 §7, stage 13) — the Plan's only billing section:
  // the four durations plus the cadence and Auto-renew that used to live in a
  // second "Billing Policy" section of their own.
  const [durationForm, setDurationForm] = useState<DurationForm>(EMPTY_DURATION_FORM);

  // Session / One-off / Period Benefits (#635 §3–§5), one draft per section.
  const [benefitDrafts, setBenefitDrafts] = useState<Record<BenefitSection, ProductBenefitRow[]>>(EMPTY_BENEFIT_DRAFTS);

  // #4606: every draft as Edit seeded it, so Save sends only the sections that changed.
  const [editInitial, setEditInitial] = useState<PlanEditDrafts | null>(null);
  // #4606: Save failed after another section was written — the dialog's detail line.
  const [saveFailed, setSaveFailed] = useState<string | null>(null);

  // Tax rates (#413)
  const [taxRates, setTaxRates] = useState<TaxRate[]>([]);

  // #817: Price History is a collapsible card, collapsed every time the plan is
  // expanded. Membership plan ids whose Price History the user has opened —
  // absent means collapsed, which is why the default needs no seeding, and
  // `toggleExpand` drops the id again so re-expanding a plan starts collapsed.
  const [priceHistoryOpen, setPriceHistoryOpen] = useState<Set<number>>(new Set());
  // #1724: the Membership Fee Simulation starts collapsed on every plan.
  const [feeSimOpen, setFeeSimOpen] = useState<Set<number>>(new Set());
  const toggleFeeSim = (id: number) =>
    setFeeSimOpen((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });

  const isAdmin = isSuperadmin || activeGym?.role === 'admin';
  const { canRead, canWrite, readOnlyTitle } = useModuleAccess('FINANCIALS');
  // Assigning a plan creates a user membership — a PAYMENTS write (front desk: RW), not FINANCIALS.
  const { canWrite: canAssign, readOnlyTitle: assignReadOnlyTitle } = useModuleAccess('PAYMENTS');

  useEffect(() => {
    if (!gymLoading && !canRead) router.replace(`/${locale}`);
  }, [gymLoading, canRead]);

  useEffect(() => {
    if (!gymLoading && activeGymId) {
      apiFetch<Product[]>('/products?availability=available').then(setProducts).catch(() => {});
      apiFetch<TaxRate[]>('/taxes').then(setTaxRates).catch(() => setTaxRates([]));
      // #3744: the Center filter and the create form's location list them.
      apiFetch<Center[]>('/centers').then(setAllCenters).catch(() => setAllCenters([]));
    }
  }, [gymLoading, activeGymId]);

  // #3615 — there is no "Gym default" option: an unset value reads as the gym's
  // concrete default rate, which is what is submitted and saved on the plan.
  function defaultTaxRateId(): string {
    const def = taxRates.find((tr) => Number(tr.is_default) === 1);
    return def ? String(def.id) : '';
  }
  function taxRateValue(id: string): string {
    return id !== '' ? id : defaultTaxRateId();
  }

  function taxRateOptions(currentId: string) {
    const options = taxRates.filter((tr) => tr.status === 'active');
    if (currentId && !options.some((tr) => String(tr.id) === currentId)) {
      const current = taxRates.find((tr) => String(tr.id) === currentId);
      if (current) options.push(current);
    }
    return options;
  }

  async function load() {
    if (!activeGymId) { setLoading(false); return; }
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (nameFilter) params.set('q', nameFilter);
      if (statusFilter) params.set('lifecycle_status', statusFilter);
      if (locationFilter) params.set('location', locationFilter);
      appendListSortParams(params, sort);
      const qs = params.toString();
      const data = await apiFetch<Plan[]>(`/membership-plans${qs ? `?${qs}` : ''}`);
      setPlans(data);
    } catch (err: any) {
      setPlans([]);
      toast(err.message ?? t('plans.error_generic'));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { if (!gymLoading) load(); }, [activeGymId, gymLoading, nameFilter, statusFilter, locationFilter, sort]);

  // #3989: the custom order staff set by dragging, persisted by the API and
  // shared by both views (and the Members App). The page shows the new order at
  // once and re-reads the list if the save is refused.
  const reorderable = plansReorderable(sort, canWrite);
  // The List's rows. Edit and Assign switch to List (#4070, #1648), so in Cards
  // view only a plan still being edited when the toggle went back to Cards shows here.
  const listedPlans = viewMode === 'cards' ? plans.filter((p) => p.id === editingId) : plans;
  async function handleReorder(orderedIds: number[]) {
    const byId = new Map(plans.map((p) => [p.id, p]));
    setPlans(orderedIds.map((id) => byId.get(id)!).filter(Boolean));
    try {
      await apiFetch('/membership-plans/order', { method: 'PUT', body: JSON.stringify({ order: orderedIds }) });
    } catch (err: any) {
      toast(err.message ?? t('plans.error_generic'));
      await load();
    }
  }

  // ─── Accordion toggle ───────────────────────────────────────────────────────

  function toggleExpand(id: number) {
    if (editingId === id) return; // don't collapse while editing
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
    // #817: collapsing the plan forgets that its Price History was open, so the
    // next expand shows the header alone again.
    setPriceHistoryOpen((prev) => {
      if (!prev.has(id)) return prev;
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
  }

  // #4072: `⋮ → Details` is *Show all attributes* — it expands this plan
  // read-only in place, in whichever view is showing, and brings it into view.
  // It never opens a second details surface.
  function openDetails(plan: Plan) {
    setExpanded((prev) => new Set(prev).add(plan.id));
    requestAnimationFrame(() => {
      document.getElementById(planDomId(plan.id, viewMode))?.scrollIntoView({ block: 'start', behavior: 'smooth' });
    });
  }

  function togglePriceHistory(id: number) {
    setPriceHistoryOpen((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }

  // ─── Inline edit ────────────────────────────────────────────────────────────

  // #816: `⋮ → Edit` is the only entry point into every editor this card has,
  // so it also expands the card — leaving Edit then reveals the read-only view
  // rather than collapsing the row the staff member was reading.
  // #4070: from Cards view, Edit switches the page to List first, so the plan
  // opens once, in its own row, rather than below the card grid.
  // #4606: Edit seeds every section's draft at once — there is no section
  // `Edit` any more — and remembers what it seeded, so Save sends only what
  // changed and Cancel simply drops the drafts.
  function openInlineEdit(plan: Plan) {
    const fromCards = viewMode !== 'list';
    if (fromCards) setViewMode('list');
    setEditingId(plan.id);
    setExpanded((prev) => new Set(prev).add(plan.id));
    const drafts: PlanEditDrafts = {
      general: toPlanGeneralFormValues(plan),
      pricing: {
        price: initialPlanPriceInput(plan.current_price),
        tax_rate_id: plan.tax_rate_id != null ? String(plan.tax_rate_id) : '',
        membership_fee_scope: toMembershipFeeScope(plan.membership_fee_scope),
      },
      duration: durationFormOf(plan),
      benefits: {
        oneoff: savedBenefits(plan, 'oneoff').map((b) => ({ ...b })),
        session: savedBenefits(plan, 'session').map((b) => ({ ...b })),
        periodical: savedBenefits(plan, 'periodical').map((b) => ({ ...b })),
      },
      centers: {
        mode: plan.center_access_mode ?? 'specific_centers',
        ids: (plan.centers ?? []).map((c) => c.id),
      },
    };
    setEditInitial(drafts);
    setEditForm(drafts.general);
    setPricingForm(drafts.pricing);
    setPricingError(null);
    setDurationForm(drafts.duration);
    setBenefitDrafts(drafts.benefits);
    setCenterAccessMode(drafts.centers.mode);
    setSelectedCenterIds(drafts.centers.ids);
    // #4362: an edit writes the staff member's own language, whether or not it
    // has text yet, and never the fallback the read-only card shows.
    const editLocale = profileEditLocale(locale);
    setEditTextLocale({ name: editLocale, description: editLocale });
    setEditError(null);
    if (fromCards) {
      setTimeout(() => {
        document.getElementById(`plan-row-${plan.id}`)?.scrollIntoView({ block: 'start', behavior: 'smooth' });
      }, 50);
    }
  }

  // #4606: Cancel discards every section's draft together.
  function cancelEdit() {
    setEditingId(null);
    setEditError(null);
    setPricingError(null);
    setEditInitial(null);
  }

  /**
   * #4606 — the card's one Save: every section whose draft changed, in a fixed
   * order, each through the endpoint it always used. Every draft is validated
   * before the first request (`runEditSession()`); a failure before anything
   * was written keeps Edit open with the drafts, and one after a section was
   * already written opens the dialog that reloads the plan.
   */
  async function handleInlineSave(plan: Plan) {
    const initial = editInitial;
    if (!initial) return;
    const generalDirty = draftChanged(initial.general, editForm);
    const durationsDirty = !sameDurations(initial.duration, durationForm);
    const policyDirty = initial.duration.billing_frequency !== durationForm.billing_frequency
      || initial.duration.auto_renew !== durationForm.auto_renew;
    const pricingDirty = draftChanged(initial.pricing, pricingForm);
    const centersDirty = !isOnlinePlan(plan)
      && draftChanged(initial.centers, { mode: centerAccessMode, ids: selectedCenterIds });
    let parsedPrice: number | null = null;
    const steps: EditSessionStep[] = [
      {
        // The durations are columns of the plan itself, so they travel in the
        // same `PUT` as GENERAL and are written or refused with it.
        key: 'general',
        dirty: generalDirty || durationsDirty,
        validate: () => (isPlanGeneralFormValid(editForm) ? null : t('plans.error_required')),
        save: async () => {
          await apiFetch(`/membership-plans/${plan.id}`, {
            method: 'PUT',
            body: JSON.stringify({
              ...(generalDirty ? toPlanGeneralUpdatePayload(editForm) : {}),
              ...(durationsDirty ? durationBody(durationForm) : {}),
            }),
          });
        },
      },
      {
        // The cadence and Auto-renew are the same section to the user but a
        // different resource to the API (`billing_policies`). #820: still the
        // `(interval, unit)` pair the API and every assignment snapshot use.
        key: 'billing_policy',
        dirty: policyDirty,
        save: async () => {
          await apiFetch(`/membership-plans/${plan.id}/billing-policy`, {
            method: 'PUT',
            body: JSON.stringify(planBillingPolicyBody(durationForm.billing_frequency, durationForm.auto_renew)),
          });
        },
      },
      {
        // #547: saving supersedes the current price, which moves to the
        // history — so it is sent only when the price, VAT or scope changed.
        key: 'pricing',
        dirty: pricingDirty,
        validate: () => {
          const parsed = parsePlanPriceInput(pricingForm.price);
          if (!parsed.ok) return t(`plans.${parsed.errorKey}`);
          parsedPrice = parsed.price;
          return null;
        },
        save: async () => {
          await apiFetch(`/membership-plans/${plan.id}/pricing`, {
            method: 'PUT',
            body: JSON.stringify({
              price: parsedPrice,
              tax_rate_id: taxRateValue(pricingForm.tax_rate_id) !== '' ? parseInt(taxRateValue(pricingForm.tax_rate_id), 10) : null,
              membership_fee_scope: toMembershipFeeScope(pricingForm.membership_fee_scope),
            }),
          });
        },
      },
      {
        key: 'centers',
        dirty: centersDirty,
        // #3884: Specific centers with none checked is not saved.
        validate: () => (centersEditBlocked(plan, centerAccessMode, selectedCenterIds) ? t('plans.error_specific_centers_required') : null),
        save: async () => {
          await apiFetch(`/membership-plans/${plan.id}/centers`, {
            method: 'PUT',
            body: JSON.stringify({
              center_access_mode: centerAccessMode,
              ...(centerAccessMode === 'specific_centers' ? { center_ids: selectedCenterIds } : {}),
            }),
          });
        },
      },
      ...BENEFIT_SECTIONS.map(({ section, endpoint }): EditSessionStep => {
        const draft = benefitDrafts[section];
        return {
          key: section,
          // #893: a required Product the plan has no stored row for yet
          // (`implicit`) is persisted by the section's next save, so it makes
          // the section dirty.
          dirty: draftChanged(initial.benefits[section], draft) || draft.some((row) => row.implicit),
          // #896 §6: an action that asks for a value must carry one. The API
          // refuses the same shape; catching it here names the item.
          validate: () => {
            const row = invalidBenefitValueRow(draft);
            return row ? t('plans.benefit_value_required', { item: row.product_name }) : null;
          },
          save: async () => {
            await apiFetch(`/membership-plans/${plan.id}/${endpoint}`, {
              method: 'PUT',
              body: JSON.stringify({ items: toBenefitItems(draft) }),
            });
          },
        };
      }),
    ];

    setEditSaving(true); setEditError(null); setPricingError(null);
    try {
      const result = await runEditSession(steps);
      if (result.ok) {
        if (result.saved.includes('pricing')) toast(t('plans.pricing_saved'), 'success');
        cancelEdit();
        load();
        return;
      }
      if (result.reason === 'invalid') {
        // #3641: a price problem is the Pricing section's own error line.
        if (result.key === 'pricing') setPricingError(result.message);
        else setEditError(result.message);
        return;
      }
      // #4033: an activation refused for its Products is a red toast naming them.
      const blocked = inactiveProductsMessage(result.error, 'membership_plan', tDeps);
      const message = blocked ?? errorMessage(result.error, t('plans.error_generic'));
      if (partiallySaved(result)) {
        setSaveFailed(message);
        return;
      }
      if (blocked) toast(blocked, 'error');
      if (result.key === 'pricing') setPricingError(message);
      else setEditError(message);
    } finally {
      setEditSaving(false);
    }
  }

  // #4606: the dialog's one answer — leave Edit and read the plan as stored.
  async function refreshAfterFailedSave() {
    setSaveFailed(null);
    cancelEdit();
    await load();
  }

  // ─── Status toggle (#4016) ──────────────────────────────────────────────────
  // The expanded card's one Status control, in its top-right corner, in place of
  // the GENERAL form's Status dropdown: every lifecycle status that dropdown
  // offered, drawn in the Theme's toggle colours (the chip palette stays the
  // chips'). In Edit mode it sets the draft the card's Save sends; on the
  // read-only card it persists at once through the existing
  // `PUT /membership-plans/:id` with a status-only body, so every rule that PUT
  // applies is unchanged.
  async function handlePlanStatusChange(plan: Plan, next: Plan['lifecycle_status']) {
    if (editingId === plan.id) { setEditForm((f) => ({ ...f, lifecycle_status: next })); return; }
    setStatusSavingId(plan.id);
    try {
      await apiFetch(`/membership-plans/${plan.id}`, { method: 'PUT', body: JSON.stringify({ lifecycle_status: next }) });
      await load();
    } catch (err: any) {
      toast(inactiveProductsMessage(err, 'membership_plan', tDeps) ?? err.message ?? t('plans.error_generic'), 'error');
    } finally {
      setStatusSavingId(null);
    }
  }

  function renderPlanStatusToggle(plan: Plan) {
    const isEditing = editingId === plan.id;
    return (
      <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: 8 }}>
        <StatusToggle
          tone="theme"
          ariaLabel={t('plans.label_lifecycle_status')}
          options={LIFECYCLE_STATUSES.map((s) => ({ value: s, label: t(`status.${s}`) }))}
          value={isEditing ? editForm.lifecycle_status : plan.lifecycle_status}
          onChange={(next) => handlePlanStatusChange(plan, next as Plan['lifecycle_status'])}
          disabled={!canWrite || statusSavingId === plan.id || (isEditing && editSaving)}
          title={readOnlyTitle}
        />
      </div>
    );
  }

  // ─── Inline create ──────────────────────────────────────────────────────────

  function openInlineNew() {
    const fresh = emptyInlineNew();
    setInlineNew(fresh);
    const createLocale = profileEditLocale(locale);
    setNewTextLocale({ name: createLocale, description: createLocale });
    setTimeout(() => newNameRef.current?.focus(), 50);
  }

  function cancelInlineNew() {
    setInlineNew(null);
  }

  async function saveInlineNew() {
    if (!inlineNew) return;
    if (!hasTextInAnyLanguage(inlineNew, 'name')) { setInlineNew({ ...inlineNew, error: t('plans.error_required') }); return; }
    const location = planCreationLocationPayload(inlineNew.location);
    if ('errorKey' in location) { setInlineNew({ ...inlineNew, error: t(location.errorKey) }); return; }
    setInlineNew({ ...inlineNew, saving: true, error: null });
    try {
      const created = await apiFetch<Plan>('/membership-plans', {
        method: 'POST',
        body: JSON.stringify({
          name: inlineNew.name.trim(),
          description: inlineNew.description.trim() || null,
          translations: toTranslationsPayload(inlineNew.tr),
          // #4091: a new plan is a Draft, Staff Only and on the gym's default tax
          // rate — the API's own defaults. None of the three is asked on create;
          // each stays editable afterwards.
          member_limit: inlineNew.member_limit,
          // #547: a plan's price is always the final VAT-inclusive customer price.
          tax_behavior: 'inclusive',
          ...location.body,
        }),
      });
      await apiFetch(`/membership-plans/${created.id}/billing-policy`, {
        method: 'PUT',
        body: JSON.stringify(DEFAULT_BILLING_POLICY),
      });
      setInlineNew(null);
      load();
    } catch (err: any) {
      setInlineNew({ ...inlineNew, saving: false, error: err.message ?? t('plans.error_generic') });
    }
  }

  // ─── Delete ─────────────────────────────────────────────────────────────────

  async function handleDelete() {
    if (!deleting) return;
    try {
      await apiFetch(`/membership-plans/${deleting.id}`, { method: 'DELETE' });
      setDeleting(null);
      load();
    } catch (err: any) {
      setDeleting(null);
      toast(err.message ?? t('plans.error_generic'));
    }
  }

  // ─── Duplicate ──────────────────────────────────────────────────────────────

  async function handleDuplicate(plan: Plan) {
    try {
      await apiFetch(`/membership-plans/${plan.id}/duplicate`, { method: 'POST' });
      load();
    } catch (err: any) {
      toast(err.message ?? t('plans.error_generic'));
    }
  }

  // ─── Apply price to Assigned Plans (#547) ───────────────────────────────────

  async function handleApplyPricing() {
    if (!applyPricingFor) return;
    setApplyingPricing(true);
    try {
      const result = await apiFetch<ApplyPriceResult>(
        `/membership-plans/${applyPricingFor.id}/pricing/apply-to-assigned-plans`,
        { method: 'POST' },
      );
      setApplyPricingFor(null);
      // #3890: a refused assignment is never reported as applied; name each one and its blocker.
      const refused = result.refused ?? [];
      if (refused.length > 0) {
        toast(t('plans.apply_price_refused', {
          updated: result.updated,
          count: refused.length,
          list: applyPriceRefusedList(refused, (key) => t(`plans.${key}`)),
        }));
        load();
        return;
      }
      toast(
        result.kept_discounted > 0
          ? t('plans.apply_price_done_with_discounts', { updated: result.updated, kept: result.kept_discounted })
          : t('plans.apply_price_done', { updated: result.updated }),
        'success',
      );
      load();
    } catch (err: any) {
      toast(err.message ?? t('plans.error_generic'));
    } finally {
      setApplyingPricing(false);
    }
  }

  // Active, tenant-scoped items grouped by the server-computed category. New
  // selections only ever come from these; an item already attached to the plan
  // but since deactivated is merged back per-row by benefitRowOptions().
  function categoryItems(section: BenefitSection, plan: Plan): Product[] {
    const selectable = plan.selectable_product_ids ? new Set(plan.selectable_product_ids) : null;
    return products.filter((gc) => gc.benefit_category === section && gc.status === 'active'
      && (selectable === null || selectable.has(Number(gc.id))));
  }

  // ─── Render helpers ─────────────────────────────────────────────────────────

  // #816 GENERAL: one field list, two renderings. `generalValue()` is the
  // read-only one (and the only place the em dash convention is applied);
  // `renderGeneralControl()` is the Edit form's, because every control needs its
  // own type, options and validation. A field added to PLAN_GENERAL_FIELDS
  // reaches the read-only view; making it `editable` is what asks for a control.
  function generalValue(plan: Plan, field: PlanGeneralField): string {
    return formatPlanGeneralField(
      plan,
      field,
      (key) => t(`status.${key}`),
      (value) => t(`plans.member_limit_${value}`),
      locale,
    );
  }

  // #3983: one Name / Description control for the create and the edit form —
  // an input (Name) or a textarea (Description) showing one language, with the
  // globe that opens all of them in the shared translations modal.
  function renderTextControl({ id, field, texts, textLocale, onChange, onOpenTranslations, autoFocus, inputRef, placeholder }: {
    id: string;
    field: MultilingualField;
    texts: MultilingualTexts;
    textLocale: MultilingualLocale;
    onChange: (next: MultilingualTexts) => void;
    onOpenTranslations: () => void;
    autoFocus?: boolean;
    inputRef?: React.Ref<HTMLInputElement>;
    placeholder?: string;
  }) {
    const value = textValues(texts, field)[textLocale];
    const set = (v: string) => onChange(setTextValue(texts, field, textLocale, v));
    return (
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 4 }}>
        {field === 'name' ? (
          <input id={id} ref={inputRef} value={value} onChange={(e) => set(e.target.value)} autoFocus={autoFocus}
            placeholder={placeholder} lang={textLocale} style={inlineInputStyle} />
        ) : (
          <textarea id={id} rows={3} value={value} onChange={(e) => set(e.target.value)}
            placeholder={placeholder} lang={textLocale} style={{ ...inlineInputStyle, resize: 'vertical', fontFamily: 'inherit' }} />
        )}
        <GlobeButton label={t('plans.translations_open', { field: textFieldLabel(field) })} onClick={onOpenTranslations} />
      </div>
    );
  }

  function renderGeneralControl(plan: Plan, field: PlanGeneralField) {
    const id = `plan-${plan.id}-${field.key}`;
    switch (field.key) {
      case 'name':
      case 'description':
        return renderTextControl({
          id,
          field: field.key,
          texts: editForm,
          textLocale: editTextLocale[field.key],
          onChange: (next) => setEditForm({ ...editForm, ...next }),
          onOpenTranslations: () => setLangModal({ field: field.key as MultilingualField, target: 'edit' }),
          autoFocus: field.key === 'name',
          // #4362: an empty profile-language value shows what a reader sees in its place.
          placeholder: profileFallbackText(textValues(editForm, field.key), editTextLocale[field.key]),
        });
      case 'enrollment_status':
        return (
          <select
            id={id}
            value={editForm.enrollment_status}
            onChange={(e) => setEditForm({ ...editForm, enrollment_status: e.target.value as PlanGeneralFormValues['enrollment_status'] })}
            style={inlineSelectStyle}
          >
            {ENROLLMENT_STATUSES.map((st) => <option key={st} value={st}>{t(`status.${st}`)}</option>)}
          </select>
        );
      case 'recommended':
        return (
          <YesNoToggle
            checked={editForm.recommended}
            onChange={(next) => setEditForm({ ...editForm, recommended: next })}
            yesLabel={t('plans.yes')}
            noLabel={t('plans.no')}
            ariaLabel={t('plans.label_recommended')}
          />
        );
      case 'member_limit':
        return (
          <select
            id={id}
            value={editForm.member_limit}
            onChange={(e) => setEditForm({ ...editForm, member_limit: e.target.value as PlanGeneralFormValues['member_limit'] })}
            style={inlineSelectStyle}
          >
            {MEMBER_LIMITS.map((m) => <option key={m} value={m}>{t(`plans.member_limit_${m}`)}</option>)}
          </select>
        );
      default:
        return null;
    }
  }

  /**
   * #4072: the plan's expanded body — read-only, or its editors under `⋮ → Edit`.
   * One body for both views: the List row expands into it and a Card's
   * *Show all attributes* (and `⋮ → Details`) expands into the very same one.
   */
  function renderPlanBody(plan: Plan, isEditing: boolean, isPriceHistoryOpen: boolean) {
    return (
      <div style={{ padding: '16px 20px', borderTop: '1px solid var(--gd-card-border, #eee)' }}>
        {renderPlanStatusToggle(plan)}
        {/* GENERAL (§3) — the plan's own columns, declared once in planProfile.ts */}
        <SectionHeader title={t('plans.section_general')} />
        {isEditing ? (
          <div style={{ margin: '6px 0 10px' }}>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16 }}>
              {PLAN_GENERAL_EDITABLE_FIELDS.map((field) => (
                <div key={field.key} style={field.key === 'name' || field.key === 'description' ? { gridColumn: '1 / -1' } : undefined}>
                  <label htmlFor={`plan-${plan.id}-${field.key}`} style={inlineLabelStyle}>
                    {t(`plans.${field.labelKey}`)}
                  </label>
                  {renderGeneralControl(plan, field)}
                </div>
              ))}
            </div>
            {/* #547: price and VAT are edited in the Pricing section below —
                changing them there is what opens a new price and files the old
                one in the history, so they are deliberately not repeated here. */}
            <p style={{ ...fieldDescStyle, margin: '8px 0' }}>{t('plans.tax_rate_moved_hint')}</p>
          </div>
        ) : (
          PLAN_GENERAL_FIELDS.map((field) => (
            <DetailRow
              key={field.key}
              label={t(`plans.${field.labelKey}`)}
              value={
                field.format === 'member_limit'
                  ? <span style={memberLimitChipStyle}>{generalValue(plan, field)}</span>
                  : field.format === 'yes_no'
                    ? (
                      <YesNoToggleValue
                        checked={generalValue(plan, field) === 'yes'}
                        yesLabel={t('plans.yes')}
                        noLabel={t('plans.no')}
                        ariaLabel={t(`plans.${field.labelKey}`)}
                      />
                    )
                    : generalValue(plan, field)
              }
            />
          ))
        )}

        {/* PRICING (§4) — immediately after GENERAL, and read-only
            unless the card is in Edit mode. One price per plan, always
            VAT-inclusive (#547): the same resource as before, reached
            from a different place. */}
        <SectionHeader
          title={t('plans.section_pricing')}
          action={isEditing && plan.current_price != null ? (
            /* #963: a PRICING action, so it belongs beside PRICING's own
               title. Pushing the stored price onto the plan's Assigned Plans
               changes what existing members pay — a write, so it stays inside
               Edit mode (#816). #4606: it pushes the price already saved, so
               it waits while the Pricing draft differs from it. */
            <button
              onClick={() => setApplyPricingFor(plan)}
              disabled={!canWrite || (editInitial != null && draftChanged(editInitial.pricing, pricingForm))}
              title={readOnlyTitle}
              style={readOnlyStyle(primaryBtnSmall(), !canWrite)}
            >
              {t('plans.apply_price_to_assigned')}
            </button>
          ) : null}
        />
        {isEditing ? (
          <div style={{ margin: '6px 0 10px', padding: 10, background: 'rgba(0,0,0,0.02)', borderRadius: 6 }}>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginBottom: 8 }}>
              <div>
                <label htmlFor={`plan-${plan.id}-price`} style={inlineLabelStyle}>{t('plans.label_price_incl_tax')}</label>
                <input
                  id={`plan-${plan.id}-price`}
                  type="number" min="0" step="0.01" inputMode="decimal"
                  value={pricingForm.price}
                  onChange={(e) => setPricingForm({ ...pricingForm, price: e.target.value })}
                  style={inlineInputStyle}
                />
              </div>
              <div>
                <label htmlFor={`plan-${plan.id}-tax-rate`} style={inlineLabelStyle}>{t('plans.label_tax_rate')}</label>
                <select
                  id={`plan-${plan.id}-tax-rate`}
                  value={taxRateValue(pricingForm.tax_rate_id)}
                  onChange={(e) => setPricingForm({ ...pricingForm, tax_rate_id: e.target.value })}
                  style={inlineSelectStyle}
                >
                  {taxRateOptions(taxRateValue(pricingForm.tax_rate_id)).map((tr) => (
                    <option key={tr.id} value={tr.id}>{tr.name} ({parseFloat(tr.rate_percent)}%)</option>
                  ))}
                </select>
              </div>
              {/* #2834 — beside the price and VAT: whether the fee is charged once per
                  assignment or once per beneficiary. Frozen onto each new assignment. */}
              <div>
                <label htmlFor={`plan-${plan.id}-fee-scope`} style={inlineLabelStyle}>{t('plans.label_fee_scope')}</label>
                <select
                  id={`plan-${plan.id}-fee-scope`}
                  value={pricingForm.membership_fee_scope}
                  onChange={(e) => setPricingForm({ ...pricingForm, membership_fee_scope: e.target.value })}
                  style={inlineSelectStyle}
                >
                  {MEMBERSHIP_FEE_SCOPES.map((scope) => (
                    <option key={scope} value={scope}>{t(`plans.${membershipFeeScopeLabelKey(scope)}`)}</option>
                  ))}
                </select>
              </div>
            </div>
            <p style={{ ...fieldDescStyle, margin: '0 0 8px' }}>{t('plans.fee_scope_help')}</p>
            {(() => {
              // Req. 6/7/11/12: the entered price is always the final VAT-inclusive
              // customer price — the net is derived from it live, and picking another
              // VAT re-splits the same gross rather than stacking tax on top of it.
              const selected = taxRates.find((tr) => String(tr.id) === taxRateValue(pricingForm.tax_rate_id));
              const ratePercent = selected ? parseFloat(selected.rate_percent) : null;
              if (ratePercent == null || isNaN(ratePercent)) return null;
              const priceNum = parseFloat(pricingForm.price);
              const preview = !isNaN(priceNum) && priceNum >= 0
                ? computeVatPreview(priceNum, ratePercent, 'inclusive')
                : null;
              return (
                <p style={{ ...fieldDescStyle, margin: '0 0 8px' }}>
                  {t('plans.price_hint_inclusive', { rate: ratePercent })}
                  {preview && (
                    <> — {t('plans.price_preview', {
                      excl: preview.amount_excl_tax.toFixed(2),
                      tax: planTaxAmount(preview.amount_excl_tax, preview.amount_incl_tax).toFixed(2),
                      incl: preview.amount_incl_tax.toFixed(2),
                    })}</>
                  )}
                </p>
              );
            })()}
            <p style={{ ...fieldDescStyle, margin: '0 0 8px' }}>{t('plans.pricing_save_hint')}</p>
            {pricingError && <p role="alert" style={{ ...formErrorStyle, margin: '0 0 8px' }}>{pricingError}</p>}
          </div>
        ) : (
          <>
            <DetailRow
              label={t('plans.label_tax_rate')}
              value={plan.tax_rate_name ? `${plan.tax_rate_name} (${parseFloat(plan.tax_rate_percent ?? '0')}%)` : t('plans.tax_rate_default')}
            />
            <DetailRow
              label={t('plans.label_current_price')}
              value={formatPlanCurrentPrice(
                plan,
                t('plans.tax_included_suffix'),
                (excl, tax, incl) => t('plans.price_preview', { excl, tax, incl }),
              )}
            />
            <DetailRow
              label={t('plans.label_fee_scope')}
              value={t(`plans.${membershipFeeScopeLabelKey(plan.membership_fee_scope)}`)}
            />
          </>
        )}

        {/* PRICE HISTORY (#881) — a collapsible card *inside* PRICING,
            not a section of its own. #817 §1 made the history
            collapsible and collapsed by default; #881 moves it to
            where it belongs, so the plan's prices — current and
            superseded — are read in one place and the history is
            rendered exactly once. The rows themselves are untouched:
            a superseded price is never rewritten, and the card holds
            no control but its own expander, so PRICING stays
            read-only outside Edit mode (#797/#816). */}
        <CollapsibleCard
          title={t('plans.section_prices')}
          open={isPriceHistoryOpen}
          onToggle={() => togglePriceHistory(plan.id)}
        >
          {(plan.price_history ?? []).length === 0 ? (
            <p style={hintSt}>{t('plans.no_prices')}</p>
          ) : (
            // Newest first — the plan's current price heads its own history.
            [...(plan.price_history ?? [])]
              .sort((a, b) =>
                Number(a.status === 'inactive') - Number(b.status === 'inactive')
                || String(b.valid_from).localeCompare(String(a.valid_from))
                || b.id - a.id)
              .map((row) => (
                <div key={row.id} style={benefitRowStyle}>
                  <span style={benefitNameStyle}>
                    {String(row.valid_from).slice(0, 10)}{row.valid_to ? ` – ${String(row.valid_to).slice(0, 10)}` : ''}
                  </span>
                  <span style={benefitValueStyle}>
                    €{parseFloat(row.price).toFixed(2)}
                    {row.tax_rate_percent != null && ` (${t('plans.price_hint_inclusive', { rate: parseFloat(row.tax_rate_percent) })})`}
                  </span>
                  <StatusBadge status={row.status} label={t(`plans.price_status_${row.status}`)} />
                </div>
              ))
          )}
        </CollapsibleCard>

        {/* #635 §7 + stage 13: Billing & Duration — the Promotion's
            Free Period / Paid Duration / Pre-paid Duration / Bonus
            Duration, on the Plan itself, plus the Billing frequency
            and Auto-renew that used to be a "Billing Policy" section
            of their own. It is the Plan's only billing section now,
            and the one place its durations and cadence are set, so it
            opens with every other section under `⋮ → Edit` (#4606).
            The Assigned Plan's own Billing & Duration is read-only. */}
        <SectionHeader title={t('plans.section_billing_duration')} />
        {isEditing ? (
          <div style={{ margin: '6px 0 10px' }}>
            {/* #892: each box now carries its unit beside it, so the
                four columns wrap rather than squeezing the suffix. */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 8, marginBottom: 8 }}>
              {DURATION_FIELDS.map((field) => (
                <div key={field}>
                  <label htmlFor={`plan-${plan.id}-${field}`} style={inlineLabelStyle}>{t(`plans.label_${field}`)}</label>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <input
                      id={`plan-${plan.id}-${field}`}
                      type="number" min="0"
                      value={durationForm[field]}
                      onChange={(e) => setDurationForm({ ...durationForm, [field]: e.target.value })}
                      placeholder="0"
                      style={{ ...inlineInputStyle, flex: 1, minWidth: 0 }}
                    />
                    {/* #892 §3: the unit each number is counted in,
                        taken from the Billing Frequency selected
                        below — so changing the dropdown changes the
                        unit on screen and never the values. */}
                    <span style={{ ...fieldDescStyle, whiteSpace: 'nowrap' }}>
                      {t('plans.periods_unit_suffix', {
                        frequency: planT(PLAN_BILLING_FREQUENCY_OPTIONS[durationForm.billing_frequency].periodLabelKey),
                      })}
                    </span>
                  </div>
                </div>
              ))}
            </div>
            <p style={{ ...fieldDescStyle, margin: '0 0 8px' }}>{t('plans.desc_billing_duration')}</p>
            {/* The cadence: how often the member is charged, which
                the durations do not say (stage 13). #820: one
                dropdown of the two cadences a gym bills on — the
                number box and the unit list are gone, and the pair
                they used to spell out is derived on save. */}
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 4 }}>
              <label htmlFor={`plan-${plan.id}-billing-frequency`} style={{ width: 160, flexShrink: 0, fontSize: 13, color: 'var(--gd-text-secondary, #555)' }}>{t('plans.label_billing_frequency')}</label>
              <select
                id={`plan-${plan.id}-billing-frequency`}
                value={durationForm.billing_frequency}
                onChange={(e) => setDurationForm({ ...durationForm, billing_frequency: e.target.value as PlanBillingFrequency })}
                style={{ ...inlineSelectStyle, flex: 1 }}
              >
                {PLAN_BILLING_FREQUENCIES.map((freq) => (
                  <option key={freq} value={freq}>{tFreq(PLAN_BILLING_FREQUENCY_OPTIONS[freq].labelKey)}</option>
                ))}
              </select>
            </div>
            <div style={{ ...fieldDescStyle, marginLeft: 168, marginBottom: 10 }}>{t('plans.desc_recurring_billing')}</div>
            {/* A Plan configured before #820 may sit on a cadence
                neither option names. Saving this section moves it to
                the selected one, so it is said out loud rather than
                happening quietly behind an unchanged-looking form. */}
            {durationForm.legacy_cadence && (
              <div style={{ ...fieldDescStyle, marginLeft: 168, marginTop: -6, marginBottom: 10, color: 'var(--gd-status-warning, #8a6d1f)' }}>
                {t('plans.billing_frequency_legacy_notice', { current: durationForm.legacy_cadence })}
              </div>
            )}
            <div style={{ marginBottom: 10 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <input
                  type="checkbox"
                  id={`auto_renew_${plan.id}`}
                  checked={durationForm.auto_renew}
                  onChange={(e) => setDurationForm({ ...durationForm, auto_renew: e.target.checked })}
                />
                <label htmlFor={`auto_renew_${plan.id}`} style={{ fontSize: 13, cursor: 'pointer' }}>{t('plans.label_auto_renew')}</label>
              </div>
              <div style={{ ...fieldDescStyle, marginLeft: 26 }}>{t('plans.desc_auto_renew')}</div>
            </div>
          </div>
        ) : (
          <>
            {/* #879: the same compact `Label: Value` summary the
                Promotion card shows, from the same component — the
                two-column DetailRow list is gone, and with it the
                two long explanatory sentences (§5/§6), which belong
                to the section's editor under `⋮ → Edit`. What
                each value *means* is unchanged: an unconfigured
                duration still reads "Not configured" (§4), and a
                Plan with no billing policy still says so below. */}
            <div style={{ marginBottom: 10 }}>
              <BillingDurationSummary
                items={billingDurationItems([
                  // #892: the value carries the unit the count is
                  // in — "2 × 4 Weeks", never "2 month(s)" for a
                  // Plan that bills every four weeks.
                  ...DURATION_FIELDS.map((field) => ({
                    key: field,
                    label: t(`plans.label_${field}`),
                    value: formatPlanDurationPeriods(plan[field], plan.billing_policy, planT),
                  })),
                  plan.billing_policy != null && {
                    key: 'billing_frequency',
                    label: t('plans.label_billing_frequency'),
                    value: billingFrequencyText(plan.billing_policy.recurring_billing_interval, plan.billing_policy.recurring_billing_unit),
                  },
                  plan.billing_policy != null && {
                    key: 'auto_renew',
                    label: t('plans.auto_renew'),
                    value: plan.billing_policy.auto_renew ? t('plans.yes') : t('plans.no'),
                  },
                ])}
              />
              <BillingDurationExplanations
                config={{
                  free_periods: plan.free_periods,
                  paid_periods: plan.paid_periods,
                  pay_beforehand_periods: plan.pay_beforehand_periods,
                  bonus_periods: plan.bonus_periods,
                  recurring_billing_interval: plan.billing_policy?.recurring_billing_interval,
                  recurring_billing_unit: plan.billing_policy?.recurring_billing_unit,
                  auto_renew: plan.billing_policy != null ? !!plan.billing_policy.auto_renew : undefined,
                }}
              />
              {plan.billing_policy == null && (
                <p style={{ ...hintSt, marginTop: 6 }}>{t('plans.no_billing')}</p>
              )}
            </div>
          </>
        )}

        {/* #635 §3–§5: One-off / Session / Period Benefits, the same
            three Product-keyed sections a Promotion has, edited in
            place under `⋮ → Edit` and saved by the card's one Save
            (#4606), with no modal (§15).
            #816 §6–§8: the Plan keeps these names — never the
            Promotion's, which #815 renamed. */}
        {BENEFIT_SECTIONS.map(({ section, titleKey, emptyKey, addKey, showFrequency, frequencyColumn }) => (
          <div key={section}>
            <SectionHeader title={t(`plans.${titleKey}`)} />
            {isEditing ? (
              <div style={{ margin: '6px 0 10px' }}>
                <p style={{ ...hintSt, marginTop: 0 }}>
                  {t(plan.center_access_mode === 'online'
                    ? 'plans.products_location_online_hint'
                    : 'plans.products_location_physical_hint')}
                </p>
                <ProductBenefitEditor
                  t={(key, values) => t(`plans.${key}` as any, values as any)}
                  addKey={addKey}
                  draft={benefitDrafts[section]}
                  setDraft={(fn) => setBenefitDrafts((prev) => ({ ...prev, [section]: fn(prev[section]) }))}
                  categoryItems={categoryItems(section, plan)}
                  showFrequency={showFrequency}
                  frequencyColumn={frequencyColumn}
                  enforceMandatory
                  benefitContext="plan"
                  showPlanMandatory
                  showOnePerMember
                  showPerMemberQuantity
                  /* #2808: no Direct Discount (%) here. It is
                     configured per assignment, on the Assigned
                     Plan card; a stored value is kept by the PUT. */
                />
              </div>
            ) : (
              <ProductBenefitView
                t={(key, values) => t(`plans.${key}` as any, values as any)}
                emptyKey={emptyKey}
                rows={savedBenefits(plan, section)}
                showFrequency={showFrequency}
                frequencyColumn={frequencyColumn}
                enforceMandatory
                benefitContext="plan"
                /* #916: the Original and Final Price the server
                   computed for each row — the page formats, it
                   never prices (#817). */
                showPrices
                /* #3694: the line total leads, `10 × €50.00`
                   under it, as on the Assigned Plan card. */
                emphasizeLineTotal
                showPlanMandatory
                showOnePerMember
                showPerMemberQuantity
                showSharingType
              />
            )}
          </div>
        ))}

        {/* CENTERS (§9) */}
        <SectionHeader title={t('plans.section_centers')} />
        {isEditing && !isOnlinePlan(plan) ? (
          <div style={{ margin: '6px 0 10px' }}>
            {/* #3744: a physical plan moves between physical configurations, never to Online. */}
            <PlanCenterAccessFields
              idPrefix={`plan_${plan.id}`}
              mode={centerAccessMode}
              onModeChange={setCenterAccessMode}
              centerIds={selectedCenterIds}
              onCenterIdsChange={setSelectedCenterIds}
              centers={allCenters}
              t={t}
            />
            {centersEditBlocked(plan, centerAccessMode, selectedCenterIds) && (
              <p role="alert" style={{ ...formErrorStyle, margin: '6px 0 0' }}>{t('plans.error_specific_centers_required')}</p>
            )}
          </div>
        ) : plan.center_access_mode === 'online' ? (
          <>
            <DetailRow label="" value={t('plans.center_mode_online')} />
            {isEditing && <p style={{ ...fieldDescStyle, margin: '4px 0 0' }}>{t('plans.location_online_locked')}</p>}
          </>
        ) : plan.center_access_mode === 'all_centers' || plan.center_access_mode === 'member_default_center' ? (
          <DetailRow label="" value={t(`plans.center_mode_${plan.center_access_mode}`)} />
        ) : (plan.centers ?? []).length === 0 && Number(plan.online_access) !== 1 ? (
          <DetailRow label="" value={t('plans.all_centers')} />
        ) : (
          <>
            {(plan.centers ?? []).map((c) => <DetailRow key={c.id} label="" value={c.name} />)}
            {Number(plan.online_access) === 1 && <DetailRow label="" value={t('plans.center_online')} />}
          </>
        )}

        {/* MEDIA (#1514) — the plan's image. Read-only outside Edit mode;
            in it the control acts on the server straight away
            (`POST`/`DELETE /membership-plans/:id/image`), so the
            surrounding PUT neither carries nor can undo it. The
            server makes the WebP master and thumbnail. */}
        <SectionHeader title={t('plans.section_media')} />
        <div style={{ margin: '6px 0 10px' }}>
          {isEditing ? (
            <MemberImageField
              target={{
                kind: 'immediate',
                memberId: plan.id,
                basePath: '/membership-plans',
                imageUrl: plan.image_url ?? null,
                stamp: plan.modified_at,
                onChanged: (updated) => {
                  setPlans((prev) => prev.map((p) => (p.id === plan.id ? { ...p, ...(updated as Plan) } : p)));
                },
              }}
              disabled={!canWrite}
              disabledTitle={readOnlyTitle}
              label={(key) => t(`plans.${key}`)}
            />
          ) : (
            <MemberImagePreview
              src={memberImagePreviewSrc(plan.image_url ?? null, plan.modified_at)}
              emptyLabel={t('plans.image_none')}
            />
          )}
        </div>

        {/* EXAMPLE TIMELINE (§10, #818) — the Promotion card's own
            simulation, for a Plan: one row per billing period of the
            Plan's cadence, each row's Status and Billing decided
            server-side by the same rule the nightly run prices a
            cycle with. Read-only by nature — computed on every read
            and never persisted, and a Membership Plan is not
            assigned to anybody, so the dates are an illustration
            from a hypothetical enrollment today. */}
        <CollapsibleCard
          title={t('plans.section_fee_simulation')}
          open={feeSimOpen.has(plan.id)}
          onToggle={() => toggleFeeSim(plan.id)}
        >
        {plan.example_timeline?.available ? (
          <>
            {plan.example_timeline.anchorDate && (
              <p style={{ margin: '0 0 8px', fontSize: 12, color: 'var(--gd-text-secondary, #666)' }}>
                {t('plans.timeline_example_note', {
                  date: fmtTimelineDate(plan.example_timeline.anchorDate, gymFmt),
                })}
              </p>
            )}
            <ExampleTimeline
              labels={{
                // #1130 stage 2 — the Cycle column is rendered only
                // for rows that carry an iteration, which is the
                // server's answer and not this page's.
                cycle: t('plans.col_cycle'),
                period: t('plans.col_period'),
                dates: t('plans.col_dates'),
                status: t('plans.col_status'),
                billing: t('plans.col_billing'),
              }}
              rows={plan.example_timeline.periods.map((row, i) => ({
                key: row.period,
                cycle: planTimelineRowCycle(
                  plan.example_timeline.periods, plan.example_timeline.cycle, i,
                ),
                // #4378 — the prorated stretch to the first calendar date reads as such, with the engine's days.
                period: row.proration
                  ? t('plans.timeline_prorated_period')
                  : row.endsOn ? String(row.period) : `${row.period}+`,
                dates: (row.endsOn
                  ? `${fmtTimelineDate(row.startsOn, gymFmt)} – ${fmtTimelineDate(row.endsOn, gymFmt)}`
                  : t('plans.timeline_dates_from', { date: fmtTimelineDate(row.startsOn, gymFmt) }))
                  + (row.proration
                    ? ` (${t('plans.simulation_prorated', { days: row.proration.proratedDays, period: row.proration.periodDays })})`
                    : ''),
                status: t(`plans.${PLAN_TIMELINE_STATUS_LABEL_KEYS[row.status]}` as any),
                billing: formatPlanTimelineBilling(
                  row,
                  t('plans.timeline_no_charge'),
                  t('plans.tax_included_suffix'),
                  // #946 / #2883 — the first Pre-paid period collects the whole
                  // Pre-paid Duration, so the cell says how many periods its
                  // amount covers, in the Plan's own cadence.
                  prepaidPaymentLabel(
                    row.prepaidPeriods, plan.billing_policy ? {
                      interval: plan.billing_policy.recurring_billing_interval,
                      unit: plan.billing_policy.recurring_billing_unit,
                    } : null,
                    (key, values) => t(`${BILLING_FREQUENCY_NAMESPACE}.${key}` as any, values as any),
                  ),
                ),
                tone: planTimelineRowTone(row),
              }))}
              cycleNote={(() => {
                // §1 — `↻ Repeats indefinitely` after the second
                // iteration, or `✓ One cycle only — no renewal` for
                // a Plan whose cycle runs through once. Which one is
                // the shared rule's answer; the wording is this
                // page's key.
                const key = planTimelineCycleNoteKey(plan.example_timeline.cycle);
                return key ? t(`plans.${key}` as any) : null;
              })()}
              footnotes={
                <>
                  <p style={{ margin: '8px 0 0', fontSize: 11, color: 'var(--gd-text-muted, #aaa)', fontStyle: 'italic' }}>
                    {t('plans.timeline_disclaimer')}
                  </p>
                  <p style={{ margin: '4px 0 0', fontSize: 11, color: 'var(--gd-text-muted, #aaa)', fontStyle: 'italic' }}>
                    {t('plans.timeline_duration_disclaimer')}
                  </p>
                  <p style={{ margin: '4px 0 0', fontSize: 11, color: 'var(--gd-text-muted, #aaa)', fontStyle: 'italic' }}>
                    {t('plans.timeline_promotions_disclaimer')}
                  </p>
                </>
              }
            />
          </>
        ) : (
          // The server's `reason` is a single, known condition (no
          // billing frequency configured), so it is said in the
          // viewer's language rather than relayed in English.
          <p style={hintSt}>{t('plans.timeline_unavailable')}</p>
        )}
        </CollapsibleCard>

        {/* BILLING EVENT SIMULATION (#915) — the billing events a
            member enrolling today would actually be charged, grouped
            by date: the Membership Fee plus every Product the
            Plan carries, each at the price the Plan's own treatment
            gives it. A projection over the same engine the nightly
            run prices a cycle with, so it cannot advertise a charge
            the run does not make. Nothing is persisted and nothing
            is charged. */}
        {(() => {
          const simT = (key: string, values?: Record<string, string | number>) =>
            t(`plans.${key}` as any, values as any);
          return (
            <>
              {/* #2470 — heading, chart, then the collapsed details. */}
              <SectionHeader title={t('plans.section_billing_event_simulation')} />
              <BillingEventSimulationPanel
                simulation={plan.billing_event_simulation}
                zeroToggle
                t={simT}
                formatDate={(date) => fmtTimelineDate(date, gymFmt)}
                detailsTitle={t('plans.section_billing_simulation_details')}
                cycleNote={(() => {
                  // #1130 stage 3 — the same marker the Membership Fee
                  // Simulation above carries, from the same rule and the
                  // same key: the two sections tell one story (§3).
                  const key = planTimelineCycleNoteKey(plan.billing_event_simulation?.cycle);
                  return key ? t(`plans.${key}` as any) : null;
                })()}
              />
            </>
          );
        })()}

        {/* #3649 — the plan editor's one Save/Cancel pair closes the
            whole editor: it sits after every section rather than
            under GENERAL, so staff need not scroll back up to commit.
            It saves exactly what it always did (the GENERAL fields),
            and its error line sits with it. */}
        {/* #4072: the read-only details carry no audit section; the plan's
            history stays one click away in the Audit Log (#675). */}
        {!isEditing && (
          <div style={{ marginTop: 16, display: 'flex' }}>
            <ViewAuditLogButton entityType="membership_plan" entityId={plan.id} size="small" />
          </div>
        )}

        {isEditing && (
          <div style={{ marginTop: 16 }}>
            {editError && <p style={{ color: 'var(--gd-status-error, #c0392b)', fontSize: 13, margin: '0 0 8px' }}>{editError}</p>}
            <div style={formActionsRowStyle}>
              <button onClick={cancelEdit} disabled={editSaving} style={btnSmall('#888')}>{t('plans.cancel')}</button>
              <button onClick={() => handleInlineSave(plan)} disabled={editSaving} style={primaryBtnSmall()}>
                {editSaving ? t('plans.saving') : t('plans.save_changes')}
              </button>
            </div>
          </div>
        )}
      </div>
    );
  }

  function renderInlineNewRow() {
    if (!inlineNew) return null;
    return (
      <div style={cardStyle(true)}>
        <div style={{ padding: '16px 20px' }}>
          {/* #3983: Description sits directly below Name, both multilingual. */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr', gap: 12, marginBottom: 12 }}>
            <div>
              <label htmlFor="new_plan_name" style={inlineLabelStyle}>{t('plans.label_name')} *</label>
              {renderTextControl({
                id: 'new_plan_name',
                field: 'name',
                texts: inlineNew,
                textLocale: newTextLocale.name,
                onChange: (next) => setInlineNew({ ...inlineNew, ...next }),
                onOpenTranslations: () => setLangModal({ field: 'name', target: 'new' }),
                inputRef: newNameRef,
                placeholder: t('plans.placeholder_name'),
              })}
            </div>
            <div>
              <label htmlFor="new_plan_description" style={inlineLabelStyle}>{t('plans.label_description')}</label>
              {renderTextControl({
                id: 'new_plan_description',
                field: 'description',
                texts: inlineNew,
                textLocale: newTextLocale.description,
                onChange: (next) => setInlineNew({ ...inlineNew, ...next }),
                onOpenTranslations: () => setLangModal({ field: 'description', target: 'new' }),
                placeholder: t('plans.placeholder_description'),
              })}
            </div>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12, marginBottom: 12 }}>
            <div>
              <label style={inlineLabelStyle} htmlFor="new_plan_location">{t('plans.label_location')} *</label>
              <select
                id="new_plan_location"
                value={inlineNew.location.type}
                onChange={(e) => setInlineNew({
                  ...inlineNew,
                  location: { ...inlineNew.location, type: e.target.value as PlanCreationLocationForm['type'] },
                })}
                style={inlineSelectStyle}
              >
                <option value="">{t('plans.location_placeholder')}</option>
                <option value="physical">{t('plans.location_physical')}</option>
                <option value="online">{t('plans.center_mode_online')}</option>
              </select>
              {inlineNew.location.type === 'physical' && (
                <div style={{ marginTop: 6 }}>
                  <PlanCenterAccessFields
                    idPrefix="new_plan"
                    mode={inlineNew.location.mode}
                    onModeChange={(mode) => setInlineNew({ ...inlineNew, location: { ...inlineNew.location, mode } })}
                    centerIds={inlineNew.location.centerIds}
                    onCenterIdsChange={(centerIds) => setInlineNew({ ...inlineNew, location: { ...inlineNew.location, centerIds } })}
                    centers={allCenters.filter((c) => !c.status || c.status === 'active')}
                    t={t}
                  />
                </div>
              )}
              <p style={{ ...fieldDescStyle, margin: '4px 0 0' }}>{t('plans.location_help')}</p>
            </div>
          </div>
          <p style={{ ...fieldDescStyle, margin: '0 0 6px' }}>
            {t('plans.tax_behavior_hint_inclusive')}
          </p>
          <p style={{ ...fieldDescStyle, margin: '0 0 12px' }}>
            {t('plans.default_billing_notice', {
              billing: tFreq(PLAN_BILLING_FREQUENCY_OPTIONS[DEFAULT_PLAN_BILLING_FREQUENCY].labelKey),
            })}
          </p>
          {inlineNew.error && <p style={{ color: 'var(--gd-status-error, #c0392b)', fontSize: 13, margin: '0 0 8px' }}>{inlineNew.error}</p>}
          <div style={inlineActionsRowStyle}>
            <button onClick={cancelInlineNew} style={btnSmall('#888')}>{t('plans.cancel')}</button>
            <button onClick={saveInlineNew} disabled={inlineNew.saving} style={primaryBtnSmall()}>
              {inlineNew.saving ? t('plans.saving') : t('plans.save_changes')}
            </button>
          </div>
        </div>
      </div>
    );
  }

  // #1648: the inline assignment editor lives in the List body, so from Card
  // View switch to the List first, then open it for this exact plan.
  function openAssign(plan: Plan) {
    if (viewMode !== 'list') setViewMode('list');
    setAssigningPlan(plan);
    setTimeout(() => {
      document.getElementById(`plan-row-${plan.id}`)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }, 50);
  }

  /** #3744: the Center column's words for a plan's location. */
  function locationText(plan: Plan): string {
    const summary = planLocationSummary(plan);
    if (summary.kind === 'online') return t('plans.center_mode_online');
    if (summary.kind === 'all_centers') return t('plans.center_mode_all_centers');
    if (summary.kind === 'member_default_center') return t('plans.center_mode_member_default_center');
    return [...summary.names, ...(summary.online ? [t('plans.center_online')] : [])].join(', ');
  }

  function planMenuItems(plan: Plan): ContextMenuItem[] {
    return [
        { kind: 'details' as const, label: t('plans.details'), onClick: () => openDetails(plan) },
        { kind: 'edit' as const, label: t('plans.edit'), onClick: () => openInlineEdit(plan), disabled: !canWrite, title: readOnlyTitle },
        { label: t('plans.assign_to_member'), onClick: () => openAssign(plan), disabled: !canAssign, title: assignReadOnlyTitle },
        { label: t('plans.duplicate'), onClick: () => handleDuplicate(plan), disabled: !canWrite, title: readOnlyTitle },
        { kind: 'delete' as const, label: t('plans.delete'), onClick: () => setDeleting(plan), danger: true, disabled: !canWrite, title: readOnlyTitle },
      ];
  }

  // ─── Render ─────────────────────────────────────────────────────────────────

  if (gymLoading || !canRead) return null;

  return (
    <div>
      {/* Header */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 20, gap: 12, flexWrap: 'wrap' }}>
        <h1 style={{ margin: 0 }}>{t('plans.title')}</h1>
        <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
          {sort.key !== 'position' && (
            <button type="button" onClick={() => setSort(DEFAULT_PLAN_SORT)} style={secondaryBtnSmall}>{t('plans.custom_order')}</button>
          )}
          <PlanViewToggle value={viewMode} onChange={setViewMode} />
          <button onClick={openInlineNew} title={readOnlyTitle} style={readOnlyStyle(primaryBtnStyle(), !canWrite)} disabled={!canWrite || inlineNew !== null}>{t('plans.add')}</button>
        </div>
      </div>

      {/* #3744: the Assigned Plans filter bar (#724) — labelled fields, a Clear. */}
      <FilterBar>
        <FilterField label={t('plans.filter_name')}>
          <input
            type="search"
            value={nameInput}
            onChange={(e) => setNameInput(e.target.value)}
            placeholder={t('plans.filter_name_placeholder')}
            style={filterControlStyle}
            aria-label={t('plans.filter_name')}
          />
        </FilterField>
        <FilterField label={t('plans.filter_status')}>
          <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} style={filterControlStyle} aria-label={t('plans.filter_status')}>
            <option value="">{t('status.all')}</option>
            <option value={ACTIVE_DRAFT_STATUS_FILTER}>{t('plans.filter_status_active_draft')}</option>
            {LIFECYCLE_STATUSES.map((s) => <option key={s} value={s}>{t(`status.${s}`)}</option>)}
          </select>
        </FilterField>
        <FilterField label={t('plans.filter_center')}>
          <select value={locationFilter} onChange={(e) => setLocationFilter(e.target.value)} style={filterControlStyle} aria-label={t('plans.filter_center')}>
            <option value="">{t('plans.filter_all_centers')}</option>
            {allCenters.map((c) => <option key={c.id} value={String(c.id)}>{c.name}</option>)}
            <option value="online">{t('plans.center_mode_online')}</option>
          </select>
        </FilterField>
        {(nameInput || statusFilter !== DEFAULT_PLAN_STATUS_FILTER || locationFilter) && (
          <button onClick={() => { setNameInput(''); setNameFilter(''); setStatusFilter(DEFAULT_PLAN_STATUS_FILTER); setLocationFilter(''); }} style={filterButtonStyle}>
            {t('plans.filter_clear')}
          </button>
        )}
      </FilterBar>

      {loading ? (
        <p style={{ color: 'var(--gd-text-muted, #888)' }}>{t('plans.loading')}</p>
      ) : plans.length === 0 && !inlineNew ? (
        <>
          {renderInlineNewRow()}
          <p style={{ color: 'var(--gd-text-muted, #888)' }}>{nameFilter || statusFilter || locationFilter ? t('plans.no_matches') : t('plans.empty')}</p>
        </>
      ) : (
        /* The header band and the cards share LIST_GRID_COLUMNS and scroll
           together, so they cannot fall out of line, and a narrow viewport
           scrolls the list instead of the page (#1011). */
        <div className={listScrollerClass('collapse')} style={{ overflowX: 'auto' }}>
        <div className={LIST_MIN_WIDTH_CLASS} style={{ minWidth: LIST_MIN_WIDTH }}>
        {/* Column headers (List view only — the card grid has none) */}
        {viewMode === 'list' && <div className={LIST_GRID_ROW_CLASS} style={colHeaderStyle}>
          {LIST_COLUMNS.map((col) => {
            const sortKey = (PLAN_SORT_KEYS as readonly string[]).includes(col.key) ? col.key as PlanSortKey : null;
            return (
              <div key={col.key} className={CELL_CLASS[col.key]} role="columnheader" aria-sort={headerAriaSort(sort, sortKey)}>
                {col.labelKey
                  ? <SortableHeaderLabel label={t(`plans.${col.labelKey}`)} sortKey={sortKey} sort={sort} onSort={toggleSort} />
                  : null}
              </div>
            );
          })}
        </div>}

        {/* Inline create */}
        {renderInlineNewRow()}

        {viewMode === 'cards' && (
          <SortableItems ids={plans.map((p) => p.id)} layout="grid" onReorder={handleReorder}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(320px, 1fr))', gap: 16, marginBottom: 16 }}>
            {plans.map((plan) => {
              const rows = [...plan.oneoff_benefits, ...plan.session_benefits, ...plan.periodical_benefits];
              return (
                <SortableItem key={plan.id} id={plan.id} enabled={reorderable} label={t('plans.drag_to_reorder')} style={{ display: 'flex', minWidth: 0 }}>
                {(dragHandle) => (
                <PlanCard
                  domId={planDomId(plan.id, 'cards')}
                  dragHandle={dragHandle}
                  active={editingId === plan.id}
                  // #4072: the plan being edited opens in the body below the
                  // grid, so its card does not show the same body twice.
                  expanded={expanded.has(plan.id) && editingId !== plan.id}
                  onToggle={() => toggleExpand(plan.id)}
                  onImageClick={() => setImageOf(plan)}
                  menuItems={planMenuItems(plan)}
                  plan={{
                    id: plan.id,
                    name: planName(plan),
                    lifecycle_status: plan.lifecycle_status,
                    statusLabel: t(`status.${plan.lifecycle_status}`),
                    enrollment_status: plan.enrollment_status,
                    enrollmentStatusLabel: t(`status.${plan.enrollment_status}`),
                    taxNote: plan.amount_incl_tax != null ? t('plans.tax_included_suffix') : null,
                    member_count: (plan as any).member_count,
                    priceText: plan.amount_incl_tax != null
                      ? `€${plan.amount_incl_tax.toFixed(2)}`
                      : plan.current_price != null ? `€${parseFloat(plan.current_price).toFixed(2)}` : '—',
                    periodText: plan.billing_policy
                      ? billingFrequencyText(plan.billing_policy.recurring_billing_interval, plan.billing_policy.recurring_billing_unit)
                      : null,
                    imageUrl: plan.image_url ?? null,
                    imageVersion: plan.modified_at ?? null,
                    benefits: planCardBenefits(rows, tFreq),
                  }}
                >
                  {renderPlanBody(plan, false, priceHistoryOpen.has(plan.id))}
                </PlanCard>
                )}
                </SortableItem>
              );
            })}
          </div>
          </SortableItems>
        )}

        <SortableItems ids={listedPlans.map((p) => p.id)} layout="list" onReorder={handleReorder}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {/* Cards view: the grid above lists the plans, and only the plan being
              edited opens here, in the very same card body the List uses. */}
          {listedPlans.map((plan) => {
            const isEditing = editingId === plan.id;
            const isExpanded = isEditing || expanded.has(plan.id);
            // #817 §1: collapsed by default — an id only lands in the set by clicking.
            const isPriceHistoryOpen = priceHistoryOpen.has(plan.id);
            // #3983: Name and Description in the staff member's language (`pickTextLocale()`).
            const shownName = planName(plan);
            const shownDescription = localizedText(rowTextValues(plan, 'description'), locale);
            const descText = shownDescription
              ? shownDescription.length > 60 ? shownDescription.slice(0, 60) + '…' : shownDescription
              : '—';

            const menuItems = planMenuItems(plan);

            return (
              <SortableItem key={plan.id} id={plan.id} enabled={reorderable && viewMode === 'list'} label={t('plans.drag_to_reorder')} style={cardStyle(false)}>
              {(dragHandle) => (
              <div id={planDomId(plan.id, 'list')}>
                {/* Row header */}
                <div className={LIST_GRID_ROW_CLASS} style={rowStyle} onClick={() => toggleExpand(plan.id)}>
                  <div className={CELL_CLASS.name} title={shownName} style={{ fontWeight: 600, fontSize: 15, minWidth: 0, overflow: 'hidden', display: 'flex', alignItems: 'center', gap: 10 }}>
                    {/* #3989: the dotted grip, left of the thumbnail. */}
                    {dragHandle}
                    {/* #2408: circular thumbnail left of the name; no image, no container. */}
                    {(plan.image_thumbnail_url ?? plan.image_url) && (
                      <span role="button" tabIndex={0} aria-label={plan.name} style={{ cursor: 'zoom-in', display: 'inline-flex', flexShrink: 0 }}
                        onClick={(e) => { e.stopPropagation(); setImageOf(plan); }}
                        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); setImageOf(plan); } }}>
                        <MemberAvatar name={plan.name} imageUrl={plan.image_thumbnail_url ?? plan.image_url ?? null} stamp={plan.modified_at} size={36} />
                      </span>
                    )}
                    <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{shownName}</span>
                  </div>
                  <div className={CELL_CLASS.description} style={{ fontSize: 13.5, color: 'var(--gd-text-muted, #888)', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {descText}
                  </div>
                  <div className={CELL_CLASS.center} style={{ fontSize: 13, color: 'var(--gd-text-muted, #888)', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={locationText(plan)}>
                    {locationText(plan)}
                  </div>
                  <div className={CELL_CLASS.created_by} style={{ fontSize: 13, color: 'var(--gd-text-muted, #888)', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {plan.created_by ?? '—'}
                  </div>
                  <div className={CELL_CLASS.created_at} style={{ fontSize: 13, color: 'var(--gd-text-muted, #888)' }}>
                    {fmtDate(plan.created_at, gymFmt)}
                  </div>
                  <div className={CELL_CLASS.status}>
                    <StatusBadge status={plan.lifecycle_status} label={t(`status.${plan.lifecycle_status}`)} />
                  </div>
                  <div className={CELL_CLASS.enrollment}>
                    <StatusBadge
                      status={plan.enrollment_status === 'public' ? 'active' : plan.enrollment_status === 'staff_only' ? 'paused' : 'inactive'}
                      label={t(`status.${plan.enrollment_status}`)}
                    />
                  </div>
                  <span className={CELL_CLASS.expand} style={{ fontSize: 13, color: 'var(--gd-text-muted, #aaa)', display: 'inline-block', transform: isExpanded ? 'rotate(180deg)' : 'none', transition: 'transform 0.15s' }}>▾</span>
                  <div className={CELL_CLASS.actions} onClick={(e) => e.stopPropagation()}>
                    <ContextMenu items={menuItems} ariaLabel={`Actions for ${plan.name}`} />
                  </div>
                </div>

                {/* #1460: Assign Plan to Member(s), inline in the plan's own card. */}
                {assigningPlan?.id === plan.id && (
                  <AssignPlanToMembersEditor
                    plan={plan}
                    onCancel={() => setAssigningPlan(null)}
                    onAssigned={() => {
                      setAssigningPlan(null);
                      toast(t('plans.assign_success'), 'success');
                      load();
                    }}
                  />
                )}

                {/* #816: expanding a Membership Plan reads it — the complete
                    plan, in PLAN_SECTION_ORDER's order, with no control that
                    writes. `⋮ → Edit` is the single entry point into the General
                    form *and* into the section-level editors, which is why every
                    section's `Edit` button is rendered only while `isEditing`. */}
                {isExpanded && renderPlanBody(plan, isEditing, isPriceHistoryOpen)}
              </div>
              )}
              </SortableItem>
            );
          })}
        </div>
        </SortableItems>
        </div>
        </div>
      )}

      {/* Confirm delete */}
      <ConfirmDialog
        open={deleting !== null}
        message={t('plans.confirm_delete')}
        confirmLabel={t('plans.delete')}
        cancelLabel={t('plans.cancel')}
        onConfirm={handleDelete}
        onCancel={() => setDeleting(null)}
      />

      {/* #547: pushing the plan's current price onto its Assigned Plans is
          confirmed explicitly — it changes what existing members pay. */}
      <ConfirmDialog
        open={applyPricingFor !== null}
        message={t('plans.confirm_apply_price', {
          name: applyPricingFor?.name ?? '',
          price: applyPricingFor?.amount_incl_tax != null ? applyPricingFor.amount_incl_tax.toFixed(2) : '',
        })}
        confirmLabel={t('plans.confirm_apply_price_yes')}
        cancelLabel={t('plans.cancel')}
        busy={applyingPricing}
        onConfirm={handleApplyPricing}
        onCancel={() => setApplyPricingFor(null)}
      />

      {/* #4606: Save stopped after another section was already written. */}
      <SaveFailedDialog
        open={saveFailed !== null}
        detail={saveFailed ?? ''}
        onRefresh={() => { void refreshAfterFailedSave(); }}
      />

      {/* #3983: every language of a Plan's Name or Description, from the create and
          edit forms (the expanded card stays read-only and shows the staff
          member's language, #816). */}
      <FieldTranslationsModal
        open={langModal !== null}
        title={langModal ? t('plans.translations_title', { field: textFieldLabel(langModal.field) }) : ''}
        locales={langLocales}
        values={langModal
          ? langModal.target === 'edit' ? textValues(editForm, langModal.field)
            : (inlineNew ? textValues(inlineNew, langModal.field) : {})
          : {}}
        multiline={langModal?.field === 'description'}
        saveLabel={t('plans.save')}
        cancelLabel={t('plans.cancel')}
        closeLabel={t('plans.translations_close')}
        emptyLabel="—"
        onClose={() => setLangModal(null)}
        onSave={(vals) => {
          if (langModal?.target === 'edit') setEditForm((f) => ({ ...f, ...applyTextValues(f, langModal.field, vals) }));
          else if (langModal?.target === 'new') setInlineNew((n) => n && { ...n, ...applyTextValues(n, langModal.field, vals) });
          setLangModal(null);
        }}
      />


      <PlanImageModal
        target={imageOf ? { name: imageOf.name, imageUrl: imageOf.image_url ?? null, version: imageOf.modified_at } : null}
        plan={imageOf}
        onClose={() => setImageOf(null)}
      />
    </div>
  );
}

// ─── Sub-components ───────────────────────────────────────────────────────────

// Divider above the shared section header (#963): the hairline and the spacing
// that separate one plan section from the next stay here, while the header row
// itself — title first, its contextual actions immediately after it — is the one
// `CardSectionHeader` the Promotion card renders too.
function SectionHeader({ title, action }: { title: string; action?: React.ReactNode }) {
  return (
    <div style={subSectionSt}>
      <CardSectionHeader title={title} actions={action} />
    </div>
  );
}

/**
 * #817 §1 / #881 — a collapsible card. The whole header is the control (a real
 * `<button>` carrying `aria-expanded`, the treatment #632 established for the
 * Theme Colors groups), so the label, the chevron and the keyboard focus target
 * are one thing rather than three, and the body is rendered only while open.
 *
 * #881 makes it a *card* rather than a section divider: Price History now lives
 * inside PRICING, and a `subSectionSt` rule there would have read as the start
 * of a new plan section. It borrows the plan card's own themed border and radius
 * (`cardSurfaceStyle`) instead of declaring a second card look.
 *
 * It is deliberately separate from `SectionHeader`'s `action` slot: an action is
 * a second control *beside* a static label, and mixing the two would make the
 * label both a button and not a button depending on a prop.
 */
function CollapsibleCard({ title, open, onToggle, children }: {
  title: string;
  open: boolean;
  onToggle: () => void;
  children: React.ReactNode;
}) {
  return (
    <div style={nestedCardSt}>
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        style={{
          display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8,
          width: '100%', padding: '10px 12px', background: 'none', border: 'none', cursor: 'pointer',
          textAlign: 'left', fontFamily: 'inherit',
        }}
      >
        <span style={sectionLabelSt}>{title}</span>
        <span
          aria-hidden="true"
          style={{
            fontSize: 13, color: 'var(--gd-text-muted, #aaa)', display: 'inline-block',
            transform: open ? 'rotate(180deg)' : 'none', transition: 'transform 0.15s',
          }}
        >
          ▾
        </span>
      </button>
      {open && (
        <div style={{ padding: '8px 12px 10px', borderTop: '1px solid var(--gd-card-border, #eee)' }}>
          {children}
        </div>
      )}
    </div>
  );
}

function DetailRow({ label, value, description }: { label: string; value: React.ReactNode; description?: string }) {
  return (
    <div>
      <div style={detailRowStyle}>
        {label && <span style={labelStyle}>{label}</span>}
        <span style={valueStyle}>{value}</span>
      </div>
      {description && <div style={{ ...fieldDescStyle, marginLeft: 208 }}>{description}</div>}
    </div>
  );
}

// ─── Styles ───────────────────────────────────────────────────────────────────

// Card border/radius match Promotions' cardSt; the highlighted variant is reserved
// for the not-yet-saved "new plan" row, mirroring Promotions' "new" row treatment
// (existing rows keep a plain border while being edited).
const cardStyle = (highlighted: boolean): React.CSSProperties => ({
  ...cardSurfaceStyle,
  ...(highlighted ? { border: '1px solid var(--gd-primary-btn, #6c63ff)' } : {}),
  overflow: 'hidden',
});

const rowStyle: React.CSSProperties = {
  display: 'grid', gridTemplateColumns: LIST_GRID_COLUMNS,
  alignItems: 'center', gap: LIST_COLUMN_GAP, padding: `12px ${ROW_PADDING_X}px`,
  cursor: 'pointer', userSelect: 'none',
};

/** #3744: the Billing Events / Assigned Plans header band (#3697), on this list's grid. */
const colHeaderStyle: React.CSSProperties = {
  ...sortableHeaderBandStyle,
  display: 'grid', gridTemplateColumns: LIST_GRID_COLUMNS,
  alignItems: 'center', padding: `6px ${ROW_PADDING_X}px`, gap: LIST_COLUMN_GAP,
};

const detailRowStyle: React.CSSProperties = {
  display: 'flex', gap: 12, padding: '4px 0', fontSize: 13.5,
};

const labelStyle: React.CSSProperties = {
  width: 200, flexShrink: 0, color: 'var(--gd-text-muted, #888)',
};

const valueStyle: React.CSSProperties = {
  color: 'var(--gd-color-body, #222)', flex: 1,
};

// "Benefit"-style rows (Session / One-off / Period Benefits, Price History): name left, muted value trailing —
// mirrors Training Plan Templates' workout/exercise row layout (TrainingPlanTree.tsx BlockRow).
const benefitRowStyle: React.CSSProperties = {
  display: 'flex', alignItems: 'center', gap: 8, padding: '6px 0',
  borderBottom: '1px solid var(--gd-card-border, #f4f4f6)',
};

const benefitNameStyle: React.CSSProperties = {
  fontWeight: 600, fontSize: 14, color: 'var(--gd-color-body, #222)', flex: 1, minWidth: 0,
  overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
};

const benefitValueStyle: React.CSSProperties = {
  fontSize: 12.5, color: 'var(--gd-text-muted, #888)', flexShrink: 0,
};

const inlineLabelStyle: React.CSSProperties = {
  display: 'block', fontSize: 12, fontWeight: 600, color: 'var(--gd-text-muted, #888)', marginBottom: 4,
  textTransform: 'uppercase', letterSpacing: '0.04em',
};

// Section divider + label, matching Promotions' subSectionSt / sectionLabelSt.
const subSectionSt: React.CSSProperties = { paddingTop: 16, marginTop: 16, borderTop: '1px solid var(--gd-card-border, #eee)' };
// #963: the same heading `CardSectionHeader` renders, so the collapsible Price
// History card inside PRICING and the section headers above it cannot drift.
const sectionLabelSt: React.CSSProperties = cardSectionTitleStyle;
const hintSt: React.CSSProperties = { color: 'var(--gd-text-muted, #aaa)', fontSize: 13, margin: 0 };

// #881: a card nested inside a section (Price History inside PRICING). It reuses
// the plan card's own themed border, radius and background rather than declaring
// a second card look, so one theme change still moves both.
const nestedCardSt: React.CSSProperties = { ...cardSurfaceStyle, margin: '10px 0 4px', overflow: 'hidden' };

const fieldDescStyle: React.CSSProperties = {
  fontSize: 12, color: 'var(--gd-text-muted, #888)', marginTop: 2, marginBottom: 6,
};

const inlineInputStyle: React.CSSProperties = {
  ...inputControlColors,
  width: '100%', padding: '8px 10px',
  fontSize: 14, boxSizing: 'border-box',
};

const inlineSelectStyle: React.CSSProperties = {
  ...inputControlColors,
  width: '100%', padding: '8px 10px',
  fontSize: 14, boxSizing: 'border-box',
};

const dangerLinkBtn: React.CSSProperties = {
  background: 'none', border: 'none', cursor: 'pointer', fontSize: 12, color: 'var(--gd-status-error, #c0392b)', padding: '0 2px',
};
