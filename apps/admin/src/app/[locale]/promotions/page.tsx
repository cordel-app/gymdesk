'use client';

import { inactiveProductsMessage } from '@/lib/inactiveProducts';
import { Fragment, useEffect, useRef, useState } from 'react';
import { useTranslations, useLocale } from 'next-intl';
import { useRouter } from 'next/navigation';
import { useApiClient } from '@/lib/apiClient';
import { useGym } from '@/context/GymContext';
import { useModuleAccess } from '@/lib/useModuleAccess';
import { useGymFormatSettings } from '@/lib/useGymFormatSettings';
import { formatGymAmount, formatGymDateOnly } from '@/lib/gymFormat';
import { useToast } from '@/components/Toast';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { StaffOnlyMandatoryConflictDialog } from '@/components/StaffOnlyMandatoryConflictDialog';
import { DefaultPromotionConflictDialog } from '@/components/DefaultPromotionConflictDialog';
import {
  defaultConflictsPath,
  defaultPromotionConflictsOf,
  keptDefaultPlanIds,
  type ConflictingDefaultPromotion,
} from '@/lib/defaultPromotionConflict';
import {
  PROMOTION_ENROLLMENT_STATUSES,
  promotionEnrollmentOrDefault,
  promotionEnrollmentBadgeStatus,
  staffOnlyMandatoryConflictsOf,
  type PromotionEnrollmentStatus,
  type StaffOnlyMandatoryConflict,
} from '@/lib/promotionEnrollment';
import { ContextMenu, ContextMenuItem } from '@/components/ContextMenu';
import { StatusBadge } from '@/components/StatusBadge';
import { StatusToggle } from '@/components/StatusToggle';
import { MemberImageField, MemberImagePreview, memberImagePreviewSrc } from '@/components/MemberImageField';
import { MemberAvatar } from '@/components/MemberAvatar';
import { StatusFilter } from '@/components/StatusFilter';
import { FilterBar, FilterField, filterControlStyle } from '@/components/FilterBar';
import { sortableHeaderBandStyle } from '@/components/SortableHeader';
import { SortableItems, SortableItem } from '@/components/SortableItems';
import { btnSmall, cardSurfaceStyle, primaryBtnSmall, primaryBtnStyle, readOnlyStyle } from '@/components/ui';
import { SectionEditButton } from '@/components/SectionEditButton';
import { CardSectionHeader } from '@/components/CardSectionHeader';
import { ExampleTimeline, ExampleTimelineTone } from '@/components/ExampleTimeline';
import { BillingDurationSummary, billingDurationItems } from '@/components/BillingDurationSummary';
import {
  BillingEventSimulation,
  BillingEventSimulationData,
} from '@/components/BillingEventSimulation';
import { BillingEventSimulationChart } from '@/components/BillingEventSimulationChart';
import {
  BenefitQuantityColumn,
  ProductBenefitEditor,
  ProductBenefitRow,
  ProductBenefitView,
  invalidBenefitValueRow,
  toBenefitItems,
} from '@/components/ProductBenefits';
import {
  LIST_GRID_ROW_CLASS, LIST_MIN_WIDTH_CLASS, type ListGridColumn,
  listCellClasses, listScrollerClass,
} from '@/components/listChrome';
import { PromotionDetailModal } from './PromotionDetailModal';
import { PromotionImageModal } from './PromotionImageModal';
import { mfDurationOptions } from './membershipFeeDuration';
import { isAllSelected, isIndeterminate, toggleSelectAll } from '@/lib/suitablePlansSelection';
import {
  DEFAULT_PROMOTION_TARGET,
  PROMOTION_TARGET_OPTIONS,
  PromotionTarget,
  promotionTargetOrDefault,
  targetsMembershipPlan,
} from '@/lib/promotionTargets';
import { inlineActionsRowStyle, inputControlColors } from '@/components/formChrome';
import { CardGrid, CardSquareImage } from '@/components/CardGrid';
import { ExerciseViewToggle, useExerciseViewMode } from '@/components/exercises/ExerciseViewToggle';

// ─── List columns ─────────────────────────────────────────────────────────────

/**
 * #1011 stage 3 — the row and the header band are laid out from one declaration
 * rather than restating widths at each other, exactly as the three grid lists of
 * stage 2 do (#637's shape).
 *
 * `mobile` says what each column is on a phone, in the one vocabulary
 * `listChrome` declares. The Promotion's name is the row's identity and its
 * lifecycle status is the one state worth seeing without tapping; the two dates,
 * the author and the description are read in the expanded card.
 */
interface ListColumn extends ListGridColumn {
  /** Header label, a key in the `promotions` namespace. Absent = no title. */
  labelKey?: string;
  /** Fixed track width in px — also the minimum for a flexible column. */
  width: number;
  /** Set on a flexible column: it becomes minmax(width, growfr). */
  grow?: number;
}

const LIST_COLUMNS: ListColumn[] = [
  // #4491: the dotted grip staff drag a Promotion by. The list is shown in the
  // order they set, so no header sorts it.
  { key: 'drag', width: 18, mobile: 'keep' },
  { key: 'name', labelKey: 'col_name', width: 140, grow: 2, mobile: 'name' },
  { key: 'description', labelKey: 'col_description', width: 160, grow: 3, mobile: 'secondary' },
  { key: 'created_by', labelKey: 'col_created_by', width: 120, mobile: 'secondary' },
  { key: 'created_at', labelKey: 'col_created_at', width: 90, mobile: 'secondary' },
  { key: 'starts', labelKey: 'col_starts', width: 90, mobile: 'secondary' },
  { key: 'ends', labelKey: 'col_ends', width: 90, mobile: 'secondary' },
  { key: 'status', labelKey: 'col_status', width: 80, mobile: 'keep' },
  // #3819: Public / Staff Only, beside the lifecycle status as on Membership Plans.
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

// ─── Types ────────────────────────────────────────────────────────────────────

interface Promo {
  id: number;
  name: string;
  description: string | null;
  starts_at: string;
  ends_at: string;
  stackable: number;
  only_applicable_for_new_members: number;
  // #926: which of the two things this Promotion is about. Membership Plan for
  // every Promotion that predates the column (migration 204's default).
  applies_to: PromotionTarget;
  lifecycle_status: PromotionLifecycleStatus;
  // #3620: whether the Members App may offer it, independent of the lifecycle.
  enrollment_status?: PromotionEnrollmentStatus;
  created_at: string;
  created_by: string | null;
  free_months: number | null;
  paid_months: number | null;
  bonus_months: number | null;
  pay_beforehand_months: number | null;
  // #1711: the promotion's image (1080 WebP) and its 256 thumbnail.
  image_url?: string | null;
  image_thumbnail_url?: string | null;
  modified_at?: string | null;
}

type PromotionTimelineStatus = 'free_promotion' | 'pay_promotion' | 'prepaid_promotion' | 'bonus_promotion' | 'pay_regular';
interface PromotionTimelinePeriod {
  period: number;
  status: PromotionTimelineStatus;
  startsOn: string;
  endsOn: string | null;
  billingAction: string | null;
  billingValue: number | null;
  // #3934 — the cash flow: the first Pay Beforehand period's breakdown of every prepaid period it
  // collects, and the later prepaid periods it already paid for (€0.00). Both are the API's.
  prepaidLump?: { count: number; billingAction: string | null; billingValue: number | null }[];
  prepaidCovered?: boolean;
}
interface PromotionTimelineResponse { periods: PromotionTimelinePeriod[] }

interface MembershipPlan {
  id: number;
  name: string;
  // Secondary identifying info surfaced by GET /membership-plans (enrichPlan) —
  // shown alongside the name in the Suitable Membership Plans picker (#554).
  current_price?: string | number | null;
  enrollment_status?: string | null;
}
interface AssociatedPlan { id: number; name: string; /** #4331 */ apply_by_default?: boolean }
interface Product {
  id: number;
  name: string;
  type: string;
  billing_frequency: string | null;
  status: string;
  // #550: server-computed via classifyProduct() — the single source of
  // truth for which Promotion benefit section a Product belongs to.
  benefit_category: 'session' | 'oneoff' | 'periodical';
  /** #3752: `products.sharing_type` — whether a picked item's quantity reads `× Member`. */
  sharing_type?: string | null;
}
interface ChargeType { id: number; code: string; name: string; is_product: number }
// The Membership Fee Benefit singleton (#551). #635 stage 5 gave it a table
// of its own (`promotion_membership_fee_benefits`), so it no longer carries a
// `charge_type_*` triplet: there is exactly one per Promotion and the item is
// always the membership fee, which is why the section labels the row with
// `membershipFeeName` rather than a field off the payload.
// #814: Duration, Action, Value and Enabled are the whole benefit. The
// Quantity / Every / Unit triplet this section used to render came from the
// Period Benefit shape it was built on ("2 sessions every 3 months") and said
// nothing about a membership fee, whose cadence is the Assigned Plan's own
// Billing frequency; migration 199 dropped the columns. Do not add a
// recurrence back.
interface MembershipFeeBenefit {
  id: number;
  duration_months: number | null;
  enabled: number;
  action: string | null;
  value: string | null;
}

// #550 stage 3: Session / One-off / Periodical Benefits — replaces the old
// Included Benefits + generic Period Benefits sections, keyed to a real
// Product (`products`) instead of the old `charge_types`
// pseudo-catalog. `product_*` fields come straight off GET
// /promotions/:id/{session,oneoff,periodical}-benefits (joined server-side),
// which is why an item that has since gone inactive still resolves to its
// real name/status here instead of falling back to "#<id>" — same pattern as
// Suitable Membership Plans (#554) and Suitable Membership Plans' `cachedPlans`.
// #896 stage 4: the row shape is the shared component's, not a second copy of
// it. The three sections are rendered by `ProductBenefitEditor` /
// `ProductBenefitView` now — the markup was duplicated here from the day
// Plans got the same sections (#635 stage 1), and the (action, value) pair this
// ticket adds is exactly the kind of field the two copies would have drifted on.
type ProductBenefit = ProductBenefitRow;

// #627: Promotion editing is split by section — the main Promotion
// configuration (General, Suitable Membership Plans, Billing & Duration) and
// each Benefit section save independently, and the whole Promotion is never
// written at once.
//
// #897 puts both behind one door. `editingId` is the card's own Edit mode,
// entered only from `⋮ → Edit`: while it is set the main configuration renders
// as a form and every Benefit section shows its Edit button, and while it is
// not the expanded card is read-only with no Edit affordance anywhere in it.
// `openSection` is which Benefit section's editor is open inside that mode —
// at most one, which is what keeps the single set of drafts below unambiguous.
type BenefitSection = 'session' | 'oneoff' | 'periodical' | 'membership_fee';
type ProductBenefitSection = Exclude<BenefitSection, 'membership_fee'>;

const PRODUCT_BENEFIT_ENDPOINT: Record<ProductBenefitSection, string> = {
  session: 'session-benefits',
  oneoff: 'oneoff-benefits',
  periodical: 'periodical-benefits',
};

// The three Product-keyed Benefit sections (#550), each rendered — and
// since #627 edited and saved — independently of the others.
const PRODUCT_BENEFIT_SECTIONS: {
  section: ProductBenefitSection;
  titleKey: string;
  emptyKey: string;
  addKey: string;
  showFrequency: boolean;
  /**
   * #1135: what this section's number column counts. `duration` for the
   * Periodical section alone — a Promotion's periodical grant covers *periods*
   * of the Product's own frequency (`promotion_periodical.quantity` is what
   * `buildItemStream()` counts them with), while a Session or One-off grant
   * counts units. Declared here rather than in the JSX so both halves of the
   * card ask one answer.
   */
  quantityColumn?: BenefitQuantityColumn;
}[] = [
  // #919/#920: `showFrequency` is true for all three, not only the Periodical
  // section. The flag is the *page's* now rather than the section's — one grid
  // for the three, so `QUANTITY`, `FREQUENCY` and `PROMOTION` sit at the same
  // horizontal position in each, and a Session or One-off item whose Product
  // Item carries no frequency keeps its cell with a "—" instead of letting the
  // columns after it shift. Same answer #916 gave the Membership Plan card.
  { section: 'session', titleKey: 'section_session_benefits', emptyKey: 'no_session_benefits', addKey: 'add_session_benefit', showFrequency: true },
  { section: 'oneoff', titleKey: 'section_oneoff_benefits', emptyKey: 'no_oneoff_benefits', addKey: 'add_oneoff_benefit', showFrequency: true },
  { section: 'periodical', titleKey: 'section_period_benefits', emptyKey: 'no_period_benefits', addKey: 'add_period_benefit', showFrequency: true, quantityColumn: 'duration' },
];

// #900: `Expired` is a status the sweep writes (POST /promotion-lifecycle/run),
// never something a gym picks — it means "this Promotion reached its End Date",
// and offering it in the form would make it a second way of saying Inactive.
// So the two lists are not the same one: the filter offers all three (§10 — an
// expired Promotion must be findable, and not lumped in with the inactive
// ones), the editor offers the two a gym decides between, and a row that is
// already `expired` renders it as a disabled option so the select shows the
// status it actually holds instead of silently reading as Active.
type PromotionLifecycleStatus = 'active' | 'inactive' | 'expired';
const LIFECYCLE_FILTER_STATUSES: readonly PromotionLifecycleStatus[] = ['active', 'inactive', 'expired'];
const LIFECYCLE_EDIT_STATUSES: readonly PromotionLifecycleStatus[] = ['active', 'inactive'];
const CHARGE_ACTIONS = ['no_benefit', 'waive', 'percentage_discount', 'fixed_discount', 'fixed_price'] as const;
const VALUED_CHARGE_ACTIONS = ['percentage_discount', 'fixed_discount', 'fixed_price'];
const NEW_ID = 0;

const iso = (v: string) => (v ? v.slice(0, 10) : '');
const truncate = (s: string | null, n = 60) =>
  s ? (s.length > n ? s.slice(0, n) + '…' : s) : '—';

// The timeline endpoint returns plain YYYY-MM-DD days: formatted with the gym's date
// format and never moved across a time zone (formatGymDateOnly).

// PUT body for the Membership Fee Benefit singleton (#551) — `value` is only
// sent for the actions that take one.
function membershipFeeBody(mf: MembershipFeeBenefit, durationMonths: number | null) {
  const action = mf.action || 'no_benefit';
  return {
    duration_months: durationMonths,
    // #3880: there is no Enabled control any more — the action is the switch, and
    // `No promotion` is how a Membership Fee Promotion is turned off.
    enabled: 1,
    action,
    value: VALUED_CHARGE_ACTIONS.includes(action) ? (parseFloat(mf.value ?? '') || 0) : null,
  };
}

// #3880 — the benefit as it actually prices: a stored row that is disabled bills nothing, so
// with no Enabled control it reads (and is edited) as `No promotion`.
function effectiveMembershipFee(mf: MembershipFeeBenefit): MembershipFeeBenefit {
  return mf.enabled ? mf : { ...mf, enabled: 1, action: 'no_benefit', value: null };
}

function emptyEditForm(promo?: Promo) {
  return {
    name: promo?.name ?? '',
    description: promo?.description ?? '',
    starts_at: promo ? iso(promo.starts_at) : '',
    ends_at: promo ? iso(promo.ends_at) : '',
    stackable: promo ? !!promo.stackable : false,
    // #633: checked by default on create; on edit it mirrors the stored value.
    only_applicable_for_new_members: promo ? !!promo.only_applicable_for_new_members : true,
    // #926: a new Promotion starts on Membership Plan, which is the behaviour
    // every Promotion had before the target existed.
    applies_to: promo ? promotionTargetOrDefault(promo.applies_to) : DEFAULT_PROMOTION_TARGET,
    lifecycle_status: (promo?.lifecycle_status ?? 'active') as PromotionLifecycleStatus,
    enrollment_status: promotionEnrollmentOrDefault(promo?.enrollment_status),
    free_months: promo?.free_months != null ? String(promo.free_months) : '',
    paid_months: promo?.paid_months != null ? String(promo.paid_months) : '',
    pay_beforehand_months: promo?.pay_beforehand_months != null ? String(promo.pay_beforehand_months) : '',
    bonus_months: promo?.bonus_months != null ? String(promo.bonus_months) : '',
  };
}
type EditForm = ReturnType<typeof emptyEditForm>;

// ─── Component ────────────────────────────────────────────────────────────────

export default function PromotionsPage() {
  const gymFmt = useGymFormatSettings();
  const t = useTranslations('promotions');
  const tDeps = useTranslations('dependencies');
  const [simulationOpen, setSimulationOpen] = useState<Record<number, boolean>>({});
  const tStatus = useTranslations('status');
  const locale = useLocale();
  const router = useRouter();
  const { apiFetch, uploadFetch } = useApiClient();
  const { activeGymId, activeGym, loading: gymLoading, isSuperadmin } = useGym();
  const { toast } = useToast();

  const [rows, setRows] = useState<Promo[]>([]);
  // #4017: the Promotion whose status toggle is being saved.
  const [statusSaving, setStatusSaving] = useState<number | null>(null);
  // #1711: the image picked in the create form is held until the Promotion has
  // an id (the object key carries it); a failed post-create upload is kept with
  // its error and a Retry in the new Promotion's Edit mode.
  const [stagedImage, setStagedImage] = useState<Blob | null>(null);
  const [imageRetry, setImageRetry] = useState<{ promotionId: number; file: Blob; error: string } | null>(null);
  const [loading, setLoading] = useState(true);
  const [hasNewRow, setHasNewRow] = useState(false);

  const [statusFilter, setStatusFilter] = useState('');
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const searchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Active Membership Plans for this tenant — the source of truth for new
  // selections in the Suitable Membership Plans section (#554). Loaded on its
  // own (rather than folded into loadLookups' Promise.all below) so it can
  // show its own loading/empty/error state independent of the other lookups.
  const [plans, setPlans] = useState<MembershipPlan[]>([]);
  const [plansStatus, setPlansStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [products, setProducts] = useState<Product[]>([]);
  const [chargeTypes, setChargeTypes] = useState<ChargeType[]>([]);

  // #1831: Cards / List, the same saved choice the Exercises and Activities use.
  const [view, setView] = useExerciseViewMode();
  const [expandedId, setExpandedId] = useState<number | null>(null);
  // #897: the card in Edit mode — `⋮ → Edit` is its only entry point, and
  // everything editable inside the expanded card is gated on it.
  const [editingId, setEditingId] = useState<number | null>(null);
  // #627 + #897: which Benefit section of `editingId`'s card has its editor
  // open. `null` means only the main configuration is being edited. The
  // new-Promotion row never sets it: the Promotion has no id yet, so there is
  // nothing to hang per-section saves off and creation stays a single form.
  const [openSection, setOpenSection] = useState<BenefitSection | null>(null);
  // A Benefit section's own save error, kept apart from the main form's so a
  // failed section save cannot print its message under the main configuration.
  const [sectionError, setSectionError] = useState<string | null>(null);

  // Full { id, name } objects for whatever plans are currently associated
  // with a promotion — from GET /promotions/:id/plans, which is not limited
  // to active plans, so a plan that has since gone inactive still resolves
  // to its name instead of falling back to "#<id>" (#554).
  const [cachedPlans, setCachedPlans] = useState<Record<number, AssociatedPlan[]>>({});
  const [cachedMf, setCachedMf] = useState<Record<number, MembershipFeeBenefit | null>>({});
  const [cachedSessionB, setCachedSessionB] = useState<Record<number, ProductBenefit[]>>({});
  const [cachedOneoffB, setCachedOneoffB] = useState<Record<number, ProductBenefit[]>>({});
  const [cachedPeriodicalB, setCachedPeriodicalB] = useState<Record<number, ProductBenefit[]>>({});
  // #922 — the Billing Event Simulation, computed by the server on every read
  // (GET /promotions/:id/billing-event-simulation) and persisted nowhere. Cached
  // per Promotion like the sections above it, and reloaded with them whenever a
  // Benefit section is saved, so the projection always reflects the grants the
  // card is showing.
  const [cachedSimulation, setCachedSimulation] =
    useState<Record<number, BillingEventSimulationData | null>>({});

  const [editForm, setEditForm] = useState<EditForm>(emptyEditForm());
  const [plansDraft, setPlansDraft] = useState<number[]>([]);
  // #4331: the selected Plans this Promotion applies by default for, the Plan whose
  // checkbox is being checked against the other defaults, and the refusal shown.
  const [defaultPlansDraft, setDefaultPlansDraft] = useState<number[]>([]);
  const [checkingDefaultPlanId, setCheckingDefaultPlanId] = useState<number | null>(null);
  const [defaultConflicts, setDefaultConflicts] = useState<ConflictingDefaultPromotion[] | null>(null);
  const [mfDraft, setMfDraft] = useState<MembershipFeeBenefit | null>(null);
  const [sessionDraft, setSessionDraft] = useState<ProductBenefit[]>([]);
  const [oneoffDraft, setOneoffDraft] = useState<ProductBenefit[]>([]);
  const [periodicalDraft, setPeriodicalDraft] = useState<ProductBenefit[]>([]);

  const [editSaving, setEditSaving] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  // #3620: the conflicts a refused save reported, shown in the explanation dialog; nothing was saved.
  const [enrollmentConflicts, setEnrollmentConflicts] = useState<StaffOnlyMandatoryConflict[] | null>(null);
  const nameInputRef = useRef<HTMLInputElement>(null);

  const [detailFor, setDetailFor] = useState<Promo | null>(null);
  // #2410: the listing image's viewer. Loads the card's sub-resources if the
  // card was never expanded, so the modal shows the saved configuration.
  const [imageFor, setImageFor] = useState<Promo | null>(null);
  function openImage(promo: Promo) {
    setImageFor(promo);
    if (!cachedSessionB[promo.id]) loadSubResources(promo.id);
  }
  function imageButton(promo: Promo, child: React.ReactNode, style?: React.CSSProperties) {
    return (
      <button
        type="button"
        aria-label={t('image_open', { name: promo.name })}
        onClick={(e) => { e.stopPropagation(); openImage(promo); }}
        style={{ border: 'none', background: 'none', padding: 0, cursor: 'zoom-in', display: 'block', ...style }}
      >
        {child}
      </button>
    );
  }
  const [deleting, setDeleting] = useState<Promo | null>(null);

  const [timeline, setTimeline] = useState<PromotionTimelineResponse | null>(null);
  const [timelineError, setTimelineError] = useState<string | null>(null);

  const isAdmin = isSuperadmin || activeGym?.role === 'admin';
  const { canRead, canWrite, readOnlyTitle } = useModuleAccess('FINANCIALS');

  const membershipFeeName = chargeTypes.find((c) => c.code === 'membership_fee')?.name ?? 'Membership Fee';

  // #550: active, tenant-scoped Products, grouped by the server-computed
  // `benefit_category` — the only classification source of truth (never
  // re-derived from name/type/frequency here). New selections only ever come
  // from these three lists; an item already associated with a promotion but
  // since deactivated is merged in separately per-row by the shared editor's
  // benefitRowOptions().
  const activeSessionItems = products.filter((gc) => gc.benefit_category === 'session');
  const activeOneoffItems = products.filter((gc) => gc.benefit_category === 'oneoff');
  const activePeriodicalItems = products.filter((gc) => gc.benefit_category === 'periodical');

  function defaultMfDraft(): MembershipFeeBenefit {
    return {
      id: -1, duration_months: null, enabled: 1,
      action: 'no_benefit', value: null,
    };
  }

  useEffect(() => {
    if (!gymLoading && !canRead) router.replace(`/${locale}`);
  }, [gymLoading, canRead]);

  useEffect(() => {
    if (!gymLoading && canRead) { loadPlans(); loadOtherLookups(); }
  }, [gymLoading, canRead, activeGymId]);

  useEffect(() => {
    if (!gymLoading && canRead) load();
  }, [activeGymId, gymLoading, statusFilter, search]);

  // Live forecast preview — recalculated by the backend (not duplicated here).
  // Shown as soon as a card is opened (view or edit), using the unsaved edit
  // form while editing that same card, or the promotion's own saved values
  // otherwise — so the simulation never requires entering edit mode first.
  //
  // #627: with editing split by section, each half of the forecast's input
  // follows its own section — the Billing & Duration months come from the edit
  // form only while the main configuration is being edited, and the Membership
  // Fee Benefit from its draft only while that section is being edited. Either
  // half falls back to the promotion's saved values otherwise. The new-Promotion
  // row edits both at once, so it uses the drafts for both.
  useEffect(() => {
    if (expandedId === null) { setTimeline(null); setTimelineError(null); return; }
    const editingHere = editingId === expandedId;
    // #897: the main configuration is a form for as long as the card is in Edit
    // mode, so the forecast follows the unsaved form throughout it.
    const useForm = editingHere;
    const useMfDraft = editingHere && (openSection === 'membership_fee' || expandedId === NEW_ID);

    const promo = expandedId !== NEW_ID ? rows.find((r) => r.id === expandedId) : undefined;
    if (!useForm && !promo) { setTimeline(null); setTimelineError(null); return; }

    // #1135: the Membership Fee Simulation is about a fee a Product Promotion
    // does not have, so it is not fetched and not rendered for one. Read from the
    // same place the card reads its target — the unsaved radio while the main
    // configuration is a form, the stored value otherwise — so switching the
    // radio clears it at once without saving anything.
    if (!targetsMembershipPlan(useForm ? editForm.applies_to : promo!.applies_to)) {
      setTimeline(null);
      setTimelineError(null);
      return;
    }

    const { free_months, paid_months, pay_beforehand_months, bonus_months } = useForm
      ? editForm
      : {
          free_months: promo!.free_months != null ? String(promo!.free_months) : '',
          paid_months: promo!.paid_months != null ? String(promo!.paid_months) : '',
          pay_beforehand_months: promo!.pay_beforehand_months != null ? String(promo!.pay_beforehand_months) : '',
          bonus_months: promo!.bonus_months != null ? String(promo!.bonus_months) : '',
        };
    const mf = useMfDraft ? mfDraft : (cachedMf[expandedId] ?? null);
    const mfAction = mf?.action || 'no_benefit';
    const mfEnabled = !!mf?.enabled;
    const mfValue = mf?.value ?? null;
    const mfDurationMonths = mf?.duration_months ?? null;

    // #3777: a Membership Fee Benefit with a Duration of its own is previewed even when the
    // Promotion has no Free / Paid / Bonus months.
    const mfHasOwnDuration = mfEnabled && mfAction !== 'no_benefit' && mfDurationMonths != null;
    if (!free_months && !paid_months && !pay_beforehand_months && !bonus_months && !mfHasOwnDuration) {
      setTimeline(null);
      setTimelineError(null);
      return;
    }
    const timer = setTimeout(async () => {
      try {
        const qs = new URLSearchParams({
          free_months: free_months || '0',
          paid_months: paid_months || '0',
          pay_beforehand_months: pay_beforehand_months || '0',
          bonus_months: bonus_months || '0',
          membership_fee_action: mfAction,
          membership_fee_enabled: mfEnabled ? '1' : '0',
        });
        if (mfValue != null && mfValue !== '') qs.set('membership_fee_value', mfValue);
        if (mfDurationMonths != null) qs.set('membership_fee_duration_months', String(mfDurationMonths));
        const data = await apiFetch<PromotionTimelineResponse>(`/promotions/timeline?${qs.toString()}`);
        setTimeline(data);
        setTimelineError(null);
      } catch (err: any) {
        setTimeline(null);
        setTimelineError(err.message ?? t('error_generic'));
      }
    }, 300);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    expandedId, editingId, openSection, rows, cachedMf,
    editForm.free_months, editForm.paid_months, editForm.pay_beforehand_months, editForm.bonus_months,
    mfDraft?.action, mfDraft?.value, mfDraft?.enabled, mfDraft?.duration_months,
  ]);

  // Source of truth for the Suitable Membership Plans picker (#554): active,
  // tenant-scoped plans loaded dynamically from the Membership Plans API —
  // never hardcoded, never duplicated here. Own loading/error state so the
  // section can show it independent of the other lookups below.
  async function loadPlans() {
    setPlansStatus('loading');
    try {
      const pl = await apiFetch<MembershipPlan[]>('/membership-plans?lifecycle_status=active');
      setPlans(pl);
      setPlansStatus('ready');
    } catch {
      setPlans([]);
      setPlansStatus('error');
    }
  }

  async function loadOtherLookups() {
    try {
      const [gc, ct] = await Promise.all([
        apiFetch<Product[]>('/products?availability=available'),
        apiFetch<ChargeType[]>('/charge-types'),
      ]);
      setProducts(gc);
      setChargeTypes(ct);
    } catch { /* non-critical */ }
  }

  async function load() {
    if (!activeGymId) { setLoading(false); return; }
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (statusFilter) params.set('lifecycle_status', statusFilter);
      if (search) params.set('q', search);
      const qs = params.toString();
      setRows(await apiFetch<Promo[]>(`/promotions${qs ? `?${qs}` : ''}`));
    } catch (err: any) {
      setRows([]);
      toast(err.message ?? t('error_generic'));
    } finally {
      setLoading(false);
    }
  }

  async function loadSubResources(promoId: number) {
    try {
      const [ap, mf, sessionB, oneoffB, periodicalB, simulation] = await Promise.all([
        apiFetch<AssociatedPlan[]>(`/promotions/${promoId}/plans`),
        apiFetch<MembershipFeeBenefit | null>(`/promotions/${promoId}/membership-fee-benefit`),
        apiFetch<ProductBenefit[]>(`/promotions/${promoId}/session-benefits`),
        apiFetch<ProductBenefit[]>(`/promotions/${promoId}/oneoff-benefits`),
        apiFetch<ProductBenefit[]>(`/promotions/${promoId}/periodical-benefits`),
        // Its own failure handling: a projection that cannot be loaded leaves
        // that one section saying so, rather than blanking the card's five
        // configured sections with it.
        apiFetch<BillingEventSimulationData>(`/promotions/${promoId}/billing-event-simulation`)
          .catch(() => null),
      ]);
      setCachedPlans((prev) => ({ ...prev, [promoId]: ap }));
      setCachedMf((prev) => ({ ...prev, [promoId]: mf }));
      setCachedSessionB((prev) => ({ ...prev, [promoId]: sessionB }));
      setCachedOneoffB((prev) => ({ ...prev, [promoId]: oneoffB }));
      setCachedPeriodicalB((prev) => ({ ...prev, [promoId]: periodicalB }));
      setCachedSimulation((prev) => ({ ...prev, [promoId]: simulation }));
      return { ap, mf, sessionB, oneoffB, periodicalB };
    } catch {
      return {
        ap: [] as AssociatedPlan[], mf: null as MembershipFeeBenefit | null,
        sessionB: [] as ProductBenefit[], oneoffB: [] as ProductBenefit[], periodicalB: [] as ProductBenefit[],
      };
    }
  }

  // ─── Expand / Edit ──────────────────────────────────────────────────────────

  function toggleExpand(id: number) {
    if (editingId === id) return;
    if (expandedId === id) {
      setExpandedId(null);
    } else {
      setExpandedId(id);
      if (id !== NEW_ID) loadSubResources(id);
    }
  }

  // Context-menu Edit (#627, #897) — the only way into Edit mode. It opens the
  // main Promotion configuration as a form and makes the Benefit sections'
  // own Edit buttons available; it expands the card too, so leaving Edit mode
  // reveals the read-only view rather than collapsing the row.
  async function enterEdit(promo: Promo) {
    // Editing happens in the List view only (#1831): Edit from a card switches
    // to it, expands this promotion and opens its editor in place.
    setView('list');
    setExpandedId(promo.id);
    setEditingId(promo.id);
    setOpenSection(null);
    setSectionError(null);
    setEditForm(emptyEditForm(promo));
    setEditError(null);
    // Still loads every sub-resource: the Benefit sections are rendered
    // read-only underneath the form and the forecast reads the saved
    // Membership Fee Benefit.
    const { ap } = await loadSubResources(promo.id);
    setPlansDraft(ap.map((p) => p.id));
    setDefaultPlansDraft(ap.filter((p) => p.apply_by_default).map((p) => p.id));
    setTimeout(() => nameInputRef.current?.focus(), 60);
    // The row exists in List view by now: bring it into view even when it was
    // far down the list.
    requestAnimationFrame(() => {
      document.getElementById(`promotion-card-${promo.id}`)?.scrollIntoView({ block: 'start', behavior: 'smooth' });
    });
  }

  // A Benefit section's own Edit button (#627) — seeds only that section's
  // draft, from freshly reloaded saved values, and leaves every other section
  // untouched. Reachable only from inside Edit mode since #897, which is why it
  // never enters that mode itself.
  async function enterSectionEdit(promo: Promo, section: BenefitSection) {
    setExpandedId(promo.id);
    setOpenSection(section);
    setSectionError(null);
    const { mf, sessionB, oneoffB, periodicalB } = await loadSubResources(promo.id);
    if (section === 'membership_fee') setMfDraft(mf ? effectiveMembershipFee(mf) : defaultMfDraft());
    if (section === 'session') setSessionDraft(sessionB.map((b) => ({ ...b })));
    if (section === 'oneoff') setOneoffDraft(oneoffB.map((b) => ({ ...b })));
    if (section === 'periodical') setPeriodicalDraft(periodicalB.map((b) => ({ ...b })));
  }

  // Cancelling a Benefit section discards that section's draft and nothing
  // else — the card stays in Edit mode, on that section's read-only view.
  function cancelSectionEdit() {
    setOpenSection(null);
    setSectionError(null);
  }

  // Cancelling Edit mode (#897) returns the Promotion to its read-only expanded
  // view — every section editor closes with it, and no Edit button is left in
  // the card. The new-Promotion row is the one case that still collapses:
  // cancelling it discards a Promotion that was never created.
  function cancelEdit() {
    if (editingId === NEW_ID) { setHasNewRow(false); setExpandedId(null); }
    setEditingId(null);
    setOpenSection(null);
    setSectionError(null);
    setEditError(null);
  }

  // ─── New Promotion (temp row) ────────────────────────────────────────────────

  function handleNew() {
    if (hasNewRow) return;
    setHasNewRow(true);
    setExpandedId(NEW_ID);
    setEditingId(NEW_ID);
    setOpenSection(null);
    setSectionError(null);
    setEditForm(emptyEditForm());
    setPlansDraft([]);
    setDefaultPlansDraft([]);
    setMfDraft(defaultMfDraft());
    setSessionDraft([]);
    setOneoffDraft([]);
    setPeriodicalDraft([]);
    setStagedImage(null);
    setEditError(null);
    setTimeout(() => nameInputRef.current?.focus(), 60);
  }

  // ─── Save ────────────────────────────────────────────────────────────────────

  // #926: the target the card is currently showing — the radio's value while
  // the main configuration is being edited, the stored one otherwise. Both
  // halves of the card ask this, so a section can never be visible in one and
  // missing from the other, and switching the radio updates the card at once
  // (§4) without saving anything.
  function cardTargetsMembershipPlan(promo: Promo) {
    return targetsMembershipPlan(isEditingCard(promo.id) ? editForm.applies_to : promo.applies_to);
  }

  // Picking a target also closes the Membership Fee editor when that section is
  // the one the switch hides — leaving it open would keep an editor on screen
  // for a section the Promotion no longer shows. The draft is discarded, not
  // saved: nothing about the benefit is written by switching the target.
  function selectTarget(target: PromotionTarget) {
    setEditForm({ ...editForm, applies_to: target });
    if (!targetsMembershipPlan(target) && openSection === 'membership_fee') {
      setOpenSection(null);
      setSectionError(null);
    }
  }

  function validateMainForm(): string | null {
    if (!editForm.name.trim() || !editForm.starts_at || !editForm.ends_at) return t('error_required');
    if (new Date(editForm.starts_at) > new Date(editForm.ends_at)) return t('error_dates');
    return null;
  }

  function mainBody() {
    return {
      name: editForm.name.trim(),
      description: editForm.description.trim() || null,
      starts_at: editForm.starts_at,
      ends_at: editForm.ends_at,
      stackable: editForm.stackable,
      only_applicable_for_new_members: editForm.only_applicable_for_new_members,
      applies_to: editForm.applies_to,
      lifecycle_status: editForm.lifecycle_status,
      enrollment_status: editForm.enrollment_status,
      free_months: editForm.free_months !== '' ? parseInt(editForm.free_months, 10) : null,
      paid_months: editForm.paid_months !== '' ? parseInt(editForm.paid_months, 10) : null,
      pay_beforehand_months: editForm.pay_beforehand_months !== '' ? parseInt(editForm.pay_beforehand_months, 10) : 0,
      bonus_months: editForm.bonus_months !== '' ? parseInt(editForm.bonus_months, 10) : null,
    };
  }

  // Creating a Promotion stays a single form (#627): there is no Promotion id
  // yet to hang per-section saves off, so the create row writes the main
  // configuration and every Benefit section in one go, exactly as before.
  async function handleCreate() {
    const invalid = validateMainForm();
    if (invalid) { setEditError(invalid); return; }
    setEditSaving(true);
    setEditError(null);
    try {
      const created = await apiFetch<Promo>('/promotions', { method: 'POST', body: JSON.stringify(mainBody()) });
      const id = created.id;
      setHasNewRow(false);

      // #1711: the key carries the new Promotion's id, so a staged image is
      // uploaded now. A failed upload never discards the Promotion: it is
      // opened in Edit mode with the error and a Retry.
      let imageFailure: string | null = null;
      if (stagedImage) {
        try {
          await uploadFetch(`/promotions/${id}/image`, stagedImage);
        } catch (err: any) {
          imageFailure = err.message ?? t('image_error_upload_failed');
        }
      }

      // #926: the two Membership-Plan-specific sub-resources are written only
      // while the Promotion targets a Membership Plan — the sections the form
      // did not show are not configuration the save may invent.
      const forPlan = targetsMembershipPlan(editForm.applies_to);

      if (forPlan) {
        await apiFetch(`/promotions/${id}/plans`, {
          method: 'PUT',
          body: JSON.stringify({ membership_plan_ids: plansDraft, default_plan_ids: keptDefaultPlanIds(defaultPlansDraft, plansDraft) }),
        });
      }

      // #550: Session / One-off / Periodical Benefits, keyed to a real
      // Product — server-side classification (classifyProduct())
      // is the enforcement backstop, this is just the replace-all payload shape.
      await apiFetch(`/promotions/${id}/session-benefits`, {
        method: 'PUT',
        body: JSON.stringify({ items: toBenefitItems(sessionDraft) }),
      });
      await apiFetch(`/promotions/${id}/oneoff-benefits`, {
        method: 'PUT',
        body: JSON.stringify({ items: toBenefitItems(oneoffDraft) }),
      });
      await apiFetch(`/promotions/${id}/periodical-benefits`, {
        method: 'PUT',
        body: JSON.stringify({ items: toBenefitItems(periodicalDraft) }),
      });

      if (forPlan && mfDraft) {
        await apiFetch(`/promotions/${id}/membership-fee-benefit`, {
          method: 'PUT',
          body: JSON.stringify(membershipFeeBody(mfDraft, mfDraft.duration_months)),
        });
      }

      finishEdit();
      await load();
      if (imageFailure && stagedImage) {
        setImageRetry({ promotionId: id, file: stagedImage, error: `${t('image_error_upload_failed')} ${imageFailure}` });
        await enterEdit(created);
      }
      setStagedImage(null);
    } catch (err: any) {
      const conflicts = staffOnlyMandatoryConflictsOf(err);
      const defaults = defaultPromotionConflictsOf(err);
      if (conflicts) setEnrollmentConflicts(conflicts);
      else if (defaults) setDefaultConflicts(defaults);
      else setEditError(err.message ?? t('error_generic'));
    } finally {
      setEditSaving(false);
    }
  }

  // #627: the main Promotion configuration — General, Suitable Membership
  // Plans and Billing & Duration. Benefit sections are untouched here; each one
  // saves itself through handleSaveBenefitSection below.
  async function handleSaveMain(promoId: number) {
    const invalid = validateMainForm();
    if (invalid) { setEditError(invalid); return; }
    setEditSaving(true);
    setEditError(null);
    try {
      await apiFetch(`/promotions/${promoId}`, { method: 'PUT', body: JSON.stringify(mainBody()) });
      // #926: while the target is a Product neither Membership-Plan-specific
      // sub-resource is written. The Suitable Membership Plans `PUT` is
      // replace-all, so sending the (hidden, unedited) draft would be the
      // silent migration §4 forbids — switching the target back has to show the
      // plans that were selected before it.
      if (targetsMembershipPlan(editForm.applies_to)) {
        await apiFetch(`/promotions/${promoId}/plans`, {
          method: 'PUT',
          body: JSON.stringify({ membership_plan_ids: plansDraft, default_plan_ids: keptDefaultPlanIds(defaultPlansDraft, plansDraft) }),
        });
      }
      // #897: saving leaves Edit mode but keeps the card open, so the staff
      // member lands on the read-only view of what they just saved. The
      // sub-resources are reloaded because that view renders off their caches.
      await loadSubResources(promoId);
      finishEdit();
      load();
    } catch (err: any) {
      const conflicts = staffOnlyMandatoryConflictsOf(err);
      // #4033: an activation refused for its Products is a red toast naming them.
      const blocked = inactiveProductsMessage(err, 'promotion', tDeps);
      const defaults = defaultPromotionConflictsOf(err);
      if (conflicts) setEnrollmentConflicts(conflicts);
      else if (defaults) setDefaultConflicts(defaults);
      else if (blocked) { toast(blocked, 'error'); setEditError(blocked); }
      else setEditError(err.message ?? t('error_generic'));
    } finally {
      setEditSaving(false);
    }
  }

  // #627: one Benefit section, saved on its own. Only that section's endpoint
  // is written — nothing else about the Promotion is touched.
  async function handleSaveBenefitSection(promoId: number, section: BenefitSection) {
    setEditSaving(true);
    setSectionError(null);
    try {
      if (section === 'membership_fee') {
        if (mfDraft) {
          await apiFetch(`/promotions/${promoId}/membership-fee-benefit`, {
            method: 'PUT',
            body: JSON.stringify(membershipFeeBody(mfDraft, mfDraft.duration_months)),
          });
        }
      } else {
        // #896 §6: an action that asks for a value must carry one. The API
        // refuses the same shape; catching it here names the item instead of
        // reporting a bare field error.
        const draft = productSectionDraft(section);
        const incomplete = invalidBenefitValueRow(draft);
        if (incomplete) {
          setSectionError(t('benefit_value_required', { item: incomplete.product_name }));
          return;
        }
        await apiFetch(`/promotions/${promoId}/${PRODUCT_BENEFIT_ENDPOINT[section]}`, {
          method: 'PUT',
          body: JSON.stringify({ items: toBenefitItems(draft) }),
        });
      }
      await loadSubResources(promoId);
      // #897: only this section closes — the card stays in Edit mode, so the
      // other sections' Edit buttons are still there to be used.
      cancelSectionEdit();
    } catch (err: any) {
      const conflicts = staffOnlyMandatoryConflictsOf(err);
      if (conflicts) setEnrollmentConflicts(conflicts);
      else setSectionError(err.message ?? t('error_generic'));
    } finally {
      setEditSaving(false);
    }
  }

  function finishEdit() {
    setEditingId(null);
    setOpenSection(null);
    setSectionError(null);
    setEditError(null);
  }

  // ─── Duplicate ───────────────────────────────────────────────────────────────

  async function handleDuplicate(promo: Promo) {
    try {
      const dup = await apiFetch<Promo>(`/promotions/${promo.id}/duplicate`, { method: 'POST' });
      await load();
      enterEdit(dup);
    } catch (err: any) {
      toast(err.message ?? t('error_generic'));
    }
  }

  // ─── Delete ──────────────────────────────────────────────────────────────────

  async function handleDelete() {
    if (!deleting) return;
    try {
      await apiFetch(`/promotions/${deleting.id}`, { method: 'DELETE' });
      if (expandedId === deleting.id) { setExpandedId(null); finishEdit(); }
      setDeleting(null);
      load();
    } catch (err: any) {
      setDeleting(null);
      toast(err.message ?? t('error_generic'));
    }
  }

  // ─── Membership Fee benefit draft helper (#551 — singleton) ──────────────

  function updateMfDraft(patch: Partial<MembershipFeeBenefit>) {
    setMfDraft((prev) => (prev ? { ...prev, ...patch } : prev));
  }

  // ─── Section editing state (#627) ─────────────────────────────────────────

  // #897: the expanded card is read-only unless it is the one in Edit mode.
  function isEditingCard(promoId: number) {
    return editingId === promoId;
  }

  function isEditingSection(promoId: number, section: BenefitSection) {
    return editingId === promoId && openSection === section;
  }

  // Only one section is ever editable at a time, so every other section's Edit
  // button is disabled while one is open — a second Edit would otherwise
  // silently discard the unsaved draft it shares state with.
  const sectionEditBusy = openSection !== null;

  function productSectionDraft(section: ProductBenefitSection): ProductBenefit[] {
    if (section === 'session') return sessionDraft;
    if (section === 'oneoff') return oneoffDraft;
    return periodicalDraft;
  }

  function productSectionSetDraft(section: ProductBenefitSection) {
    if (section === 'session') return setSessionDraft;
    if (section === 'oneoff') return setOneoffDraft;
    return setPeriodicalDraft;
  }

  function productSectionItems(section: ProductBenefitSection): Product[] {
    if (section === 'session') return activeSessionItems;
    if (section === 'oneoff') return activeOneoffItems;
    return activePeriodicalItems;
  }

  function productSectionSaved(promoId: number, section: ProductBenefitSection): ProductBenefit[] {
    if (section === 'session') return cachedSessionB[promoId] ?? [];
    if (section === 'oneoff') return cachedOneoffB[promoId] ?? [];
    return cachedPeriodicalB[promoId] ?? [];
  }

  // ─── Suitable Membership Plans: Select All (#554) ─────────────────────────
  // Selection math itself lives in lib/suitablePlansSelection.ts (unit
  // tested there) — this just wires it to component state and to the native
  // checkbox's `indeterminate` DOM property, which React has no prop for.

  const selectAllRef = useRef<HTMLInputElement>(null);
  const activePlanIds = plans.map((p) => p.id);
  const allPlansSelected = isAllSelected(activePlanIds, plansDraft);
  const somePlansSelected = isIndeterminate(activePlanIds, plansDraft);

  useEffect(() => {
    if (selectAllRef.current) selectAllRef.current.indeterminate = somePlansSelected;
  }, [somePlansSelected, expandedId, editingId]);

  function toggleSelectAllPlans(checked: boolean) {
    setPlansDraft((prev) => {
      const next = toggleSelectAll(prev, activePlanIds, checked);
      setDefaultPlansDraft((d) => keptDefaultPlanIds(d, next));
      return next;
    });
  }

  // #4331: ticking Apply by default asks the API first; a Promotion that does not
  // stack with another default of the Plan stays unticked and the dialog says why.
  async function toggleApplyByDefault(planId: number, checked: boolean) {
    if (!checked) { setDefaultPlansDraft((prev) => prev.filter((id) => id !== planId)); return; }
    setCheckingDefaultPlanId(planId);
    try {
      const res = await apiFetch<{ conflicts: ConflictingDefaultPromotion[] }>(defaultConflictsPath({
        membershipPlanId: planId,
        stackable: editForm.stackable,
        promotionId: editingId != null && editingId !== NEW_ID ? editingId : null,
      }));
      if (res.conflicts.length > 0) setDefaultConflicts(res.conflicts);
      else setDefaultPlansDraft((prev) => (prev.includes(planId) ? prev : [...prev, planId]));
    } catch {
      toast(t('default_conflict_check_failed'), 'error');
    } finally {
      setCheckingDefaultPlanId(null);
    }
  }

  function formatPlanSecondaryInfo(p: MembershipPlan): string | null {
    if (p.current_price != null && p.current_price !== '') {
      const n = parseFloat(String(p.current_price));
      if (!isNaN(n)) return `${n.toFixed(2)}€`;
    }
    if (p.enrollment_status) return tStatus(p.enrollment_status as any);
    return null;
  }

  // ─── Search debounce ──────────────────────────────────────────────────────

  function handleSearchChange(val: string) {
    setSearchInput(val);
    if (searchTimer.current) clearTimeout(searchTimer.current);
    searchTimer.current = setTimeout(() => setSearch(val), 300);
  }

  if (gymLoading || !canRead) return null;

  // ─── Timeline preview ─────────────────────────────────────────────────────
  // The Free/Pay/Prepaid/Bonus/Regular classification is computed by the
  // backend (GET /promotions/timeline, see api/src/domain/promotionTimeline.ts)
  // — this only renders whatever periods it returns, using stable status keys
  // to pick the translated label/billing text and row styling.

  const STATUS_LABEL_KEYS: Record<PromotionTimelineStatus, string> = {
    free_promotion: 'timeline_free',
    pay_promotion: 'timeline_pay_promo',
    prepaid_promotion: 'timeline_prepaid_promo',
    bonus_promotion: 'timeline_bonus',
    pay_regular: 'timeline_pay_regular',
  };

  // Which of the shared table's three tones a period is drawn in (#818 moved the
  // colours into `ExampleTimeline`; the mapping stays with the statuses).
  function timelineTone(status: PromotionTimelineStatus): ExampleTimelineTone {
    if (status === 'free_promotion' || status === 'bonus_promotion') return 'free';
    if (status === 'pay_regular') return 'regular';
    return 'benefit';
  }

  // Billing column (#552): free/bonus periods are always "No charge" and the
  // trailing regular period is always "Regular price". A paid promotional
  // period reflects the promotion's Membership Fee Benefit — `waive` reads
  // as "No charge" same as a free period, no benefit (or none configured)
  // reads as "Regular price", and a discount/fixed-price benefit names its
  // value using the existing currency formatting (a plain "123.45€" suffix,
  // matching the convention already used elsewhere, e.g. AssignedPlanExpandedRow's fmtMoney).
  function billingLabelFor(row: PromotionTimelinePeriod): string {
    if (row.status === 'free_promotion' || row.status === 'bonus_promotion') return t('timeline_no_charge');
    if (row.status === 'pay_regular') return t('timeline_regular_price');
    // #3934 — the first Pay Beforehand period collects every prepaid period up front, each at its
    // own price; the ones it paid for charge nothing on their own date.
    if (row.prepaidCovered) return formatGymAmount(0, gymFmt);
    if (row.prepaidLump && row.prepaidLump.length > 0) {
      return row.prepaidLump
        // #3960 stage 2 — the promotional part of the lump is named as prepaid periods.
        .map((part) => `${isPromotionalPart(part.billingAction) ? t('timeline_prepaid_periods_count', { count: part.count }) : part.count} × ${benefitLabel(part.billingAction, part.billingValue)}`)
        .join(' + ');
    }
    return benefitLabel(row.billingAction, row.billingValue);
  }

  /** A lump part the Promotion prices (anything but the regular price). */
  function isPromotionalPart(action: string | null): boolean {
    return !!action && action !== 'no_benefit';
  }

  function benefitLabel(action: string | null, rawValue: number | null): string {
    const value = rawValue ?? 0;
    if (!action || action === 'no_benefit') return t('timeline_regular_price');
    if (action === 'waive') return t('timeline_no_charge');
    const base = t('timeline_promo_price');
    if (action === 'percentage_discount') return `${base} (${value}%)`;
    if (action === 'fixed_price') return `${base} (${value.toFixed(2)}€)`;
    if (action === 'fixed_discount') return `${base} (-${value.toFixed(2)}€)`;
    return base;
  }

  // #550/#635: the Session / One-off / Periodical Promotion sections are the
  // same grid the Membership Plan card renders, so since #896 stage 4 there is
  // one implementation of it — `ProductBenefitEditor`. These two wrappers
  // stay because the sections are picked by name elsewhere on the page (#627's
  // one-section-at-a-time shell) and because this is where the Promotion's own
  // context is named: five options, and every label out of the `promotions`
  // namespace, which is what makes the very same stored `no_benefit` read as
  // *No promotion* here and *No benefit* on the Plans page (§3).
  function renderProductBenefitEditor(opts: {
    addKey: string;
    draft: ProductBenefit[];
    setDraft: (fn: (prev: ProductBenefit[]) => ProductBenefit[]) => void;
    categoryItems: Product[];
    showFrequency: boolean;
    quantityColumn?: BenefitQuantityColumn;
  }) {
    return (
      <ProductBenefitEditor
        t={(key, values) => t(key as any, values as any)}
        addKey={opts.addKey}
        draft={opts.draft}
        setDraft={opts.setDraft}
        categoryItems={opts.categoryItems}
        showFrequency={opts.showFrequency}
        // #1135: the Periodical section's number is a Duration in the Product's
        // own billing periods; the other two count units.
        quantityColumn={opts.quantityColumn}
        benefitContext="promotion"
        // #959: Mandatory / Optional per configured item — whether the member may
        // decline it when the Promotion is assigned. Promotions only (the ticket
        // thread excludes Membership Plans), and this one wrapper is where the
        // Promotion's context is named, so all three sections get it at once.
        showRequirement
        // #3752: an Individual Product's units are granted to every member a
        // Plan covers, so its quantity reads `2 × Member`. Not beside a
        // Periodical Duration, which counts periods rather than units.
        showPerMemberQuantity={opts.quantityColumn !== 'duration'}
      />
    );
  }

  // Read-only counterpart of renderProductBenefitEditor — what a section
  // shows until its own Edit button is pressed (#627).
  function renderProductBenefitView(
    emptyKey: string, rows: ProductBenefit[], showFrequency: boolean,
    quantityColumn?: BenefitQuantityColumn,
  ) {
    return (
      <ProductBenefitView
        t={(key, values) => t(key as any, values as any)}
        emptyKey={emptyKey}
        rows={rows}
        showFrequency={showFrequency}
        // #1135: the read-only half of the same column — `3 months` where the
        // editor holds `3`.
        quantityColumn={quantityColumn}
        benefitContext="promotion"
        // #959: the read-only half of the same column — the card says what the
        // editor holds.
        showRequirement
        // #3752: the Product's Sharing Type, and `2 × Member` beside an
        // Individual Product's quantity (never beside a Periodical Duration).
        showSharingType
        showPerMemberQuantity={quantityColumn !== 'duration'}
        // #920: Regular Price and Final Price, both VAT-inclusive and both the
        // server's (`withProductBenefitPrices`) — the page does no
        // arithmetic of its own (#817). The two columns are labelled from the
        // `promotions` namespace, which is why the shared `col_original_price`
        // reads *Regular Price* here and *Original price* on the Plans card.
        showPrices
      />
    );
  }

  function renderTimeline() {
    if (timelineError) {
      return (
        <div style={subSectionSt}>
          <CardSectionHeader title={t('section_fee_simulation')} />
          <p style={{ margin: 0, fontSize: 12, color: '#c0392b' }}>{timelineError}</p>
        </div>
      );
    }
    if (!timeline || timeline.periods.length === 0) {
      return (
        <div style={subSectionSt}>
          <CardSectionHeader title={t('section_fee_simulation')} />
          <p style={hintSt}>{t('timeline_empty')}</p>
        </div>
      );
    }

    const enrollmentStr = formatGymDateOnly(timeline.periods[0].startsOn, gymFmt);

    // #818: the table itself is the shared `ExampleTimeline` the Membership Plan
    // card renders too — the classification, the labels and the Billing column
    // stay here, where the Promotion's own Membership Fee Benefit lives.
    return (
      <div style={subSectionSt}>
        <CardSectionHeader title={t('section_fee_simulation')} />
        <p style={{ margin: '0 0 8px', fontSize: 12, color: '#666' }}>{t('timeline_example_note', { date: enrollmentStr })}</p>
        <ExampleTimeline
          labels={{ period: t('col_period'), dates: t('col_dates'), status: t('col_status'), billing: t('col_billing') }}
          rows={timeline.periods.map((row) => ({
            key: row.period,
            period: row.endsOn ? String(row.period) : `${row.period}+`,
            dates: row.endsOn
              ? `${formatGymDateOnly(row.startsOn, gymFmt)} – ${formatGymDateOnly(row.endsOn, gymFmt)}`
              : t('timeline_dates_from', { date: formatGymDateOnly(row.startsOn, gymFmt) }),
            status: t(STATUS_LABEL_KEYS[row.status] as any),
            billing: billingLabelFor(row),
            tone: timelineTone(row.status),
          }))}
          footnotes={
            <>
              <p style={{ margin: '8px 0 0', fontSize: 11, color: '#aaa', fontStyle: 'italic' }}>{t('timeline_disclaimer')}</p>
              <p style={{ margin: '4px 0 0', fontSize: 11, color: '#aaa', fontStyle: 'italic' }}>{t('timeline_monthly_billing_disclaimer')}</p>
              {/* #3934 — the table is the cash flow: a Pay Beforehand lump sits on its first period. */}
              {timeline.periods.some((p) => p.prepaidLump) && (
                <p style={{ margin: '4px 0 0', fontSize: 11, color: '#aaa', fontStyle: 'italic' }}>{t('timeline_pricing_note')}</p>
              )}
            </>
          }
        />
      </div>
    );
  }

  // #922 — the Billing Event Simulation: one group per billing date, listing
  // every line the Promotion affects on it, with what each would otherwise have
  // cost. Always read-only, and the same component the Membership Plan card
  // renders — only the labels are this page's (a Promotion says *Promotion*
  // where a Plan says *Benefit* for the very same stored action).
  //
  // Every date, amount and treatment is the server's
  // (`domain/promotionBillingEventSimulation.ts` over the Billing Simulation
  // engine): nothing here is recomputed, and no tax arithmetic reaches the page
  // (#817).
  function renderBillingEventSimulation(promo: Promo) {
    const translate = (key: string, values?: Record<string, string | number>) => t(key as any, values as any);
    const formatDate = (date: string) => formatGymDateOnly(date, gymFmt);
    // #1808 — collapsed by default; the chart sits right under the section.
    const open = simulationOpen[promo.id] === true;
    return (
      <div style={subSectionSt}>
        <CardSectionHeader title={t('section_billing_event_chart')} />
        <BillingEventSimulationChart
          simulation={cachedSimulation[promo.id]}
          t={translate}
          formatDate={formatDate}
        />
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setSimulationOpen((prev) => ({ ...prev, [promo.id]: !open }))}
          style={{ all: 'unset', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 6 }}
        >
          <span aria-hidden="true" style={{ color: '#888', fontSize: 11, width: 10 }}>{open ? '▾' : '▸'}</span>
          <CardSectionHeader title={t('section_billing_event_simulation')} />
        </button>
        {open && (
          <BillingEventSimulation
            simulation={cachedSimulation[promo.id]}
            t={translate}
            formatDate={formatDate}
          />
        )}
      </div>
    );
  }

  // ─── Render helpers ──────────────────────────────────────────────────────────

  // #627: the editable main Promotion configuration — General, Suitable
  // Membership Plans and Billing & Duration, and nothing else. Shared by the
  // context-menu Edit action on an existing Promotion and by the create form.
  function renderMainFields() {
    return (
      <>

        {/* General */}
        <CardSectionHeader title={t('section_general')} />
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0 16px' }}>
          <div style={{ gridColumn: '1 / -1' }}>
            <label style={inlineLabelSt}>{t('label_name')} *</label>
            <input
              ref={nameInputRef}
              value={editForm.name}
              onChange={(e) => setEditForm({ ...editForm, name: e.target.value })}
              style={inlineInputSt}
            />
          </div>
          <div style={{ gridColumn: '1 / -1' }}>
            <label style={inlineLabelSt}>{t('label_description')}</label>
            {/* #4019 — a Description takes several lines, as the read-only card shows them. */}
            <textarea
              value={editForm.description}
              onChange={(e) => setEditForm({ ...editForm, description: e.target.value })}
              rows={4}
              style={{ ...inlineInputSt, resize: 'vertical', fontFamily: 'inherit' }}
            />
          </div>
          <div>
            <label style={inlineLabelSt}>{t('label_starts')} * <span style={{ fontWeight: 400, textTransform: 'none', letterSpacing: 0 }}>(Promotion Availability)</span></label>
            <input type="date" value={editForm.starts_at} onChange={(e) => setEditForm({ ...editForm, starts_at: e.target.value })} style={inlineInputSt} />
          </div>
          <div>
            <label style={inlineLabelSt}>{t('label_ends')} * <span style={{ fontWeight: 400, textTransform: 'none', letterSpacing: 0 }}>(Promotion Availability)</span></label>
            <input type="date" value={editForm.ends_at} onChange={(e) => setEditForm({ ...editForm, ends_at: e.target.value })} style={inlineInputSt} />
          </div>
          <div>
            <label style={inlineLabelSt}>{t('label_enrollment_status')}</label>
            <select value={editForm.enrollment_status} onChange={(e) => setEditForm({ ...editForm, enrollment_status: e.target.value as PromotionEnrollmentStatus })} style={inlineSelectSt}>
              {PROMOTION_ENROLLMENT_STATUSES.map((s) => <option key={s} value={s}>{tStatus(s)}</option>)}
            </select>
          </div>
          {/* #633: the two Promotion booleans are grouped in one cell, the new
              "only applicable for new members" flag directly below Stackable. */}
          <div style={{ display: 'flex', flexDirection: 'column', justifyContent: 'flex-end', gap: 8, paddingBottom: 12 }}>
            <label style={checkboxLabelSt}>
              <input type="checkbox" checked={editForm.stackable} onChange={(e) => setEditForm({ ...editForm, stackable: e.target.checked })} />
              {t('label_stackable')}
            </label>
            <label style={checkboxLabelSt}>
              <input
                type="checkbox"
                checked={editForm.only_applicable_for_new_members}
                onChange={(e) => setEditForm({ ...editForm, only_applicable_for_new_members: e.target.checked })}
              />
              {t('label_only_applicable_for_new_members')}
            </label>
          </div>
        </div>

        {/* Applies To (#926) — the two targets are mutually exclusive, so this
            is a radio group and not two checkboxes. It decides which
            configuration below is relevant: a Promotion on a Product has
            no membership fee and no Plan eligibility, so the Membership Fee
            Promotion and Suitable Membership Plans sections are not shown for
            it. Switching back shows them again with what was stored — nothing
            is migrated or cleared on a switch (§4), which is also why
            `handleSaveMain` leaves `promotion_membership_plans` alone while the
            target is `product` instead of writing an empty list. */}
        <div style={subSectionSt}>
          <CardSectionHeader title={t('section_applies_to')} />
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {PROMOTION_TARGET_OPTIONS.map((opt) => (
              <label key={opt.value} style={{ ...checkboxLabelSt, cursor: 'pointer' }}>
                <input
                  type="radio"
                  name="promotion-applies-to"
                  value={opt.value}
                  checked={editForm.applies_to === opt.value}
                  onChange={() => selectTarget(opt.value)}
                />
                {t(opt.labelKey as any)}
              </label>
            ))}
          </div>
        </div>

      </>
    );
  }

  // #3775: Suitable Membership Plans sits immediately below Applies To — the
  // target it narrows — in both halves of the card and in the create form.
  function renderSuitablePlansFields() {
    return (
      <>
        {/* Suitable Membership Plans (#554) — which active plans this promotion
            can be applied to. Backed by promotion_membership_plans; eligibility
            is enforced server-side both here (active-plan validation on save)
            and at apply-time (membership-promotions.ts checks this same table).
            #926: Membership-Plan-specific, so it is not shown while the target
            is a Product. */}
        {targetsMembershipPlan(editForm.applies_to) && (
        <div style={nestedSt}>
          {/* #963: Retry sits beside the section title like every other
              subsection action, not at the far right of the card. */}
          <CardSectionHeader
            title={t('section_suitable_plans')}
            actions={plansStatus === 'error' ? (
              <button onClick={loadPlans} style={btnSmall('#888')}>{t('retry')}</button>
            ) : null}
          />
          {plansStatus === 'loading' && <p style={hintSt}>{t('plans_loading')}</p>}
          {plansStatus === 'error' && <p style={{ margin: 0, fontSize: 13, color: '#c0392b' }}>{t('plans_load_error')}</p>}
          {plansStatus === 'ready' && plans.length === 0 && <p style={hintSt}>{t('plans_empty')}</p>}
          {plansStatus === 'ready' && plans.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13, cursor: 'pointer', fontWeight: 600, paddingBottom: 4, borderBottom: '1px solid var(--gd-card-border, #eee)' }}>
                <input
                  ref={selectAllRef}
                  type="checkbox"
                  checked={allPlansSelected}
                  onChange={(e) => toggleSelectAllPlans(e.target.checked)}
                />
                {t('select_all')}
              </label>
              {plans.map((p) => {
                const secondary = formatPlanSecondaryInfo(p);
                return (
                  <div key={p.id} style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13, flexWrap: 'wrap' }}>
                  <label style={{ display: 'flex', gap: 8, alignItems: 'center', cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={plansDraft.includes(p.id)}
                      onChange={(e) => {
                        const on = e.target.checked;
                        setPlansDraft((prev) => on ? [...prev, p.id] : prev.filter((id) => id !== p.id));
                        if (!on) setDefaultPlansDraft((prev) => prev.filter((id) => id !== p.id));
                      }}
                    />
                    <span>{p.name}</span>
                    {secondary && <span style={{ color: '#999', fontSize: 12 }}>({secondary})</span>}
                  </label>
                    {/* #4331: each selected Plan has its own Apply by default. */}
                    {plansDraft.includes(p.id) && (
                      <label style={{ display: 'inline-flex', gap: 6, alignItems: 'center', marginLeft: 'auto', fontSize: 12, cursor: 'pointer' }}>
                        <input
                          type="checkbox"
                          checked={defaultPlansDraft.includes(p.id)}
                          disabled={checkingDefaultPlanId === p.id}
                          onChange={(e) => { void toggleApplyByDefault(p.id, e.target.checked); }}
                        />
                        {checkingDefaultPlanId === p.id ? t('apply_by_default_checking') : t('apply_by_default')}
                      </label>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
        )}
      </>
    );
  }

  // #1387: Billing & Duration, the Membership-Plan-specific block of the main
  // form rendered inside the Membership Plan Promotion section.
  function renderPlanScopeFields() {
    return (
      <>
        {/* Billing & Duration — #1135: the Free / Paid / Pre-paid / Bonus months
            are the span of the Membership Fee Promotion and of the Promotion's
            own Membership Fee Simulation (`promotionTimeline.ts`); they decide
            nothing about a granted Product, whose coverage is its own grant's
            Duration. So the section is absent — not disabled — for a Product
            Promotion, exactly as #926 left Suitable Membership Plans and the
            Membership Fee Promotion. The stored months are untouched: the draft
            still carries them, so a save while the target is a Product writes
            them back unchanged and switching the target back shows them again. */}
        {targetsMembershipPlan(editForm.applies_to) && (
        <div style={billingDurationSt}>
          <CardSectionHeader title={t('section_billing_duration')} />
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr 1fr', gap: '0 16px' }}>
            <div>
              <label style={inlineLabelSt}>{t('label_free_months')}</label>
              <input type="number" min="0" value={editForm.free_months} onChange={(e) => setEditForm({ ...editForm, free_months: e.target.value })} style={inlineInputSt} placeholder="0" />
            </div>
            <div>
              <label style={inlineLabelSt}>{t('label_paid_months')}</label>
              <input type="number" min="0" value={editForm.paid_months} onChange={(e) => setEditForm({ ...editForm, paid_months: e.target.value })} style={inlineInputSt} placeholder="0" />
            </div>
            <div>
              <label style={inlineLabelSt}>{t('label_pay_beforehand_months')}</label>
              <input type="number" min="0" value={editForm.pay_beforehand_months} onChange={(e) => setEditForm({ ...editForm, pay_beforehand_months: e.target.value })} style={inlineInputSt} placeholder="0" />
            </div>
            <div>
              <label style={inlineLabelSt}>{t('label_bonus_months')}</label>
              <input type="number" min="0" value={editForm.bonus_months} onChange={(e) => setEditForm({ ...editForm, bonus_months: e.target.value })} style={inlineInputSt} placeholder="0" />
            </div>
          </div>
        </div>
        )}

      </>
    );
  }

  // Membership Fee Benefits (#551) — the item is hardcoded, never selectable.
  // #627: controls only; the section shell owns the title and Edit/Save/Cancel.
  // #814: Duration, Action, Value — the Quantity / Every / Unit columns it
  // inherited from the Period Benefits shape are gone, and #3880 removed Enabled
  // and placed the three fields right beside the Membership Fee label.
  function renderMembershipFeeEditor(promoId: number) {
    // #3777: the Duration is the benefit's own, counted in the assigned plan's billing periods, and
    // no longer bounded by the Promotion's Free / Paid / Bonus timeline (the engine still stops it
    // where a configured timeline ends).
    return (
      <>
      {mfDraft && (
        <div style={mfGridSt}>
          <span style={colHeaderSt}>{t('col_benefit_type')}</span>
          <span style={colHeaderSt}>{t('col_mf_duration')}</span>
          <span style={colHeaderSt}>{t('col_action')}</span>
          <span style={colHeaderSt}>{t('col_value')}</span>
          {(() => {
            const mfAction = mfDraft.action ?? 'no_benefit';
            const mfNeedsValue = ['percentage_discount', 'fixed_discount', 'fixed_price'].includes(mfAction);
            return (
              <div style={{ display: 'contents' }}>
                <span style={{ fontSize: 13 }}>{membershipFeeName}</span>
                {/* #899: a selector, not a free-text number. #3777: its options are every
                    Duration the API accepts (1..MAX_MEMBERSHIP_FEE_DURATION_PERIODS, plus "—" for the
                    whole Promotion), independent of the Promotion's timeline. */}
                <select
                  value={mfDraft.duration_months ?? ''}
                  onChange={(e) => updateMfDraft({
                    duration_months: e.target.value ? parseInt(e.target.value, 10) : null,
                  })}
                  title={t('mf_duration_hint')}
                  style={{ ...inlineSelectSt, width: '100%' }}
                >
                  <option value="">—</option>
                  {mfDurationOptions().map((n) => (
                    <option key={n} value={n}>{n}</option>
                  ))}
                </select>
                <select
                  value={mfAction}
                  onChange={(e) => updateMfDraft({ action: e.target.value, value: '' })}
                  style={inlineSelectSt}
                >
                  {CHARGE_ACTIONS.map((a) => (
                    <option key={a} value={a}>{t(`cb_action_${a}` as any)}</option>
                  ))}
                </select>
                {mfNeedsValue ? (
                  <input
                    type="number" min="0" max={mfAction === 'percentage_discount' ? 100 : undefined} step="0.01"
                    value={mfDraft.value ?? ''}
                    onChange={(e) => updateMfDraft({ value: e.target.value })}
                    placeholder="0"
                    style={{ width: 70, padding: '6px 8px', borderRadius: 4, border: '1px solid #ccc', fontSize: 12 }}
                  />
                ) : <span />}
              </div>
            );
          })()}
        </div>
      )}
      </>
    );
  }

  // Read-only counterpart of renderMembershipFeeEditor (#627).
  // #3775: it shows the configured row whatever its action — "No promotion"
  // included — exactly as the editor does, so staff read the stored value
  // without entering Edit mode. A Promotion with no stored row reads as the
  // editor's own default.
  function renderMembershipFeeView(stored: MembershipFeeBenefit | null) {
    const mf = effectiveMembershipFee(stored ?? defaultMfDraft());
    const action = mf.action ?? 'no_benefit';
    // #3880: the same columns as the editor, packed beside the label rather than spread across
    // the card, and no Enabled column.
    return (
      <table style={{ width: 'auto', borderCollapse: 'collapse', fontSize: 13 }}>
        <thead>
          <tr>
            <th style={thSt}>{t('col_benefit_type')}</th>
            <th style={thSt}>{t('col_mf_duration')}</th>
            <th style={thSt}>{t('col_action')}</th>
            <th style={thSt}>{t('col_value')}</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td style={tdSt}>{membershipFeeName}</td>
            <td style={tdSt}>{mf.duration_months ?? '—'}</td>
            <td style={tdSt}>{t(`cb_action_${action}` as any)}</td>
            <td style={tdSt}>{mf.value ?? '—'}</td>
          </tr>
        </tbody>
      </table>
    );
  }

  // ─── Section shells (#627) ────────────────────────────────────────────────

  // A section header: its title plus, only while the card is in Edit mode and
  // this section's own editor is closed, its Edit button (#897 — the caller
  // passes `null` for it in every other state, so a read-only expanded card
  // carries no Edit affordance at all). Only one section can be open at a time,
  // so every other section's button is disabled while one is.
  //
  // #963: the row is the shared `CardSectionHeader`, so the action sits
  // immediately after the title instead of at the far right of the card, and
  // `actions` carries the Save/Cancel pair of whichever section is open —
  // `onEdit` and `actions` are the two states of one slot, never both at once.
  function renderSectionHeader(titleKey: string, onEdit: (() => void) | null, actions?: React.ReactNode) {
    const disabled = !canWrite || sectionEditBusy;
    // A section with neither hands the header no actions at all, so a read-only
    // card renders the title and nothing beside it.
    const slot = onEdit
      ? (
        <SectionEditButton
          label={t('edit')}
          onClick={onEdit}
          disabled={disabled}
          title={!canWrite ? readOnlyTitle : sectionEditBusy ? t('edit_busy_hint') : undefined}
        />
      )
      : actions ?? null;
    return <CardSectionHeader title={t(titleKey as any)} actions={slot} />;
  }

  // #963 — a section-level editor's Save/Cancel pair, for that section's own
  // header. The buttons, their handlers, the `disabled`-while-saving state and
  // the labels are `renderSectionActions`' unchanged; what moved is where they
  // are rendered, so a section whose editor is open still says which section it
  // is. The error line stays in the body, under the fields it belongs to.
  function sectionHeaderActions(onSave: () => void, onCancel: () => void) {
    return (
      <>
        <button onClick={onCancel} style={btnSmall('#888')}>{t('cancel')}</button>
        <button onClick={onSave} disabled={editSaving} style={primaryBtnSmall()}>
          {editSaving ? t('saving') : t('save_changes')}
        </button>
      </>
    );
  }

  // #2493 — the Session / One-off / Periodical sections' pair, rendered as the
  // last element of the open editor (after the fields and `+ Add`).
  function sectionBottomActions(onSave: () => void, onCancel: () => void) {
    return (
      <div style={{ ...inlineActionsRowStyle, marginTop: 16 }}>
        <button onClick={onCancel} style={btnSmall('#888')}>{t('cancel')}</button>
        <button onClick={onSave} disabled={editSaving} style={primaryBtnSmall()}>
          {editSaving ? t('saving') : t('save_changes')}
        </button>
      </div>
    );
  }

  // That pair's error line, on its own: a failed section save reports itself
  // under the fields, never under the main form (#897).
  function renderSectionError(error: string | null) {
    return error ? <p style={{ margin: '16px 0 0', fontSize: 13, color: '#c0392b' }}>{error}</p> : null;
  }

  // Save / Cancel for the **main** Promotion configuration — the card's own
  // form, and the one pair that is not a subsection's. It stays at the end of
  // the fields it commits (#963 moved the *subsection* actions into their
  // headers; the main form is the card's form, not a subsection with a
  // contextual action), and it renders its own error there, so a failed main
  // save never prints its message under a Benefit section.
  function renderSectionActions(onSave: () => void) {
    return (
      <>
        {editError && <p style={{ margin: '16px 0 0', fontSize: 13, color: '#c0392b' }}>{editError}</p>}
        <div style={{ ...inlineActionsRowStyle, marginTop: 16 }}>
          <button onClick={cancelEdit} style={btnSmall('#888')}>{t('cancel')}</button>
          <button onClick={onSave} disabled={editSaving} style={primaryBtnSmall()}>
            {editSaving ? t('saving') : t('save')}
          </button>
        </div>
      </>
    );
  }

  function renderProductBenefitSection(promo: Promo, cfg: (typeof PRODUCT_BENEFIT_SECTIONS)[number]) {
    const editing = isEditingSection(promo.id, cfg.section);
    return (
      <div key={cfg.section} style={subSectionSt}>
        {renderSectionHeader(
          cfg.titleKey,
          isEditingCard(promo.id) && !editing ? () => enterSectionEdit(promo, cfg.section) : null,
        )}
        {editing ? (
          <>
            {renderProductBenefitEditor({
              addKey: cfg.addKey,
              draft: productSectionDraft(cfg.section),
              setDraft: productSectionSetDraft(cfg.section),
              categoryItems: productSectionItems(cfg.section),
              showFrequency: cfg.showFrequency,
              quantityColumn: cfg.quantityColumn,
            })}
            {renderSectionError(sectionError)}
            {/* #2493: Save / Cancel close the editor, after the + Add button. */}
            {sectionBottomActions(() => handleSaveBenefitSection(promo.id, cfg.section), cancelSectionEdit)}
          </>
        ) : renderProductBenefitView(
          cfg.emptyKey, productSectionSaved(promo.id, cfg.section), cfg.showFrequency,
          cfg.quantityColumn,
        )}
      </div>
    );
  }

  function renderMembershipFeeSection(promo: Promo) {
    const editing = isEditingSection(promo.id, 'membership_fee');
    const cardEditing = isEditingCard(promo.id);
    return (
      <div style={subSectionSt}>
        {renderSectionHeader(
          'section_membership_fee_benefits',
          cardEditing && !editing ? () => enterSectionEdit(promo, 'membership_fee') : null,
          editing
            ? sectionHeaderActions(() => handleSaveBenefitSection(promo.id, 'membership_fee'), cancelSectionEdit)
            : null,
        )}
        {editing ? (
          <>
            {renderMembershipFeeEditor(promo.id)}
            {renderSectionError(sectionError)}
          </>
        ) : renderMembershipFeeView(cachedMf[promo.id] ?? null)}
        {/* #1387: Billing & Duration belongs to this section; it follows the
            card's Edit mode and its main Save. Suitable Membership Plans moved
            under Applies To (#3775). */}
        {cardEditing ? renderPlanScopeFields() : renderPlanScopeView(promo)}
      </div>
    );
  }

  // #1711 — the Promotion's image. Read-only outside Edit mode; in it the
  // control acts on the server straight away (`POST`/`DELETE
  // /promotions/:id/image`), so the surrounding PUT neither carries nor can
  // undo it. The create form holds the picked file until the Promotion exists.
  function renderMediaSection(promo: Promo | null) {
    return (
      <>
        <CardSectionHeader title={t('section_media')} />
        <div style={{ margin: '6px 0 10px' }}>
          {promo === null ? (
            <MemberImageField
              target={{ kind: 'staged', file: stagedImage, onFile: setStagedImage }}
              label={(key) => t(key as any)}
            />
          ) : isEditingCard(promo.id) ? (
            <MemberImageField
              target={{
                kind: 'immediate',
                memberId: promo.id,
                basePath: '/promotions',
                imageUrl: promo.image_url ?? null,
                stamp: promo.modified_at,
                onChanged: (updated) => {
                  setRows((prev) => prev.map((p) => (p.id === promo.id ? { ...p, ...(updated as Promo) } : p)));
                },
                retry: imageRetry?.promotionId === promo.id ? imageRetry : null,
                onRetryConsumed: () => setImageRetry(null),
              }}
              disabled={!canWrite}
              disabledTitle={readOnlyTitle}
              label={(key) => t(key as any)}
            />
          ) : (
            <MemberImagePreview
              src={memberImagePreviewSrc(promo.image_url ?? null, promo.modified_at)}
              emptyLabel={t('image_none')}
            />
          )}
        </div>
      </>
    );
  }

  // ─── Expanded card (#627, #897) ───────────────────────────────────────────
  // One body for both states: each section renders itself either read-only or
  // in edit mode, so the Promotion is never editable as a whole. Expanding the
  // card reads it — every editor in here, the main configuration's included, is
  // behind `⋮ → Edit`.
  // #4017: the Status control is the two-state toggle in the expanded card's
  // top-right corner — Active / Inactive, the values the dropdown it replaced
  // offered, drawn in the Theme's toggle colours (#4019: the green/grey convention
  // is the status chip's, never the toggle's). On a saved Promotion choosing one persists it at once through the
  // existing `PUT /promotions/:id` (a status-only body, so nothing else moves; the
  // server still re-decides Active vs Expired from the End Date, #3751); on the
  // create row it only sets the draft the create `POST` sends.
  function renderStatusToggleRow(value: PromotionLifecycleStatus, onChange: (next: PromotionLifecycleStatus) => void, disabled: boolean) {
    return (
      <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: 8 }}>
        <StatusToggle
          tone="theme"
          ariaLabel={t('label_lifecycle_status')}
          options={LIFECYCLE_EDIT_STATUSES.map((s) => ({ value: s, label: tStatus(s) }))}
          value={value}
          onChange={(next) => onChange(next as PromotionLifecycleStatus)}
          disabled={disabled}
          title={!canWrite ? readOnlyTitle : undefined}
        />
      </div>
    );
  }

  async function handleStatusChange(promo: Promo, next: PromotionLifecycleStatus) {
    setStatusSaving(promo.id);
    try {
      const updated = await apiFetch<Promo>(`/promotions/${promo.id}`, {
        method: 'PUT',
        body: JSON.stringify({ lifecycle_status: next }),
      });
      setRows((prev) => prev.map((p) => (p.id === promo.id ? { ...p, lifecycle_status: updated.lifecycle_status, modified_at: updated.modified_at } : p)));
      // An open Edit form keeps sending its own status on Save; keep it in step
      // so saving the other fields does not put the old status back.
      if (isEditingCard(promo.id)) setEditForm((f) => ({ ...f, lifecycle_status: updated.lifecycle_status }));
    } catch (err: any) {
      toast(inactiveProductsMessage(err, 'promotion', tDeps) ?? err.message ?? t('error_generic'), 'error');
    } finally {
      setStatusSaving(null);
    }
  }

  function renderExpandedSection(promo: Promo) {
    const editing = isEditingCard(promo.id);
    return (
      <div style={{ padding: '16px 20px', borderTop: '1px solid var(--gd-card-border, #eee)' }}>
        {renderStatusToggleRow(promo.lifecycle_status, (next) => handleStatusChange(promo, next), !canWrite || statusSaving === promo.id)}
        {editing
          ? renderMainFields()
          : renderMainView(promo)}

        {/* #3775: Suitable Membership Plans immediately below Applies To. */}
        {editing ? renderSuitablePlansFields() : renderSuitablePlansView(promo)}

        {renderMediaSection(promo)}

        {/* #3775: Membership Plan Promotion above Session Promotion. */}
        {cardTargetsMembershipPlan(promo) && renderMembershipFeeSection(promo)}

        {/* #626: the Charge Benefits section was removed from the Promotion
            editor. Promotion benefits are configured only through the
            Session / One-off / Periodical and Membership Fee sections below. */}
        {/* #926: the Membership Plan Promotion (rendered above, #3775) is
            absent — not disabled — for a Product Promotion; the stored
            benefit row comes back if the target is switched back. */}
        {PRODUCT_BENEFIT_SECTIONS.map((cfg) => (
          <Fragment key={cfg.section}>{renderProductBenefitSection(promo, cfg)}</Fragment>
        ))}

        {/* The two projections, always read-only and kept last. They answer
            different questions: the Example Timeline is one row per period of
            the Promotion's own Free / Paid / Bonus timeline (the Membership Fee
            Promotion's own span), while the Billing Event Simulation below it
            is one group per billing *date* over the Products the
            Promotion affects. Neither replaces the other (#922).

            #1135: the first is a Membership Fee projection, so it is absent for
            a Product Promotion; the second is about the Products themselves and
            stays for both targets. */}
        {cardTargetsMembershipPlan(promo) && renderTimeline()}
        {renderBillingEventSimulation(promo)}

        {/* #2492: the global Save / Cancel close the whole editor. */}
        {editing && renderSectionActions(() => handleSaveMain(promo.id))}
      </div>
    );
  }

  // The new-Promotion row: no id yet, so creation stays one form covering the
  // main configuration and every Benefit section, with a single Save/Cancel.
  function renderCreateSection() {
    return (
      <div style={{ padding: '16px 20px', borderTop: '1px solid var(--gd-card-border, #eee)' }}>
        {renderStatusToggleRow(editForm.lifecycle_status, (next) => setEditForm({ ...editForm, lifecycle_status: next }), !canWrite)}
        {renderMainFields()}
        {renderSuitablePlansFields()}
        {renderMediaSection(null)}
        {targetsMembershipPlan(editForm.applies_to) && (
          <div style={subSectionSt}>
            {renderSectionHeader('section_membership_fee_benefits', null)}
            {renderMembershipFeeEditor(NEW_ID)}
            {renderPlanScopeFields()}
          </div>
        )}
        {PRODUCT_BENEFIT_SECTIONS.map((cfg) => (
          <Fragment key={cfg.section}>
            <div style={subSectionSt}>
              {renderSectionHeader(cfg.titleKey, null)}
              {renderProductBenefitEditor({
                addKey: cfg.addKey,
                draft: productSectionDraft(cfg.section),
                setDraft: productSectionSetDraft(cfg.section),
                categoryItems: productSectionItems(cfg.section),
                showFrequency: cfg.showFrequency,
                quantityColumn: cfg.quantityColumn,
              })}
            </div>
          </Fragment>
        ))}
        {targetsMembershipPlan(editForm.applies_to) && renderTimeline()}
        {renderSectionActions(handleCreate)}
      </div>
    );
  }

  // #1387: read-only counterpart of Billing & Duration, rendered inside the
  // Membership Plan Promotion section.
  function renderPlanScopeView(promo: Promo) {
    const target = promotionTargetOrDefault(promo.applies_to);
    const free = promo.free_months ?? 0;
    const paid = promo.paid_months ?? 0;
    const payBeforehand = promo.pay_beforehand_months ?? 0;
    const bonus = promo.bonus_months ?? 0;
    return (
      <>
        {/* Billing & Duration summary — #1135: Membership-Plan-specific, so
            absent for a Product Promotion exactly as it is in the form above. */}
        {targetsMembershipPlan(target) && (free > 0 || paid > 0 || bonus > 0) && (
          <div style={billingDurationSt}>
            <CardSectionHeader title={t('section_billing_duration')} />
            {/* #879: the look of this summary now lives in the shared
                component, so the Membership Plan card renders the same one.
                Which items appear stays the Promotion's own decision — an
                unconfigured month count is simply omitted here. */}
            <BillingDurationSummary
              items={billingDurationItems([
                free > 0 && { key: 'free_months', label: t('label_free_months'), value: free },
                paid > 0 && { key: 'paid_months', label: t('label_paid_months'), value: paid },
                payBeforehand > 0 && { key: 'pay_beforehand_months', label: t('label_pay_beforehand_months'), value: payBeforehand },
                bonus > 0 && { key: 'bonus_months', label: t('label_bonus_months'), value: bonus },
              ])}
            />
          </div>
        )}

      </>
    );
  }

  // #3775: read-only counterpart of renderSuitablePlansFields.
  function renderSuitablePlansView(promo: Promo) {
    const associatedPlans = cachedPlans[promo.id] ?? [];
    const target = promotionTargetOrDefault(promo.applies_to);
    return (
      <>
        {/* #926: Membership-Plan-specific, so absent for a Product
            Promotion exactly as it is in the form above. */}
        {targetsMembershipPlan(target) && (
        <div style={nestedSt}>
          <CardSectionHeader title={t('section_suitable_plans')} />
          {associatedPlans.length === 0
            ? <p style={hintSt}>{t('no_suitable_plans_selected')}</p>
            // Renders directly off GET /promotions/:id/plans' own {id, name}
            // rows (source of truth) rather than resolving against the
            // active-only `plans` list, so a plan that has since gone
            // inactive still shows its real name instead of "#<id>" (#554).
            : associatedPlans.map((p) => (
                <p key={p.id} style={{ margin: '2px 0', fontSize: 13 }}>
                  {p.name}
                  {p.apply_by_default && <span style={{ color: '#999', fontSize: 12 }}> ({t('applies_by_default')})</span>}
                </p>
              ))}
        </div>
        )}

      </>
    );
  }

  function renderMainView(promo: Promo) {
    const associatedPlans = cachedPlans[promo.id] ?? [];
    const target = promotionTargetOrDefault(promo.applies_to);
    const targetLabelKey = PROMOTION_TARGET_OPTIONS.find((o) => o.value === target)!.labelKey;

    const free = promo.free_months ?? 0;
    const paid = promo.paid_months ?? 0;
    const payBeforehand = promo.pay_beforehand_months ?? 0;
    const bonus = promo.bonus_months ?? 0;

    return (
      <>
        {/* #2410: General, the read-only half of renderMainFields — same grid,
            same order, values in place of the controls. */}
        <CardSectionHeader title={t('section_general')} />
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0 16px' }}>
          <div style={{ gridColumn: '1 / -1', marginBottom: 12 }}>
            <label style={inlineLabelSt}>{t('label_name')}</label>
            <p style={{ margin: 0, fontSize: 14 }}>{promo.name}</p>
          </div>
          <div style={{ gridColumn: '1 / -1', marginBottom: 12 }}>
            <label style={inlineLabelSt}>{t('label_description')}</label>
            <p style={{ margin: 0, fontSize: 14, whiteSpace: 'pre-wrap' }}>{promo.description || '—'}</p>
          </div>
          <div style={{ marginBottom: 12 }}>
            <label style={inlineLabelSt}>{t('label_starts')}</label>
            <p style={{ margin: 0, fontSize: 14 }}>{iso(promo.starts_at) || '—'}</p>
          </div>
          <div style={{ marginBottom: 12 }}>
            <label style={inlineLabelSt}>{t('label_ends')}</label>
            <p style={{ margin: 0, fontSize: 14 }}>{iso(promo.ends_at) || '—'}</p>
          </div>
          <div style={{ marginBottom: 12 }}>
            <label style={inlineLabelSt}>{t('label_lifecycle_status')}</label>
            <StatusBadge status={promo.lifecycle_status} label={tStatus(promo.lifecycle_status)} />
          </div>
          <div style={{ marginBottom: 12 }}>
            <label style={inlineLabelSt}>{t('label_enrollment_status')}</label>
            <p style={{ margin: 0, fontSize: 14 }}>{tStatus(promotionEnrollmentOrDefault(promo.enrollment_status))}</p>
          </div>
          <div style={{ marginBottom: 12 }}>
            <label style={inlineLabelSt}>{t('label_stackable')}</label>
            <p style={{ margin: 0, fontSize: 14 }}>{promo.stackable ? t('yes') : t('no')}</p>
            <label style={{ ...inlineLabelSt, marginTop: 8 }}>{t('label_only_applicable_for_new_members')}</label>
            <p style={{ margin: 0, fontSize: 14 }}>{promo.only_applicable_for_new_members ? t('yes') : t('no')}</p>
          </div>
        </div>

        {/* #926: read-only, because `⋮ → Edit` is the single entry point into
            everything this card configures — the same field the radio group
            writes, shown as a value. */}
        <div style={subSectionSt}>
          <CardSectionHeader title={t('section_applies_to')} />
          <p style={{ margin: '2px 0', fontSize: 13 }}>{t(targetLabelKey as any)}</p>
        </div>

      </>
    );
  }

  // ─── Card header (Cards view, #1831) ────────────────────────────────────────

  // #3819: the compact row's and card's Public / Staff Only badge.
  function renderEnrollmentBadge(promo: Promo) {
    return (
      <StatusBadge
        status={promotionEnrollmentBadgeStatus(promo.enrollment_status)}
        label={tStatus(promotionEnrollmentOrDefault(promo.enrollment_status))}
      />
    );
  }

  // The closed card. The expanded body below it is the list row's own
  // (renderExpandedSection), so the two views cannot drift.
  function renderCardHeader(promo: Promo, isExpanded: boolean, menuItems: ContextMenuItem[], dragHandle: React.ReactNode) {
    const image = promo.image_url;
    return (
      <div style={{ display: 'flex', flexDirection: 'column' }}>
        {image && imageButton(promo, <CardSquareImage src={image} alt={promo.name} version={promo.modified_at} placeholder={null} />, { width: '100%' })}
        <div style={{ padding: '12px 16px', display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            {dragHandle}
            {!image && <MemberAvatar name={promo.name} imageUrl={null} stamp={promo.modified_at} size={40} />}
            <div style={{ flex: 1, minWidth: 0, fontWeight: 600, fontSize: 16, overflowWrap: 'anywhere' }}>{promo.name}</div>
            <div onClick={(e) => e.stopPropagation()}>
              <ContextMenu items={menuItems} ariaLabel={`Actions for ${promo.name}`} />
            </div>
          </div>
          <div
            title={promo.description ?? undefined}
            style={{ fontSize: 13, color: '#888', display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}
          >
            {promo.description || '—'}
          </div>
          <div style={{ fontSize: 13, color: 'var(--gd-text-secondary, #666)' }}>
            {iso(promo.starts_at)} → {iso(promo.ends_at)}
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
            {renderEnrollmentBadge(promo)}
            <StatusBadge status={promo.lifecycle_status} label={tStatus(promo.lifecycle_status)} />
          </div>
        </div>
        <button
          type="button"
          aria-expanded={isExpanded}
          onClick={() => toggleExpand(promo.id)}
          style={{
            display: 'flex', justifyContent: 'space-between', alignItems: 'center', width: '100%',
            padding: '10px 16px', background: 'none', border: 'none', cursor: 'pointer', fontSize: 13,
            borderTop: '1px solid var(--gd-card-border, #eee)', color: 'inherit',
          }}
        >
          <span>{isExpanded ? t('hide_all_attributes') : t('show_all_attributes')}</span>
          <span aria-hidden style={{ transform: isExpanded ? 'rotate(180deg)' : 'none', transition: 'transform 0.15s' }}>▾</span>
        </button>
      </div>
    );
  }

  function renderRow(promo: Promo, dragHandle: React.ReactNode = null) {
    const isExpanded = editingId === promo.id || expandedId === promo.id;

    // #627 + #897: the context-menu Edit action is the single entry point into
    // everything this card can edit — the main Promotion configuration opens as
    // a form and each Benefit section's own Edit button appears with it. It is
    // disabled while a section of a card is already being edited, so it can
    // never silently discard that section's unsaved draft.
    const editDisabled = !canWrite || sectionEditBusy;
    const menuItems: ContextMenuItem[] = [
      {
        kind: 'edit' as const, label: t('edit'),
        onClick: () => enterEdit(promo),
        disabled: editDisabled,
        title: !canWrite ? readOnlyTitle : sectionEditBusy ? t('edit_busy_hint') : readOnlyTitle,
      },
      { label: t('duplicate'), onClick: () => handleDuplicate(promo), disabled: !canWrite, title: readOnlyTitle },
      { kind: 'delete' as const, label: t('delete'), onClick: () => setDeleting(promo), danger: true, disabled: !canWrite, title: readOnlyTitle },
      { kind: 'details' as const, label: t('details'), onClick: () => setDetailFor(promo) },
    ];

    return (
      <div key={promo.id} id={`promotion-card-${promo.id}`} style={cardSt}>
        {view === 'cards' ? renderCardHeader(promo, isExpanded, menuItems, dragHandle) : (
        <div className={LIST_GRID_ROW_CLASS} style={rowSt} onClick={() => toggleExpand(promo.id)}>
          <div className={CELL_CLASS.drag} onClick={(e) => e.stopPropagation()}>{dragHandle}</div>
          <div className={CELL_CLASS.name} title={promo.name} style={{ fontWeight: 600, fontSize: 15, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {(promo.image_thumbnail_url || promo.image_url) && (
              <span style={{ display: 'inline-flex', verticalAlign: 'middle', marginRight: 8 }}>
                {imageButton(promo, <MemberAvatar name={promo.name} imageUrl={promo.image_thumbnail_url ?? promo.image_url} stamp={promo.modified_at} size={28} />)}
              </span>
            )}
            {promo.name}
          </div>
          <div className={CELL_CLASS.description} style={{ fontSize: 13, color: '#666', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {truncate(promo.description)}
          </div>
          <div className={CELL_CLASS.created_by} style={{ fontSize: 13, color: '#555', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {promo.created_by ?? '—'}
          </div>
          <div className={CELL_CLASS.created_at} style={{ fontSize: 13, color: '#888' }}>{iso(promo.created_at)}</div>
          <div className={CELL_CLASS.starts} style={{ fontSize: 13, color: '#888' }}>{iso(promo.starts_at)}</div>
          <div className={CELL_CLASS.ends} style={{ fontSize: 13, color: '#888' }}>{iso(promo.ends_at)}</div>
          <div className={CELL_CLASS.status}>
            <StatusBadge status={promo.lifecycle_status} label={tStatus(promo.lifecycle_status)} />
          </div>
          <div className={CELL_CLASS.enrollment}>
            {renderEnrollmentBadge(promo)}
          </div>
          <span className={CELL_CLASS.expand} style={{ fontSize: 13, color: '#aaa', display: 'inline-block', transform: isExpanded ? 'rotate(180deg)' : 'none', transition: 'transform 0.15s' }}>▾</span>
          <div className={CELL_CLASS.actions} onClick={(e) => e.stopPropagation()}>
            <ContextMenu items={menuItems} />
          </div>
        </div>
        )}
        {isExpanded ? renderExpandedSection(promo) : null}
      </div>
    );
  }

  // ─── Display order (#4491) ─────────────────────────────────────────────────
  // The order staff set by dragging, persisted by the API and read wherever
  // Promotions are offered to apply (the Admin's pickers, the Members App). The
  // page shows the new order at once and re-reads the list if the save is
  // refused. A filtered view sends only the rows it shows; the API reorders
  // them inside their own slots.
  const reorderable = canWrite;
  async function handleReorder(orderedIds: number[]) {
    const byId = new Map(rows.map((r) => [r.id, r]));
    setRows(orderedIds.map((id) => byId.get(id)!).filter(Boolean));
    try {
      await apiFetch('/promotions/order', { method: 'PUT', body: JSON.stringify({ order: orderedIds }) });
    } catch (err: any) {
      toast(err.message ?? t('error_generic'));
      await load();
    }
  }
  const rowIds = rows.map((r) => r.id);
  const renderSortableRow = (promo: Promo) => (
    <SortableItem key={promo.id} id={promo.id} enabled={reorderable} label={t('drag_to_reorder')} style={{ minWidth: 0 }}>
      {(handle) => renderRow(promo, handle)}
    </SortableItem>
  );

  function renderNewRow() {
    return (
      <div key="new" style={{ ...cardSt, borderColor: '#6c63ff' }}>
        <div className={LIST_GRID_ROW_CLASS} style={rowSt}>
          {LIST_COLUMNS.map((col) => (
            <div key={col.key} className={CELL_CLASS[col.key]}
              style={col.key === 'name' ? { fontWeight: 600, fontSize: 15, color: '#6c63ff' } : undefined}>
              {col.key === 'name' ? t('add') : null}
            </div>
          ))}
        </div>
        {renderCreateSection()}
      </div>
    );
  }

  function renderHeader() {
    return (
      <div className={LIST_GRID_ROW_CLASS} style={headerBandSt}>
        {LIST_COLUMNS.map((col) => (
          <span key={col.key} className={CELL_CLASS[col.key]}>
            {col.labelKey ? t(col.labelKey) : null}
          </span>
        ))}
      </div>
    );
  }

  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 20, gap: 12, flexWrap: 'wrap' }}>
        <h1 style={{ margin: 0 }}>{t('title')}</h1>
        <button onClick={handleNew} title={readOnlyTitle} style={readOnlyStyle(primaryBtnStyle(), !canWrite)} disabled={!canWrite || hasNewRow}>{t('add')}</button>
      </div>

      {/* #3932: the Nutrition Plan Templates filter bar — the same two
          filters, labelled, with the Cards | List toggle on the right. */}
      <FilterBar>
        <FilterField label={t('filter_search')} htmlFor="promotions-search">
          <input
            id="promotions-search"
            type="search"
            value={searchInput}
            onChange={(e) => handleSearchChange(e.target.value)}
            placeholder={t('search_placeholder')}
            style={{ ...filterControlStyle, minWidth: 220 }}
          />
        </FilterField>
        <FilterField label={t('label_status')} htmlFor="promotions-status">
          <StatusFilter
            id="promotions-status"
            value={statusFilter}
            onChange={setStatusFilter}
            options={LIFECYCLE_FILTER_STATUSES.map((s) => ({ value: s, label: tStatus(s) }))}
            allLabel={tStatus('all')}
            style={filterControlStyle}
          />
        </FilterField>
        <div style={{ marginLeft: 'auto' }}>
          <ExerciseViewToggle value={view} onChange={setView} />
        </div>
      </FilterBar>

      {loading ? (
        <p style={{ color: '#888' }}>{t('loading')}</p>
      ) : (
        <>
          {rows.length === 0 && !hasNewRow && <p style={{ color: '#888' }}>{t('empty')}</p>}
          {(rows.length > 0 || hasNewRow) && view === 'cards' && (
            <>
              {hasNewRow && renderNewRow()}
              <SortableItems ids={rowIds} layout="grid" onReorder={handleReorder}>
                <CardGrid>{rows.map(renderSortableRow)}</CardGrid>
              </SortableItems>
            </>
          )}
          {(rows.length > 0 || hasNewRow) && view === 'list' && (
            /* The header band and the cards share LIST_GRID_COLUMNS and scroll
               together, so they cannot fall out of line, and a narrow viewport
               scrolls the list instead of the page (#1011). */
            <div className={listScrollerClass('collapse')} style={{ overflowX: 'auto' }}>
              <div className={LIST_MIN_WIDTH_CLASS} style={{ minWidth: LIST_MIN_WIDTH }}>
                {renderHeader()}
                {hasNewRow && renderNewRow()}
                <SortableItems ids={rowIds} layout="list" onReorder={handleReorder}>
                  {rows.map(renderSortableRow)}
                </SortableItems>
              </div>
            </div>
          )}
        </>
      )}

      <StaffOnlyMandatoryConflictDialog conflicts={enrollmentConflicts} onClose={() => setEnrollmentConflicts(null)} />

      <DefaultPromotionConflictDialog
        conflicts={defaultConflicts}
        onClose={() => setDefaultConflicts(null)}
        onOpenPromotion={(p) => {
          setDefaultConflicts(null);
          setDetailFor(rows.find((r) => r.id === p.id) ?? ({ id: p.id, name: p.name } as Promo));
        }}
      />

      <ConfirmDialog
        open={deleting !== null}
        message={t('confirm_delete')}
        confirmLabel={t('delete')}
        cancelLabel={t('cancel')}
        onConfirm={handleDelete}
        onCancel={() => setDeleting(null)}
      />

      {imageFor && (
        <PromotionImageModal
          name={imageFor.name}
          imageUrl={imageFor.image_url}
          version={imageFor.modified_at}
          onClose={() => setImageFor(null)}
          closeLabel={t('close')}
          noImageLabel={t('image_none')}
        >
          {PRODUCT_BENEFIT_SECTIONS.map((cfg) => (
            <div key={cfg.section} style={{ marginBottom: 16 }}>
              <CardSectionHeader title={t(cfg.titleKey as any)} />
              {renderProductBenefitView(
                cfg.emptyKey, productSectionSaved(imageFor.id, cfg.section), cfg.showFrequency,
                cfg.quantityColumn,
              )}
            </div>
          ))}
        </PromotionImageModal>
      )}

      {detailFor && (
        <PromotionDetailModal
          promotionId={detailFor.id}
          promotionName={detailFor.name}
          onClose={() => setDetailFor(null)}
        />
      )}
    </div>
  );
}

// ─── Styles ───────────────────────────────────────────────────────────────────

const cardSt: React.CSSProperties = { ...cardSurfaceStyle, marginBottom: 8, overflow: 'hidden' };
const rowSt: React.CSSProperties = {
  display: 'grid',
  gridTemplateColumns: LIST_GRID_COLUMNS,
  alignItems: 'center',
  padding: `12px ${ROW_PADDING_X}px`,
  gap: LIST_COLUMN_GAP,
  cursor: 'pointer',
};
// #3932: the Nutrition Plan Templates header band — its type and hairline
// (`sortableHeaderBandStyle`) over this list's own grid geometry.
const headerBandSt: React.CSSProperties = {
  display: 'grid',
  gridTemplateColumns: LIST_GRID_COLUMNS,
  alignItems: 'center',
  padding: `8px ${ROW_PADDING_X}px`,
  gap: LIST_COLUMN_GAP,
  marginBottom: 4,
  ...sortableHeaderBandStyle,
};
const inlineLabelSt: React.CSSProperties = { display: 'block', fontSize: 12, fontWeight: 600, color: '#888', marginBottom: 4, textTransform: 'uppercase', letterSpacing: '0.04em' };
const inlineInputSt: React.CSSProperties = { width: '100%', padding: '8px 10px', borderRadius: 6, border: '1px solid #ccc', fontSize: 14, boxSizing: 'border-box', marginBottom: 12 };
const inlineSelectSt: React.CSSProperties = { ...inputControlColors, width: '100%', padding: '7px 10px', fontSize: 13, boxSizing: 'border-box', marginBottom: 8 };
// #1387: a block nested inside a section — grouped by the section's header, no second rule.
const nestedSt: React.CSSProperties = { paddingTop: 12, marginTop: 12, paddingLeft: 12, borderLeft: '2px solid var(--gd-card-border, #eee)' };
// #3880: Billing & Duration carries no vertical bar on its left.
const billingDurationSt: React.CSSProperties = { paddingTop: 12, marginTop: 12 };
// #3880: Duration, Action and Value sit right after the Membership Fee label.
const mfGridSt: React.CSSProperties = {
  display: 'grid', gridTemplateColumns: 'max-content 150px 180px 80px', justifyContent: 'start',
  gap: '3px 12px', alignItems: 'center',
};
const subSectionSt: React.CSSProperties = { paddingTop: 16, marginTop: 16, borderTop: '1px solid var(--gd-card-border, #eee)' };
const hintSt: React.CSSProperties = { color: '#aaa', fontSize: 13, margin: 0 };
const checkboxLabelSt: React.CSSProperties = { display: 'flex', gap: 8, alignItems: 'center', fontSize: 13, cursor: 'pointer' };
const colHeaderSt: React.CSSProperties = { fontSize: 11, fontWeight: 600, color: '#888', textTransform: 'uppercase', letterSpacing: '0.04em', paddingBottom: 2 };
const thSt: React.CSSProperties = { textAlign: 'left', padding: '6px 8px', color: '#888', fontWeight: 600, borderBottom: '1px solid #eee', fontSize: 12 };
const tdSt: React.CSSProperties = { padding: '6px 8px', borderBottom: '1px solid #f5f5f5', fontSize: 13 };
