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
import { btnStyle, btnSmall, cardSurfaceStyle, readOnlyStyle } from '@/components/ui';
import { SectionEditButton } from '@/components/SectionEditButton';
import { CardSectionHeader, cardSectionTitleStyle } from '@/components/CardSectionHeader';
import {
  LIST_GRID_ROW_CLASS, LIST_MIN_WIDTH_CLASS, type ListGridColumn,
  listCellClasses, listScrollerClass,
} from '@/components/listChrome';
import { AssignPlanToMembersEditor } from './AssignPlanToMembersEditor';
import { PlanDetailModal } from './PlanDetailModal';
import { PlanImageDetails } from './PlanImageDetails';
import { ProfessionalServiceImageModal } from '@/components/professionalServices/ProfessionalServiceImageModal';
import { MemberAvatar } from '@/components/MemberAvatar';
import { PlanCard } from './PlanCard';
import { SortableItems, SortableItem } from '@/components/SortableItems';
import { FieldTranslationsModal, GlobeButton } from '@/components/exercises/FieldTranslationsModal';
import { localeLabel } from '@/lib/localeLabels';
import {
  MULTILINGUAL_LOCALES, applyTextValues, localizedText, pickTextLocale, rowTextValues, setTextValue,
  textValues, toMultilingualTexts, toTranslationsPayload,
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
  saveBenefitSection,
} from '@/components/ProductBenefits';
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
  planTimelineCycleNoteKey,
  planTimelineRowCycle,
  planTimelineRowTone,
  toPlanGeneralFormValues,
  toPlanGeneralUpdatePayload,
} from './planProfile';
import { ApplyPriceResult, applyPriceRefusedList } from './applyPriceResult';
import { formActionsRowStyle, formErrorStyle, inlineActionsRowStyle, secondaryBtnSmall } from '@/components/formChrome';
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

type InlineNew = MultilingualTexts & {
  name: string;
  description: string;
  lifecycle_status: Plan['lifecycle_status'];
  enrollment_status: Plan['enrollment_status'];
  member_limit: Plan['member_limit'];
  tax_rate_id: string;
  /** #3884: the location type and, for a physical plan, its center applicability. */
  location: PlanCreationLocationForm;
  saving: boolean;
  error: string | null;
};

function emptyInlineNew(): InlineNew {
  return {
    ...toMultilingualTexts('', '', null), lifecycle_status: 'draft', enrollment_status: 'staff_only', member_limit: '1',
    tax_rate_id: '', location: emptyPlanCreationLocation(), saving: false, error: null,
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

  // #3983: Name and Description are multilingual. The main control edits the
  // language `pickTextLocale()` chose when the form opened (the staff member's,
  // else English, else the first with text); the globe opens every language.
  const [editTextLocale, setEditTextLocale] = useState<Record<MultilingualField, MultilingualLocale>>({ name: 'en', description: 'en' });
  const [newTextLocale, setNewTextLocale] = useState<Record<MultilingualField, MultilingualLocale>>({ name: 'en', description: 'en' });
  const [langModal, setLangModal] = useState<{ field: MultilingualField; target: 'edit' | 'new' } | null>(null);
  const langLocales = MULTILINGUAL_LOCALES.map((c) => ({ code: c, label: localeLabel(c, (key) => t(key as any)) }));
  const textFieldLabel = (f: MultilingualField) => t(f === 'name' ? 'plans.col_name' : 'plans.col_description');
  const planName = (plan: Plan) => localizedText(rowTextValues(plan, 'name'), locale) || plan.name;
  const textLocalesFor = (texts: MultilingualTexts): Record<MultilingualField, MultilingualLocale> => ({
    name: pickTextLocale(textValues(texts, 'name'), locale),
    description: pickTextLocale(textValues(texts, 'description'), locale),
  });

  // Confirm delete
  const [deleting, setDeleting] = useState<Plan | null>(null);

  // Assign Plan to Member(s) (#376)
  const [assigningPlan, setAssigningPlan] = useState<Plan | null>(null);

  // Details modal (#512)
  const [detailFor, setDetailFor] = useState<Plan | null>(null);
  // #2408: the plan image viewer (full image + description, pricing, billing, products).
  const [imageOf, setImageOf] = useState<Plan | null>(null);

  // Pricing sub-form (inline, per plan) — price is always VAT-inclusive (#547)
  const [pricingForm, setPricingForm] = useState({ price: '', tax_rate_id: '', membership_fee_scope: 'per_family' });
  // #3641 — one error line under the Pricing fields, replaced on every Save, never a stack of toasts.
  const [pricingError, setPricingError] = useState<string | null>(null);
  const [pricingForPlanId, setPricingForPlanId] = useState<number | null>(null);
  const [pricingSaving, setPricingSaving] = useState(false);
  const [applyPricingFor, setApplyPricingFor] = useState<Plan | null>(null);
  const [applyingPricing, setApplyingPricing] = useState(false);

  // Centers sub-form (inline, per plan)
  const [centersForPlanId, setCentersForPlanId] = useState<number | null>(null);
  const [centerAccessMode, setCenterAccessMode] = useState<'specific_centers' | 'all_centers' | 'member_default_center' | 'online'>('specific_centers');
  const [allCenters, setAllCenters] = useState<Center[]>([]);
  const [selectedCenterIds, setSelectedCenterIds] = useState<number[]>([]);

  // Charge benefits
  const [products, setProducts] = useState<Product[]>([]);

  // Billing & Duration (#635 §7, stage 13) — the Plan's only billing section,
  // edited independently: the four durations plus the cadence and Auto-renew
  // that used to live in a second "Billing Policy" section of their own.
  const [durationEditForPlanId, setDurationEditForPlanId] = useState<number | null>(null);
  const [durationForm, setDurationForm] = useState<DurationForm>(EMPTY_DURATION_FORM);
  const [durationSaving, setDurationSaving] = useState(false);

  // Session / One-off / Period Benefits (#635 §3–§5). Exactly one section of
  // one plan is editable at a time, which is what keeps a single draft
  // unambiguous — same rule Promotions adopted in #627.
  const [benefitEditFor, setBenefitEditFor] = useState<{ planId: number; section: BenefitSection } | null>(null);
  const [benefitDraft, setBenefitDraft] = useState<ProductBenefitRow[]>([]);
  const [benefitSaving, setBenefitSaving] = useState(false);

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
  function openInlineEdit(plan: Plan) {
    const fromCards = viewMode !== 'list';
    if (fromCards) setViewMode('list');
    closeSectionForms();
    setEditingId(plan.id);
    setExpanded((prev) => new Set(prev).add(plan.id));
    setEditForm(toPlanGeneralFormValues(plan));
    setEditTextLocale(textLocalesFor(toPlanGeneralFormValues(plan)));
    setEditError(null);
    if (fromCards) {
      setTimeout(() => {
        document.getElementById(`plan-row-${plan.id}`)?.scrollIntoView({ block: 'start', behavior: 'smooth' });
      }, 50);
    }
  }

  // The section-level editors are only reachable from Edit mode, so leaving it
  // closes any one of them that is still open with a half-typed draft.
  function closeSectionForms() {
    setPricingForPlanId(null);
    setPricingForm({ price: '', tax_rate_id: '', membership_fee_scope: 'per_family' });
    setPricingError(null);
    setCentersForPlanId(null);
    setDurationEditForPlanId(null);
    setBenefitEditFor(null);
    setBenefitDraft([]);
  }

  function cancelEdit() {
    setEditingId(null);
    setEditError(null);
    closeSectionForms();
  }

  async function handleInlineSave(plan: Plan) {
    if (!isPlanGeneralFormValid(editForm)) { setEditError(t('plans.error_required')); return; }
    setEditSaving(true); setEditError(null);
    try {
      await apiFetch(`/membership-plans/${plan.id}`, {
        method: 'PUT',
        body: JSON.stringify(toPlanGeneralUpdatePayload(editForm)),
      });
      setEditingId(null);
      closeSectionForms();
      load();
    } catch (err: any) {
      // #4033: an activation refused for its Products is a red toast naming them.
      const blocked = inactiveProductsMessage(err, 'membership_plan', tDeps);
      if (blocked) toast(blocked, 'error');
      setEditError(blocked ?? err.message ?? t('plans.error_generic'));
    } finally {
      setEditSaving(false);
    }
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
    setNewTextLocale(textLocalesFor(fresh));
    setTimeout(() => newNameRef.current?.focus(), 50);
  }

  function cancelInlineNew() {
    setInlineNew(null);
  }

  async function saveInlineNew() {
    if (!inlineNew) return;
    if (!inlineNew.name.trim()) { setInlineNew({ ...inlineNew, error: t('plans.error_required') }); return; }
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
          lifecycle_status: inlineNew.lifecycle_status,
          enrollment_status: inlineNew.enrollment_status,
          member_limit: inlineNew.member_limit,
          tax_rate_id: taxRateValue(inlineNew.tax_rate_id) !== '' ? parseInt(taxRateValue(inlineNew.tax_rate_id), 10) : null,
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

  // ─── Pricing sub-form (#547) ────────────────────────────────────────────────
  // One editable price per plan, always VAT-inclusive. Saving supersedes the
  // current price, which moves to the price history below — nothing here ever
  // rewrites a price that was already in force.

  function openPricing(plan: Plan) {
    setPricingForPlanId(plan.id);
    setPricingForm({
      price: initialPlanPriceInput(plan.current_price),
      tax_rate_id: plan.tax_rate_id != null ? String(plan.tax_rate_id) : '',
      membership_fee_scope: toMembershipFeeScope(plan.membership_fee_scope),
    });
    setPricingError(null);
  }

  function closePricingForm() {
    setPricingForPlanId(null);
    setPricingForm({ price: '', tax_rate_id: '', membership_fee_scope: 'per_family' });
    setPricingError(null);
  }

  async function handleSavePricing(planId: number) {
    const parsed = parsePlanPriceInput(pricingForm.price);
    if (!parsed.ok) {
      setPricingError(t(`plans.${parsed.errorKey}`));
      return;
    }
    const price = parsed.price;
    setPricingError(null);
    setPricingSaving(true);
    try {
      await apiFetch(`/membership-plans/${planId}/pricing`, {
        method: 'PUT',
        body: JSON.stringify({
          price,
          tax_rate_id: taxRateValue(pricingForm.tax_rate_id) !== '' ? parseInt(taxRateValue(pricingForm.tax_rate_id), 10) : null,
          membership_fee_scope: toMembershipFeeScope(pricingForm.membership_fee_scope),
        }),
      });
      closePricingForm();
      toast(t('plans.pricing_saved'), 'success');
      load();
    } catch (err: any) {
      setPricingError(err.message ?? t('plans.error_generic'));
    } finally {
      setPricingSaving(false);
    }
  }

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

  // ─── Centers sub-form ───────────────────────────────────────────────────────

  async function openCenters(plan: Plan) {
    if (allCenters.length === 0) {
      const data = await apiFetch<Center[]>('/centers').catch(() => []);
      setAllCenters(data);
    }
    setCentersForPlanId(plan.id);
    setSelectedCenterIds((plan.centers ?? []).map((c) => c.id));
    setCenterAccessMode(plan.center_access_mode ?? 'specific_centers');
  }

  async function handleSaveCenters() {
    if (centersForPlanId == null) return;
    const editedPlan = plans.find((p) => p.id === centersForPlanId);
    // #3884: Specific centers with none checked is not saved.
    if (editedPlan && centersEditBlocked(editedPlan, centerAccessMode, selectedCenterIds)) return;
    try {
      await apiFetch(`/membership-plans/${centersForPlanId}/centers`, {
        method: 'PUT',
        body: JSON.stringify({
          center_access_mode: centerAccessMode,
          ...(centerAccessMode === 'specific_centers' ? { center_ids: selectedCenterIds } : {}),
        }),
      });
      setCentersForPlanId(null);
      load();
    } catch (err: any) {
      toast(err.message ?? t('plans.error_generic'));
    }
  }

  // ─── Billing & Duration (#635 §7) ───────────────────────────────────────────

  function openDurationEdit(plan: Plan) {
    const bp = plan.billing_policy;
    setDurationForm({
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
    });
    setDurationEditForPlanId(plan.id);
  }

  function cancelDurationEdit() {
    setDurationEditForPlanId(null);
  }

  async function saveDurationEdit(planId: number) {
    setDurationSaving(true);
    try {
      // An emptied field is sent as null, restoring "not configured" rather
      // than writing a 0 the admin never typed.
      const body: Record<string, number | null> = {};
      for (const field of DURATION_FIELDS) {
        const raw = durationForm[field].trim();
        body[field] = raw === '' ? null : parseInt(raw, 10);
      }
      await apiFetch(`/membership-plans/${planId}`, { method: 'PUT', body: JSON.stringify(body) });
      // The cadence and Auto-renew are the same section to the user but a
      // different resource to the API (`billing_policies`), so the section's
      // Save writes both. The durations go first: they are what the section is
      // about, and a rejected one must not leave a changed cadence behind.
      await apiFetch(`/membership-plans/${planId}/billing-policy`, {
        method: 'PUT',
        // #820: still the `(interval, unit)` pair the API and every assignment
        // snapshot use — the single dropdown only decides which of the two
        // pairs it is.
        body: JSON.stringify(planBillingPolicyBody(durationForm.billing_frequency, durationForm.auto_renew)),
      });
      setDurationEditForPlanId(null);
      load();
    } catch (err: any) {
      toast(err.message ?? t('plans.error_generic'));
    } finally {
      setDurationSaving(false);
    }
  }

  // ─── Session / One-off / Period Benefits (#635 §3–§5) ───────────────────────

  function openBenefitEdit(plan: Plan, section: BenefitSection) {
    setBenefitDraft(savedBenefits(plan, section).map((b) => ({ ...b })));
    setBenefitEditFor({ planId: plan.id, section });
  }

  function cancelBenefitEdit() {
    setBenefitEditFor(null);
    setBenefitDraft([]);
  }

  function isEditingBenefit(planId: number, section: BenefitSection) {
    return benefitEditFor?.planId === planId && benefitEditFor.section === section;
  }

  async function saveBenefitEdit(planId: number, endpoint: string) {
    // #896 §6: an action that asks for a value must carry one. The API refuses
    // the same shape (`benefitConfigError()`); catching it here is what lets
    // the message name the item instead of the field.
    setBenefitSaving(true);
    try {
      const result = await saveBenefitSection({
        save: async (items) => {
          await apiFetch(`/membership-plans/${planId}/${endpoint}`, {
            method: 'PUT',
            body: JSON.stringify({ items }),
          });
        },
      }, benefitDraft);
      if (!result.ok) {
        toast(t('plans.benefit_value_required', { item: result.row.product_name }));
        return;
      }
      setBenefitEditFor(null);
      setBenefitDraft([]);
      load();
    } catch (err: any) {
      toast(err.message ?? t('plans.error_generic'));
    } finally {
      setBenefitSaving(false);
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

  // #1131 — a section-level editor's Save/Cancel pair, rendered at the bottom of
  // that editor, after all of its fields and help text, left-aligned like the
  // card's other inline editors (#1028). The section's `Edit` button stays in
  // its header beside the title (#963); only the form actions live down here.
  // Buttons, handlers, saving state and labels are unchanged (PRICING says
  // `Save`, every other section `Save changes`).
  function sectionSaveActions({ onCancel, onSave, saving, saveLabel }: {
    onCancel: () => void;
    onSave: () => void;
    saving?: boolean;
    saveLabel: string;
  }) {
    return (
      <div style={{ ...inlineActionsRowStyle, marginTop: 12 }}>
        <button onClick={onCancel} style={btnSmall('#888')}>{t('plans.cancel')}</button>
        <button onClick={onSave} disabled={saving} style={btnSmall()}>
          {saving ? t('plans.saving') : saveLabel}
        </button>
      </div>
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
              <label style={inlineLabelStyle}>{t('plans.label_lifecycle_status')}</label>
              {/* #4016: the same Status toggle the expanded card carries, never a dropdown. */}
              <div>
                <StatusToggle
                  tone="theme"
                  ariaLabel={t('plans.label_lifecycle_status')}
                  options={LIFECYCLE_STATUSES.map((s) => ({ value: s, label: t(`status.${s}`) }))}
                  value={inlineNew.lifecycle_status}
                  onChange={(next) => setInlineNew({ ...inlineNew, lifecycle_status: next as Plan['lifecycle_status'] })}
                />
              </div>
            </div>
            <div>
              <label style={inlineLabelStyle}>{t('plans.label_enrollment_status')}</label>
              <select
                value={inlineNew.enrollment_status}
                onChange={(e) => setInlineNew({ ...inlineNew, enrollment_status: e.target.value as Plan['enrollment_status'] })}
                style={inlineSelectStyle}
              >
                {ENROLLMENT_STATUSES.map((s) => <option key={s} value={s}>{t(`status.${s}`)}</option>)}
              </select>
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
            <div>
              <label style={inlineLabelStyle}>{t('plans.label_tax_rate')}</label>
              <select
                value={taxRateValue(inlineNew.tax_rate_id)}
                onChange={(e) => setInlineNew({ ...inlineNew, tax_rate_id: e.target.value })}
                style={inlineSelectStyle}
              >
                {taxRateOptions(taxRateValue(inlineNew.tax_rate_id)).map((tr) => (
                  <option key={tr.id} value={tr.id}>{tr.name} ({parseFloat(tr.rate_percent)}%)</option>
                ))}
              </select>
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
          {inlineNew.error && <p style={{ color: '#c0392b', fontSize: 13, margin: '0 0 8px' }}>{inlineNew.error}</p>}
          <div style={inlineActionsRowStyle}>
            <button onClick={cancelInlineNew} style={btnSmall('#888')}>{t('plans.cancel')}</button>
            <button onClick={saveInlineNew} disabled={inlineNew.saving} style={btnSmall()}>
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
        { kind: 'details' as const, label: t('plans.details'), onClick: () => setDetailFor(plan) },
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
          <button onClick={openInlineNew} title={readOnlyTitle} style={readOnlyStyle(btnStyle(), !canWrite)} disabled={!canWrite || inlineNew !== null}>{t('plans.add')}</button>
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
        <p style={{ color: '#888' }}>{t('plans.loading')}</p>
      ) : plans.length === 0 && !inlineNew ? (
        <>
          {renderInlineNewRow()}
          <p style={{ color: '#888' }}>{nameFilter || statusFilter || locationFilter ? t('plans.no_matches') : t('plans.empty')}</p>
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
                  dragHandle={dragHandle}
                  active={editingId === plan.id}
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
                    benefits: rows.map((r) => ({
                      key: `${r.product_id}`,
                      label: r.quantity > 1 ? `${r.quantity} × ${r.product_name}` : r.product_name,
                    })),
                  }}
                />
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
              <div id={`plan-row-${plan.id}`}>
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
                  <div className={CELL_CLASS.description} style={{ fontSize: 13.5, color: '#888', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {descText}
                  </div>
                  <div className={CELL_CLASS.center} style={{ fontSize: 13, color: '#888', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={locationText(plan)}>
                    {locationText(plan)}
                  </div>
                  <div className={CELL_CLASS.created_by} style={{ fontSize: 13, color: '#888', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {plan.created_by ?? '—'}
                  </div>
                  <div className={CELL_CLASS.created_at} style={{ fontSize: 13, color: '#888' }}>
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
                  <span className={CELL_CLASS.expand} style={{ fontSize: 13, color: '#aaa', display: 'inline-block', transform: isExpanded ? 'rotate(180deg)' : 'none', transition: 'transform 0.15s' }}>▾</span>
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
                {isExpanded && (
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
                      action={isEditing && pricingForPlanId !== plan.id ? (
                        <>
                          <SectionEditButton
                            label={t('plans.edit_pricing')}
                            onClick={() => openPricing(plan)}
                            disabled={!canWrite}
                            title={readOnlyTitle}
                          />
                          {/* #963: a PRICING action, so it belongs beside
                              PRICING's own title rather than at the far right
                              under the values. Pushing the price onto the plan's
                              Assigned Plans changes what existing members pay —
                              a write, so it stays inside Edit mode (#816). */}
                          {plan.current_price != null && (
                            <button
                              onClick={() => setApplyPricingFor(plan)}
                              disabled={!canWrite}
                              title={readOnlyTitle}
                              style={readOnlyStyle(btnSmall(), !canWrite)}
                            >
                              {t('plans.apply_price_to_assigned')}
                            </button>
                          )}
                        </>
                      ) : null}
                    />
                    {isEditing && pricingForPlanId === plan.id ? (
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
                        {/* #1131: the actions close the editor, after all its content. */}
                        {sectionSaveActions({
                          onCancel: closePricingForm,
                          onSave: () => handleSavePricing(plan.id),
                          saving: pricingSaving,
                          saveLabel: t('plans.save'),
                        })}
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
                        with its own Save/Cancel (§10) behind `⋮ → Edit`. */}
                    <SectionHeader
                      title={t('plans.section_billing_duration')}
                      action={isEditing && durationEditForPlanId !== plan.id ? (
                        <SectionEditButton
                          label={t('plans.edit')}
                          onClick={() => openDurationEdit(plan)}
                          disabled={!canWrite}
                          title={readOnlyTitle}
                        />
                      ) : null}
                    />
                    {isEditing && durationEditForPlanId === plan.id ? (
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
                          <label htmlFor={`plan-${plan.id}-billing-frequency`} style={{ width: 160, flexShrink: 0, fontSize: 13, color: '#555' }}>{t('plans.label_billing_frequency')}</label>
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
                          <div style={{ ...fieldDescStyle, marginLeft: 168, marginTop: -6, marginBottom: 10, color: '#8a6d1f' }}>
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
                        {sectionSaveActions({
                          onCancel: cancelDurationEdit,
                          onSave: () => saveDurationEdit(plan.id),
                          saving: durationSaving,
                          saveLabel: t('plans.save'),
                        })}
                      </div>
                    ) : (
                      <>
                        {/* #879: the same compact `Label: Value` summary the
                            Promotion card shows, from the same component — the
                            two-column DetailRow list is gone, and with it the
                            two long explanatory sentences (§5/§6), which belong
                            to the editor this section's Edit button opens. What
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
                        three Product-keyed sections a Promotion has, each with
                        its own independent Save/Cancel (§10) and no modal (§15).
                        #816 §6–§8: the Plan keeps these names — never the
                        Promotion's, which #815 renamed. */}
                    {BENEFIT_SECTIONS.map(({ section, endpoint, titleKey, emptyKey, addKey, showFrequency, frequencyColumn }) => (
                      <div key={section}>
                        <SectionHeader
                          title={t(`plans.${titleKey}`)}
                          action={isEditing && !isEditingBenefit(plan.id, section) ? (
                            <SectionEditButton
                              label={t('plans.edit')}
                              onClick={() => openBenefitEdit(plan, section)}
                              disabled={!canWrite}
                              title={readOnlyTitle}
                            />
                          ) : null}
                        />
                        {isEditing && isEditingBenefit(plan.id, section) ? (
                          <div style={{ margin: '6px 0 10px' }}>
                            <p style={{ ...hintSt, marginTop: 0 }}>
                              {t(plan.center_access_mode === 'online'
                                ? 'plans.products_location_online_hint'
                                : 'plans.products_location_physical_hint')}
                            </p>
                            <ProductBenefitEditor
                              t={(key, values) => t(`plans.${key}` as any, values as any)}
                              addKey={addKey}
                              draft={benefitDraft}
                              setDraft={setBenefitDraft}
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
                            {sectionSaveActions({
                              onCancel: cancelBenefitEdit,
                              onSave: () => saveBenefitEdit(plan.id, endpoint),
                              saving: benefitSaving,
                              saveLabel: t('plans.save'),
                            })}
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
                    <SectionHeader
                      title={t('plans.section_centers')}
                      action={!isOnlinePlan(plan) && isEditing && centersForPlanId !== plan.id ? (
                        <SectionEditButton
                          label={t('plans.edit')}
                          onClick={() => openCenters(plan)}
                          disabled={!canWrite}
                          title={readOnlyTitle}
                        />
                      ) : null}
                    />
                    {isEditing && centersForPlanId === plan.id ? (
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
                        {sectionSaveActions({
                          onCancel: () => setCentersForPlanId(null),
                          onSave: handleSaveCenters,
                          saveLabel: t('plans.save'),
                        })}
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
                          <p style={{ margin: '0 0 8px', fontSize: 12, color: '#666' }}>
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
                            period: row.endsOn ? String(row.period) : `${row.period}+`,
                            dates: row.endsOn
                              ? `${fmtTimelineDate(row.startsOn, gymFmt)} – ${fmtTimelineDate(row.endsOn, gymFmt)}`
                              : t('plans.timeline_dates_from', { date: fmtTimelineDate(row.startsOn, gymFmt) }),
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
                              <p style={{ margin: '8px 0 0', fontSize: 11, color: '#aaa', fontStyle: 'italic' }}>
                                {t('plans.timeline_disclaimer')}
                              </p>
                              <p style={{ margin: '4px 0 0', fontSize: 11, color: '#aaa', fontStyle: 'italic' }}>
                                {t('plans.timeline_duration_disclaimer')}
                              </p>
                              <p style={{ margin: '4px 0 0', fontSize: 11, color: '#aaa', fontStyle: 'italic' }}>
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
                    {isEditing && (
                      <div style={{ marginTop: 16 }}>
                        {editError && <p style={{ color: '#c0392b', fontSize: 13, margin: '0 0 8px' }}>{editError}</p>}
                        <div style={formActionsRowStyle}>
                          <button onClick={cancelEdit} style={btnSmall('#888')}>{t('plans.cancel')}</button>
                          <button onClick={() => handleInlineSave(plan)} disabled={editSaving} style={btnSmall()}>
                            {editSaving ? t('plans.saving') : t('plans.save_changes')}
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                )}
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

      {/* Details modal (#512) — read-only, independent from the row's expand/collapse state */}
      {detailFor && (
        <PlanDetailModal plan={detailFor} onClose={() => setDetailFor(null)} />
      )}

      <ProfessionalServiceImageModal
        target={imageOf ? { name: imageOf.name, imageUrl: imageOf.image_url, description: imageOf.description, version: imageOf.modified_at } : null}
        onClose={() => setImageOf(null)}
        closeLabel={t('plans.details_close')}
        noImageLabel={t('plans.image_none')}
        noDescriptionLabel={t('plans.viewer_no_description')}
      >
        {imageOf && <PlanImageDetails plan={imageOf} />}
      </ProfessionalServiceImageModal>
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
            fontSize: 13, color: '#aaa', display: 'inline-block',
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
  ...(highlighted ? { border: '1px solid #6c63ff' } : {}),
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
  width: 200, flexShrink: 0, color: '#888',
};

const valueStyle: React.CSSProperties = {
  color: '#222', flex: 1,
};

// "Benefit"-style rows (Session / One-off / Period Benefits, Price History): name left, muted value trailing —
// mirrors Training Plan Templates' workout/exercise row layout (TrainingPlanTree.tsx BlockRow).
const benefitRowStyle: React.CSSProperties = {
  display: 'flex', alignItems: 'center', gap: 8, padding: '6px 0',
  borderBottom: '1px solid var(--gd-card-border, #f4f4f6)',
};

const benefitNameStyle: React.CSSProperties = {
  fontWeight: 600, fontSize: 14, color: '#222', flex: 1, minWidth: 0,
  overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
};

const benefitValueStyle: React.CSSProperties = {
  fontSize: 12.5, color: '#888', flexShrink: 0,
};

const inlineLabelStyle: React.CSSProperties = {
  display: 'block', fontSize: 12, fontWeight: 600, color: '#888', marginBottom: 4,
  textTransform: 'uppercase', letterSpacing: '0.04em',
};

// Section divider + label, matching Promotions' subSectionSt / sectionLabelSt.
const subSectionSt: React.CSSProperties = { paddingTop: 16, marginTop: 16, borderTop: '1px solid var(--gd-card-border, #eee)' };
// #963: the same heading `CardSectionHeader` renders, so the collapsible Price
// History card inside PRICING and the section headers above it cannot drift.
const sectionLabelSt: React.CSSProperties = cardSectionTitleStyle;
const hintSt: React.CSSProperties = { color: '#aaa', fontSize: 13, margin: 0 };

// #881: a card nested inside a section (Price History inside PRICING). It reuses
// the plan card's own themed border, radius and background rather than declaring
// a second card look, so one theme change still moves both.
const nestedCardSt: React.CSSProperties = { ...cardSurfaceStyle, margin: '10px 0 4px', overflow: 'hidden' };

const fieldDescStyle: React.CSSProperties = {
  fontSize: 12, color: '#888', marginTop: 2, marginBottom: 6,
};

const inlineInputStyle: React.CSSProperties = {
  width: '100%', padding: '8px 10px', borderRadius: 6, border: '1px solid #ccc',
  fontSize: 14, boxSizing: 'border-box', background: '#fff',
};

const inlineSelectStyle: React.CSSProperties = {
  width: '100%', padding: '8px 10px', borderRadius: 6, border: '1px solid #ccc',
  fontSize: 14, boxSizing: 'border-box', background: '#fff',
};

const dangerLinkBtn: React.CSSProperties = {
  background: 'none', border: 'none', cursor: 'pointer', fontSize: 12, color: '#c0392b', padding: '0 2px',
};
