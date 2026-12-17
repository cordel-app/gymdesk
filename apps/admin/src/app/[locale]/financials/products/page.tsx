'use client';

import React, { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useLocale } from 'next-intl';
import { useRouter } from 'next/navigation';
import { useApiClient } from '@/lib/apiClient';
import { MemberImageField, MemberImagePreview, memberImagePreviewSrc } from '@/components/MemberImageField';
import { useGym } from '@/context/GymContext';
import { useModuleAccess } from '@/lib/useModuleAccess';
import { useGymFormatSettings } from '@/lib/useGymFormatSettings';
import { formatGymDate, type GymFormatSettings } from '@/lib/gymFormat';
import { useToast } from '@/components/Toast';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { DependencyDialog, type DependencyReference, type ReferenceReport } from '@/components/DependencyDialog';
import { StaffOnlyMandatoryConflictDialog } from '@/components/StaffOnlyMandatoryConflictDialog';
import { staffOnlyMandatoryConflictsOf, type StaffOnlyMandatoryConflict } from '@/lib/promotionEnrollment';
import { ContextMenu, ContextMenuItem } from '@/components/ContextMenu';
import { CrudModal } from '@/components/CrudModal';
import { ViewAuditLogButton } from '@/components/ViewAuditLogButton';
import { DetailsModalField as ModalField, DetailsModalSection as ModalSection } from '@/components/DetailsModalFields';
import { FieldTranslationsModal, GlobeButton } from '@/components/exercises/FieldTranslationsModal';
import { localeLabel } from '@/lib/localeLabels';
import { profileEditLocale, profileFallbackText, setTextValue, textValues, type MultilingualLocale } from '@/lib/multilingualText';
import { ProfessionalServiceImageModal } from '@/components/professionalServices/ProfessionalServiceImageModal';
import { StatusFilter } from '@/components/StatusFilter';
import { StatusToggle } from '@/components/StatusToggle';
import { CardGrid } from '@/components/CardGrid';
import { ExerciseViewToggle, useExerciseViewMode } from '@/components/exercises/ExerciseViewToggle';
import { SortableItems, SortableItem } from '@/components/SortableItems';
import { customOrderReorderable } from '@/lib/displayOrder';
import { primaryBtnSmall, primaryBtnStyle, readOnlyStyle } from '@/components/ui';
// #974 §5: the list's own filter control (#724), so the search box and the Type
// filter follow the Theme's input pair instead of a hardcoded `#ccc`.
import { filterControlStyle } from '@/components/FilterBar';
import {
  cardMutedTextStyle,
  formControlStyle,
  formErrorStyle,
  formFieldLabelStyle,
  formHelpTextStyle,
  inlineActionsRowStyle,
  secondaryBtnSmall,
  secondaryBtnStyle,
} from '@/components/formChrome';
import {
  ProductLayout,
  productFlagsColumnStyle,
  productTextareaStyle,
  YesNoToggle,
  YesNoToggleValue,
  productValueStyle,
} from './ProductLayout';
import { ProductFlagRow } from './ProductFlagRow';
import {
  EMPTY_VALUE,
  PRODUCT_ENROLLMENT_STATUSES,
  PRODUCT_STATUSES,
  PRODUCT_TYPES,
  type ProductEnrollmentStatus,
  type ProductFormValues,
  type ProductStatus,
  DEFAULT_PRODUCT_STATUS_FILTER,
  type ProductType,
  type VisibleProductField,
  toProductFormValues,
  PRODUCT_TEXT_LOCALES,
  applyProductTextValues,
  productTextValues,
  type ProductTextField,
  type ProductTextLocales,
  shownProductText,
  PRODUCT_TRANSLATION_LOCALES,
  visibleProductSections,
  newProductFormValues,
  productFormErrorKey,
  toProductPayload,
  effectiveSharingType,
  sharingTypeFollowsService,
  productSharingLabelKey,
  selectedServicesSharingLabelKey,
  sharingTypeLockedToIndividual,
  onePerMemberChange,
  onlineProductChange,
  billingFrequencyChange,
  validityDaysEnabled,
  mandatoryOnlineChange,
  mandatoryChange,
  mandatoryOnlineDisabled,
  mandatoryDisabled,
} from './productProfile';
import { BILLING_FREQUENCY_NAMESPACE, billingFrequencyLabel } from '@/lib/billingFrequency';
import {
  ProductCardHeader,
  ProductListFrame,
  ProductListRow,
  ProductSortLabels,
  type ProductListText,
  fmtAmount,
  productCardStyle as cardStyle,
  productExpandedBodyStyle as expandedBodyStyle,
  productValueHintStyle as valueHintStyle,
} from '@/components/products/ProductListChrome';
import { ImportSystemProductsModal } from './ImportSystemProductsModal';
import { DEFAULT_PRODUCT_SORT, productListQuery, type ProductSortKey } from '@/components/products/productListSort';
import { nextSort, type ListSort } from '@/lib/listSort';
import { Frequency, frequencyOptions, legacyFrequencyLabelKey } from './productFrequency';
import {
  SESSION_ITEM_TYPE,
  SessionPackageNote,
  sessionPackageNote,
  sessionPackageNoteForForm,
  taxNoteKey,
} from './productPriceNotes';

// ─── Types ────────────────────────────────────────────────────────────────────

// #974: the three option sets live beside the field set that renders them
// (`productProfile.ts`), so the create card, the inline editor and the
// read-only card cannot offer or display different ones.
const TYPES = PRODUCT_TYPES;
const STATUSES = PRODUCT_STATUSES;
/** #4018 — the expanded card's top-right corner the Status toggle sits in. */
const statusCornerStyle: React.CSSProperties = { display: 'flex', flexDirection: 'row-reverse', marginBottom: 8 };
const ENROLLMENT_STATUSES = PRODUCT_ENROLLMENT_STATUSES;

type ItemType = ProductType;
type ItemStatus = ProductStatus;
type EnrollmentStatus = ProductEnrollmentStatus;

// #546: Professional Services only apply to Session-type ('sessions') items.
// #942: the literal itself lives in `productPriceNotes.ts`, which is what
// decides the "total price for N sessions" line, so the page cannot ask one
// question of one spelling and another of a second.
const SESSION_TYPE: ItemType = SESSION_ITEM_TYPE;

interface LinkedProfessionalService {
  id: number;
  name: string;
  is_system: number;
  sharing_type?: string;
}

interface Product {
  id: number;
  gym_id: string;
  charge_type_id: number | null;
  /** #2253: set when the Product was imported from a System Base Product. */
  base_product_id?: number | null;
  /** #3992: the API's answer to whether `⋮ → Delete` is offered (custom or imported). */
  deletable?: boolean;
  charge_type_code: string | null;
  charge_type_name: string | null;
  name: string;
  type: ItemType;
  units: number | null;
  status: ItemStatus;
  enrollment_status: EnrollmentStatus;
  is_system: number;
  /** #832: 0/1 from MySQL, like `is_system` — read through Boolean(). */
  mandatory: number;
  /** #1349: 0/1 from MySQL; a badge only, never derived from billing_frequency. */
  one_time_purchase?: number;
  one_per_member?: number;
  online_product?: number | boolean;
  mandatory_online?: number | boolean;
  sharing_type?: 'individual' | 'shared';
  /** #4557: a sessions Product's Sharing Type, read by the API from its linked service(s). */
  service_sharing_type?: 'individual' | 'family' | 'mixed' | null;
  description: string | null;
  translations?: Partial<Record<'es' | 'ca', { name: string; description: string | null }>>;
  display_name?: string;
  amount: string | null;
  currency: string;
  billing_frequency: Frequency | null;
  availability: string;
  notes: string | null;
  package_information: string | null;
  validity_days: number | null;
  tax_rate_id: number | null;
  tax_behavior: 'inclusive' | 'exclusive';
  tax_rate_name: string | null;
  tax_rate_percent: string | null;
  amount_excl_tax: number | null;
  amount_incl_tax: number | null;
  applied_tax_rate: number | null;
  professional_services: LinkedProfessionalService[];
  deleted_at: string | null;
  created_at: string;
  created_by: string | null;
  modified_at: string | null;
  modified_by: string | null;
  // #1715: the product's image (1080 WebP) and its 256 thumbnail.
  image_url?: string | null;
  image_thumbnail_url?: string | null;
}

// #974: the form's values and the row → values mapping are declared beside the
// field set, so a field added to the card cannot be left out of the form the
// context menu opens (#800).
type EditForm = ProductFormValues;

// #2948: the create card is the Edit form, so its draft is the same values
// plus the card's own saving state and error, and the image staged until the
// new row has an id to key it by (#1715).
type InlineNew = ProductFormValues & {
  image: Blob | null;
  saving: boolean;
  error: string | null;
};

interface TaxRate {
  id: number;
  name: string;
  rate_percent: string;
  status: 'active' | 'inactive';
  is_default?: number | boolean;
}

interface ProfessionalService {
  id: number;
  name: string;
  is_system: number;
  status: 'active' | 'inactive';
  /** #4493: the service's Sharing Type, from which a sessions Product's reads (#4557). */
  sharing_type?: string;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function fmtDate(iso: string | null, s: GymFormatSettings) {
  if (!iso) return '—';
  return formatGymDate(iso, s);
}

// ─── Page ─────────────────────────────────────────────────────────────────────

export default function ProductsPage() {
  const gymFmt = useGymFormatSettings();
  const t = useTranslations('products');
  const tDeps = useTranslations('dependencies');
  // #1128: a Product's Billing Frequency is labelled from the one namespace that
  // labels every billing frequency, so this page, a Membership Plan's benefit
  // row and an Assigned Plan card cannot name the same frequency three ways.
  const tFreq = useTranslations(BILLING_FREQUENCY_NAMESPACE);
  const tStatus = useTranslations('status');
  const locale = useLocale();
  const router = useRouter();
  const { apiFetch, uploadFetch } = useApiClient();
  const { activeGymId, activeGym, loading: gymLoading, isSuperadmin } = useGym();
  const { toast } = useToast();
  const [importOpen, setImportOpen] = useState(false);

  const isAdmin = isSuperadmin || activeGym?.role === 'admin';
  const { canRead, canWrite, readOnlyTitle } = useModuleAccess('FINANCIALS');

  const [items, setItems] = useState<Product[]>([]);
  const [taxRates, setTaxRates] = useState<TaxRate[]>([]);
  const [professionalServices, setProfessionalServices] = useState<ProfessionalService[]>([]);
  const [professionalServicesLoading, setProfessionalServicesLoading] = useState(true);
  const [loading, setLoading] = useState(true);
  const [typeFilter, setTypeFilter] = useState('');
  // #3987: the section opens on the Active Products; the filter is page state, so
  // leaving the section and coming back starts from Active again.
  const [statusFilter, setStatusFilter] = useState<string>(DEFAULT_PRODUCT_STATUS_FILTER);
  const [searchQ, setSearchQ] = useState('');
  // #3697 stage 6: the clicked header's column, sorted by the API.
  const [sort, setSort] = useState<ListSort<ProductSortKey>>(DEFAULT_PRODUCT_SORT.gym);
  const toggleSort = (key: ProductSortKey) => setSort((current) => nextSort(current, key));

  // #1832: Cards / List, the same saved choice Exercises, Activities and Promotions use.
  const [view, setView] = useExerciseViewMode();
  const [expanded, setExpanded] = useState<Set<number>>(new Set());
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editForm, setEditForm] = useState<EditForm | null>(null);
  // #2334: which field's translations modal is open, for which row.
  const tAll = useTranslations();
  const [langModal, setLangModal] = useState<{ field: ProductTextField; item: Product | null } | null>(null);
  const langLocales = PRODUCT_TEXT_LOCALES.map((c) => ({ code: c, label: localeLabel(c, (key) => tAll(key as any)) }));
  const textFieldLabel = (f: ProductTextField) => t(f === 'name' ? 'label_name' : 'label_description');
  // #3988: Name and Description read and open in the staff member's language
  // (`shownProductText()`); the edit and create forms edit their own language (`profileEditLocale()`, #4397), as
  // Membership Plans do (#3983). The main control edits the language chosen when
  // the form opened; the globe still opens every language.
  const shownName = (item: Product) => shownProductText(item, 'name', locale) || item.name;
  const shownDescription = (item: Product) => shownProductText(item, 'description', locale) || null;
  const [editTextLocale, setEditTextLocale] = useState<ProductTextLocales>({ name: 'en', description: 'en' });
  const [newTextLocale, setNewTextLocale] = useState<ProductTextLocales>({ name: 'en', description: 'en' });
  const globeRowStyle: React.CSSProperties = { display: 'flex', alignItems: 'center', gap: 4 };
  const [editSaving, setEditSaving] = useState(false);
  const [statusSavingId, setStatusSavingId] = useState<number | null>(null);
  const [editError, setEditError] = useState<string | null>(null);
  // #3620: a refused enrollment change (the Product is a Mandatory line of a Public Promotion).
  const [enrollmentConflicts, setEnrollmentConflicts] = useState<StaffOnlyMandatoryConflict[] | null>(null);

  const [inlineNew, setInlineNew] = useState<InlineNew | null>(null);

  const [details, setDetails] = useState<Product | null>(null);
  const [deleting, setDeleting] = useState<Product | null>(null);
  // #3992: the Exercises page's dependency warning — the live Plans and
  // Promotions configuring the Product, shown before a delete, never blocking it.
  const [depDialog, setDepDialog] = useState<{ entity: Product; refs: ReferenceReport } | null>(null);
  const [depBusy, setDepBusy] = useState(false);
  const [imageOf, setImageOf] = useState<Product | null>(null);

  useEffect(() => {
    if (gymLoading) return;
    if (!canRead) { router.replace(`/${locale}`); return; }
  }, [gymLoading, canRead]);

  useEffect(() => {
    if (!gymLoading && canRead) load();
  }, [activeGymId, gymLoading, typeFilter, statusFilter, sort]);

  useEffect(() => {
    if (gymLoading || !canRead || !activeGymId) return;
    apiFetch<TaxRate[]>('/taxes').then(setTaxRates).catch(() => setTaxRates([]));
  }, [activeGymId, gymLoading, isAdmin]);

  // #546: gym-scoped Professional Services catalog, for the type='sessions' multi-select.
  useEffect(() => {
    if (gymLoading || !canRead || !activeGymId) return;
    setProfessionalServicesLoading(true);
    apiFetch<ProfessionalService[]>('/professional-services')
      .then(setProfessionalServices)
      .catch(() => setProfessionalServices([]))
      .finally(() => setProfessionalServicesLoading(false));
  }, [activeGymId, gymLoading, isAdmin]);

  // #942: the one place a `SessionPackageNote` becomes a sentence. The label is
  // decided before `t()` is called — never with a `defaultValue` option, which
  // next-intl has no such thing as (it would print the key).
  function noteText(note: SessionPackageNote | null): string | null {
    if (!note) return null;
    return note.key === 'price_total_for_sessions'
      ? t('price_total_for_sessions', { count: note.count })
      : t('price_total_for_package');
  }

  /** A displayed price plus the `(tax …)` suffix that says what it includes. */
  function withTaxNote(price: string, item: { tax_behavior: 'inclusive' | 'exclusive'; applied_tax_rate: number | null }): string {
    const key = taxNoteKey(item);
    return key ? `${price} ${t(key)}` : price;
  }

  // #3615 — the gym's default tax rate, preselected on a new Product.
  function defaultTaxRateId(): string {
    const def = taxRates.find((tr) => Number(tr.is_default) === 1);
    return def ? String(def.id) : '';
  }

  function taxRateOptions(currentId: string) {
    const options = taxRates.filter((tr) => tr.status === 'active');
    if (currentId && !options.some((tr) => String(tr.id) === currentId)) {
      const current = taxRates.find((tr) => String(tr.id) === currentId);
      if (current) options.push(current);
    }
    return options;
  }

  /** Active Professional Services, plus any already-selected inactive ones (mirrors taxRateOptions). */
  function professionalServiceOptions(selectedIds: number[]) {
    const options = professionalServices.filter((ps) => ps.status === 'active' || selectedIds.includes(ps.id));
    return options;
  }

  /**
   * #4557: the selected services as the catalog lists them, with their Sharing
   * Type; a selected id the catalog no longer lists falls back to the edited
   * Product's own link, so the derived Sharing type never loses it.
   */
  function selectedServices(ids: number[]): { sharing_type?: string }[] {
    const linked = items.flatMap((p) => p.professional_services);
    return ids.map((id) => professionalServices.find((ps) => ps.id === id) ?? linked.find((ps) => ps.id === id) ?? {});
  }

  function toggleServiceId(ids: number[], id: number): number[] {
    // #1827: at most one Professional Service — picking another replaces the selection.
    return ids.length === 1 && ids[0] === id ? [] : [id];
  }

  function renderProfessionalServiceCheckboxes(selected: number[], onChange: (ids: number[]) => void) {
    const options = professionalServiceOptions(selected);
    if (professionalServicesLoading) {
      return <p style={cardMutedTextStyle}>{t('loading')}</p>;
    }
    if (options.length === 0) {
      return <p style={cardMutedTextStyle}>{t('professional_services_empty')}</p>;
    }
    return (
      <div style={chipRowStyle}>
        {options.map((ps) => (
          <label key={ps.id} style={chipCheckboxLabel(selected.includes(ps.id))}>
            <input
              type="checkbox"
              checked={selected.includes(ps.id)}
              onChange={() => onChange(toggleServiceId(selected.length > 1 ? [] : selected, ps.id))}
              style={{ marginRight: 6 }}
            />
            {ps.name}
          </label>
        ))}
      </div>
    );
  }

  // #3990: the custom order staff set by dragging (#3989's Plans pattern),
  // persisted by the API and shared by both views and the Members App. The page
  // shows the new order at once and re-reads the list if the save is refused.
  const reorderable = customOrderReorderable(sort, 'position', canWrite);
  async function handleReorder(orderedIds: number[]) {
    const byId = new Map(items.map((p) => [p.id, p]));
    setItems(orderedIds.map((id) => byId.get(id)!).filter(Boolean));
    try {
      await apiFetch('/products/order', { method: 'PUT', body: JSON.stringify({ order: orderedIds }) });
    } catch (err: any) {
      toast(err.message ?? t('error_generic'));
      await load();
    }
  }

  function renderSortableRow(item: Product) {
    return (
      <SortableItem key={item.id} id={item.id} enabled={reorderable} label={t('drag_to_reorder')} style={{ minWidth: 0 }}>
        {(dragHandle) => renderRow(item, dragHandle)}
      </SortableItem>
    );
  }

  async function load() {
    if (!activeGymId) { setLoading(false); return; }
    setLoading(true);
    try {
      setItems(await apiFetch<Product[]>(
        `/products${productListQuery({ type: typeFilter, status: statusFilter, q: searchQ }, sort)}`,
      ));
    } catch (err: any) {
      toast(err.message ?? t('error_generic'));
    } finally {
      setLoading(false);
    }
  }

  function handleSearch(e: React.FormEvent) {
    e.preventDefault();
    load();
  }

  // ─── Accordion ──────────────────────────────────────────────────────────────

  function toggleExpand(id: number) {
    if (editingId === id) return;
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }

  // ─── Inline new ─────────────────────────────────────────────────────────────

  function openInlineNew() {
    const fresh = newProductFormValues(defaultTaxRateId());
    // #4397 stage 3: the create form edits the staff member's own language, as
    // Edit does; a create with a Spanish profile writes Spanish and leaves English empty.
    const createLocale = profileEditLocale(locale);
    setNewTextLocale({ name: createLocale, description: createLocale });
    setInlineNew({ ...fresh, image: null, saving: false, error: null });
  }

  function cancelInlineNew() { setInlineNew(null); }

  /** #2948: patch the create draft the same way the editor patches its form. */
  function patchInlineNew(patch: Partial<ProductFormValues>) {
    setInlineNew((n) => n && { ...n, ...patch });
  }

  function patchImage(image: Blob | null) {
    setInlineNew((n) => n && { ...n, image });
  }

  async function saveInlineNew() {
    if (!inlineNew || !activeGymId) return;
    const errorKey = productFormErrorKey(inlineNew, { isSystem: false });
    if (errorKey) {
      setInlineNew({ ...inlineNew, error: t(errorKey as any) });
      return;
    }
    setInlineNew({ ...inlineNew, saving: true, error: null });
    let created: Product;
    try {
      created = await apiFetch<Product>('/products', {
        method: 'POST',
        body: JSON.stringify(toProductPayload(inlineNew, SESSION_TYPE)),
      });
    } catch (err: any) {
      setInlineNew({ ...inlineNew, saving: false, error: err.message ?? t('error_generic') });
      return;
    }
    // #1715: the image key carries the new product's id, so a staged image is
    // uploaded now. A failed upload never discards the product: it is opened
    // in Edit mode with the error, where the image control can retry.
    let imageFailure: string | null = null;
    if (inlineNew.image) {
      try {
        await uploadFetch(`/products/${created.id}/image`, inlineNew.image);
      } catch (err: any) {
        imageFailure = err.message ?? t('image_error_upload_failed');
      }
    }
    setInlineNew(null);
    await load();
    if (imageFailure) {
      openEdit(created);
      setEditError(`${t('image_error_upload_failed')} ${imageFailure}`);
    }
  }

  // ─── Edit ────────────────────────────────────────────────────────────────────

  function openEdit(item: Product) {
    // Editing happens in the List view only (#1832): Edit from a card switches
    // to it, expands this product and opens its editor in place.
    setView('list');
    setEditingId(item.id);
    const form = toProductFormValues(item);
    setEditForm(form);
    // #4397: an edit writes the staff member's own language, whether or not it
    // has text yet, and never the fallback the read-only card shows.
    const editLocale = profileEditLocale(locale);
    setEditTextLocale({ name: editLocale, description: editLocale });
    setEditError(null);
    setExpanded((prev) => new Set([...prev, item.id]));
    // The row exists in List view by now: bring it into view even when it was
    // far down the list.
    requestAnimationFrame(() => {
      document.getElementById(`product-card-${item.id}`)?.scrollIntoView({ block: 'start', behavior: 'smooth' });
    });
  }

  function cancelEdit() {
    setEditingId(null);
    setEditForm(null);
    setEditError(null);
  }

  async function handleSave(item: Product) {
    if (!editForm) return;
    const errorKey = productFormErrorKey(editForm, { isSystem: Boolean(item.is_system) });
    if (errorKey) { setEditError(t(errorKey as any)); return; }
    setEditSaving(true); setEditError(null);
    try {
      await apiFetch(`/products/${item.id}`, {
        method: 'PUT',
        body: JSON.stringify(toProductPayload(editForm, SESSION_TYPE)),
      });
      setEditingId(null);
      setEditForm(null);
      load();
    } catch (err: any) {
      const conflicts = staffOnlyMandatoryConflictsOf(err);
      if (conflicts) setEnrollmentConflicts(conflicts);
      else setEditError(err.message ?? t('error_generic'));
    } finally {
      setEditSaving(false);
    }
  }

  // ─── Duplicate ──────────────────────────────────────────────────────────────

  async function handleDuplicate(item: Product) {
    try {
      await apiFetch(`/products/${item.id}/duplicate`, { method: 'POST' });
      load();
    } catch (err: any) {
      toast(err.message ?? t('error_generic'));
    }
  }

  // ─── Resync with System (#2253) ─────────────────────────────────────────────

  async function handleResync(item: Product) {
    try {
      const res = await apiFetch<{ updated: boolean }>(`/products/${item.id}/resync`, { method: 'POST' });
      if (res?.updated) toast(t('resync_success'), 'success');
      else toast(t('resync_no_change'), 'info');
      if (res?.updated) load();
    } catch (err: any) {
      toast(err.message ?? t('error_generic'));
    }
  }

  // ─── Activate / Deactivate ───────────────────────────────────────────────────

  async function handleActivate(item: Product) {
    try {
      await apiFetch(`/products/${item.id}/activate`, { method: 'POST' });
      load();
    } catch (err: any) { toast(err.message ?? t('error_generic')); }
  }

  async function handleDeactivate(item: Product) {
    try {
      await apiFetch(`/products/${item.id}/deactivate`, { method: 'POST' });
      load();
    } catch (err: any) { toast(err.message ?? t('error_generic')); }
  }

  // ─── Status toggle (#4018) ───────────────────────────────────────────────────
  // The expanded card's one Status control, in its top-right corner, in place of
  // the General section's Status dropdown: Active / Inactive in the Theme's toggle
  // colours (the green/grey chip palette stays the chips', #4018 clarification).
  // In Edit mode it sets the draft the card's Save sends; on the read-only card it
  // persists at once through the existing activate / deactivate routes, so every
  // rule they apply is unchanged.
  async function handleStatusChange(item: Product, next: ItemStatus) {
    if (editingId === item.id) { setEditForm((f) => f && { ...f, status: next }); return; }
    setStatusSavingId(item.id);
    try {
      await apiFetch(`/products/${item.id}/${next === 'active' ? 'activate' : 'deactivate'}`, { method: 'POST' });
      await load();
    } catch (err: any) {
      toast(err.message ?? t('error_generic'));
    } finally {
      setStatusSavingId(null);
    }
  }

  function renderStatusToggle(value: ItemStatus, onChange: (next: ItemStatus) => void, disabled = false) {
    return (
      <StatusToggle
        tone="theme"
        ariaLabel={t('label_status')}
        options={STATUSES.map((st) => ({ value: st, label: tStatus(st) }))}
        value={value}
        onChange={(next) => onChange(next as ItemStatus)}
        disabled={disabled}
        title={readOnlyTitle}
      />
    );
  }

  // ─── Delete ──────────────────────────────────────────────────────────────────

  /** #3992: a Product something configures warns first; one nothing configures goes straight to the confirmation. */
  async function requestDelete(item: Product) {
    try {
      const refs = await apiFetch<ReferenceReport>(`/products/${item.id}/references`);
      if (refs.usageCount > 0) setDepDialog({ entity: item, refs });
      else setDeleting(item);
    } catch (err: any) {
      toast(err.message ?? t('error_generic'));
    }
  }

  async function deleteProduct(item: Product) {
    await apiFetch(`/products/${item.id}`, { method: 'DELETE' });
    if (editingId === item.id) { setEditingId(null); setEditForm(null); }
    setExpanded((prev) => { const next = new Set(prev); next.delete(item.id); return next; });
    load();
  }

  async function handleDelete() {
    if (!deleting) return;
    const item = deleting;
    setDeleting(null);
    try {
      await deleteProduct(item);
    } catch (err: any) {
      toast(err.message ?? t('error_generic'));
    }
  }

  async function depContinue() {
    if (!depDialog) return;
    setDepBusy(true);
    try {
      await deleteProduct(depDialog.entity);
    } catch (err: any) {
      toast(err.message ?? t('error_generic'));
    } finally {
      setDepDialog(null);
      setDepBusy(false);
    }
  }

  /**
   * #4033: what the delete does to each reference — a Plan not already Inactive
   * will be marked **inactive**, an Active Promotion deactivated; any other
   * reference is only named, since its status does not change.
   */
  function dependencyReferenceLabel(r: DependencyReference): React.ReactNode {
    const bold = (chunks: React.ReactNode) => <strong>{chunks}</strong>;
    if (r.kind === 'membership_plan') {
      return r.status !== 'inactive'
        ? tDeps.rich('reference_membership_plan_inactivated', { name: r.name, b: bold })
        : tDeps('reference_membership_plan', { name: r.name });
    }
    if (r.kind === 'promotion') {
      return r.status === 'active'
        ? tDeps.rich('reference_promotion_deactivated', { name: r.name, b: bold })
        : tDeps('reference_promotion', { name: r.name });
    }
    return r.name;
  }

  // ─── Render helpers ──────────────────────────────────────────────────────────

  function renderInlineNewRow() {
    if (!inlineNew) return null;
    // #2948: `+ Add Product` opens the Edit form itself — the same
    // `ProductLayout` over the same declaration, every field a control (a new
    // row is never a System row) and the Session-only section following the
    // draft's Type, exactly as it does while editing.
    const sections = visibleProductSections({
      isSystem: false,
      isSessionType: inlineNew.type === SESSION_TYPE,
    });
    return (
      <div style={cardStyle}>
        <div style={expandedBodyStyle}>
          <ProductLayout
            sections={sections}
            editing
            sectionTitle={(section) => t(section.titleKey as any)}
            fieldLabel={(field) => t(field.labelKey as any)}
            renderField={(field) => renderFormControl(
              field,
              inlineNew,
              patchInlineNew,
              (textField) => setLangModal({ field: textField, item: null }),
              newTextLocale,
            )}
            renderValue={(field) => (field.key === 'status'
              ? renderStatusToggle(inlineNew.status, (next) => patchInlineNew({ status: next }))
              : null)}
          />
          {/* #1715 — the image sits where it does in the editor; on a new row
              it is staged and uploaded right after the create succeeds. */}
          <div style={{ margin: '12px 0 4px' }}>
            <MemberImageField
              target={{ kind: 'staged', file: inlineNew.image, onFile: (image) => patchImage(image) }}
              disabled={!canWrite}
              disabledTitle={readOnlyTitle}
              label={(key) => t(key as any)}
            />
          </div>
          {inlineNew.error && <p style={formErrorStyle}>{inlineNew.error}</p>}
          {/* #974 §4: the same left-aligned pair the inline editor uses. */}
          <div style={inlineActionsRowStyle}>
            <button onClick={cancelInlineNew} style={secondaryBtnSmall}>{t('cancel')}</button>
            <button onClick={saveInlineNew} disabled={inlineNew.saving} style={primaryBtnSmall()}>
              {inlineNew.saving ? t('saving') : t('save')}
            </button>
          </div>
        </div>
      </div>
    );
  }

  /**
   * #2948: the control for one field of the product form. The create card and
   * `⋮ → Edit` both render it through `ProductLayout`, so the two forms have
   * the same fields, order, controls and conditional behaviour by construction.
   */
  function renderFormControl(
    field: VisibleProductField,
    form: ProductFormValues,
    setForm: (patch: Partial<ProductFormValues>) => void,
    openTranslations: (field: ProductTextField) => void,
    textLocale: ProductTextLocales,
    // #4397: the edit form shows, behind an empty profile-language value, the
    // text a reader sees in its place; the create form passes false.
    showFallback = false,
  ): React.ReactNode {
  // #2948: Session note and retired-frequency notice off the form's own
  // live values, so both forms say the same thing as the user types.
  const sessionNoteForForm = noteText(sessionPackageNoteForForm(form));
  const legacyFrequencyKey = legacyFrequencyLabelKey(form.billing_frequency);
    switch (field.key) {
      case 'name':
        return (
          <div style={globeRowStyle}>
            <input
              value={textValues(form, 'name')[textLocale.name]}
              onChange={(e) => setForm(setTextValue(form, 'name', textLocale.name, e.target.value))}
              lang={textLocale.name}
              placeholder={showFallback ? profileFallbackText(textValues(form, 'name'), textLocale.name) : undefined}
              autoFocus
              style={{ ...formControlStyle, flex: 1 }}
            />
            <GlobeButton label={t('translations_open', { field: textFieldLabel('name') })} onClick={() => openTranslations('name')} />
          </div>
        );
      case 'type':
        return (
          <select
            value={form.type}
            onChange={(e) => setForm({ type: e.target.value as ItemType })}
            style={formControlStyle}
          >
            {TYPES.map((tp) => <option key={tp} value={tp}>{t(`type_${tp}` as any)}</option>)}
          </select>
        );
      case 'description':
        return (
          <div style={globeRowStyle}>
            <textarea
              value={textValues(form, 'description')[textLocale.description]}
              onChange={(e) => setForm(setTextValue(form, 'description', textLocale.description, e.target.value))}
              lang={textLocale.description}
              placeholder={showFallback ? profileFallbackText(textValues(form, 'description'), textLocale.description) : undefined}
              rows={2}
              style={{ ...productTextareaStyle, flex: 1 }}
            />
            <GlobeButton label={t('translations_open', { field: textFieldLabel('description') })} onClick={() => openTranslations('description')} />
          </div>
        );
      case 'units':
        return (
          <input
            type="number" min="1" step="1"
            value={form.units}
            onChange={(e) => setForm({ units: e.target.value })}
            placeholder={EMPTY_VALUE}
            style={formControlStyle}
          />
        );
      case 'status':
        // #4018: the Status toggle, never a dropdown (the create card's only Status control).
        return renderStatusToggle(form.status, (next) => setForm({ status: next }));
      case 'enrollment_status':
        return (
          <select
            value={form.enrollment_status}
            onChange={(e) => setForm({ enrollment_status: e.target.value as EnrollmentStatus })}
            style={formControlStyle}
          >
            {ENROLLMENT_STATUSES.map((st) => <option key={st} value={st}>{tStatus(st)}</option>)}
          </select>
        );
      case 'mandatory':
        // #832: offered on a System item too — the flag is written outside
        // `PUT /:id`'s `is_system` guard, unlike the three fields above it.
        return (
          <div style={productFlagsColumnStyle}>
            {/* #3743: Online product, Mandatory online, Mandatory, then the rest. */}
            <ProductFlagRow label={t('label_online_product')} help={t('help_online_product')}>
              <YesNoToggle
                checked={form.online_product}
                onChange={(v) => setForm(onlineProductChange(v))}
                yesLabel={t('yes')}
                noLabel={t('no')}
                ariaLabel={t('label_online_product')}
              />
            </ProductFlagRow>
            <ProductFlagRow label={t('label_mandatory_online')} help={t('help_mandatory_online')}>
              <YesNoToggle
                checked={form.mandatory_online}
                onChange={(v) => setForm(mandatoryOnlineChange(v))}
                disabled={mandatoryOnlineDisabled(form)}
                yesLabel={t('yes')}
                noLabel={t('no')}
                ariaLabel={t('label_mandatory_online')}
              />
            </ProductFlagRow>
            <ProductFlagRow label={t('label_mandatory')} help={t('help_mandatory')}>
              <YesNoToggle
                checked={form.mandatory}
                onChange={(v) => setForm(mandatoryChange(v))}
                disabled={mandatoryDisabled(form)}
                yesLabel={t('yes')}
                noLabel={t('no')}
                ariaLabel={t('label_mandatory')}
              />
            </ProductFlagRow>
            <ProductFlagRow label={t('one_time_purchase')} help={t('help_one_time_purchase')}>
              <YesNoToggle
                checked={form.one_time_purchase}
                onChange={(v) => setForm({ one_time_purchase: v })}
                yesLabel={t('yes')}
                noLabel={t('no')}
                ariaLabel={t('one_time_purchase')}
              />
            </ProductFlagRow>
            <ProductFlagRow label={t('one_per_member')} help={t('help_one_per_member')}>
              <YesNoToggle
                checked={form.one_per_member}
                onChange={(v) => setForm(onePerMemberChange(v))}
                yesLabel={t('yes')}
                noLabel={t('no')}
                ariaLabel={t('one_per_member')}
              />
            </ProductFlagRow>
            <div>
              <label style={formFieldLabelStyle}>{t('sharing_type')}</label>
              {/* #4557: a sessions Product's sharing is read from the selected Professional Service — no select. */}
              {sharingTypeFollowsService(form) ? (
                <>
                  <div style={productValueStyle}>{t(selectedServicesSharingLabelKey(selectedServices(form.professionalServiceIds)))}</div>
                  <div style={formHelpTextStyle}>{t('sharing_follows_service_help')}</div>
                </>
              ) : (
                <>
                  <select
                    style={formControlStyle}
                    value={effectiveSharingType(form)}
                    disabled={sharingTypeLockedToIndividual(form)}
                    onChange={(e) => setForm({ sharing_type: e.target.value as 'individual' | 'shared' })}
                  >
                    <option value="individual">{t('sharing_individual')}</option>
                    <option value="shared">{t('sharing_shared')}</option>
                  </select>
                  {sharingTypeLockedToIndividual(form) && (
                    <div style={formHelpTextStyle}>{t('sharing_individual_required')}</div>
                  )}
                </>
              )}
            </div>
          </div>
        );
      case 'amount':
        return (
          <div>
            <input
              type="number" min="0" step="0.01"
              value={form.amount}
              onChange={(e) => setForm({ amount: e.target.value })}
              placeholder="0.00"
              style={formControlStyle}
            />
            {/* #942, as in the create card — the same note from the same
                rule, off this form's live Type and Units. */}
            {sessionNoteForForm && <p style={formHelpTextStyle}>{sessionNoteForForm}</p>}
          </div>
        );
      case 'billing_frequency':
        return (
          <div>
            {/* #821 / #945: an item stored on a retired frequency ('week',
                'per_session') still shows it — disabled, so it reads
                truthfully and submits back unchanged, but cannot be re-chosen
                once the user moves off it. */}
            <select
              value={form.billing_frequency}
              onChange={(e) => setForm(billingFrequencyChange(e.target.value))}
              style={formControlStyle}
            >
              <option value="">{EMPTY_VALUE}</option>
              {frequencyOptions(form.billing_frequency).map((o) => (
                <option key={o.value} value={o.value} disabled={o.disabled}>{tFreq(o.labelKey as any)}</option>
              ))}
            </select>
            {/* #945: the notice names the frequency the row holds, since
                there are two retired values now. The label is resolved before
                `t()` is called and passed in as a value — next-intl has no
                `defaultValue` option and would print the key. */}
            {legacyFrequencyKey && (
              <div style={legacyFrequencyNoticeStyle}>
                {t('frequency_legacy_notice', { frequency: tFreq(legacyFrequencyKey as any) })}
              </div>
            )}
          </div>
        );
      case 'validity_days':
        return (
          // #4092: Once only; any other frequency follows its billing period.
          <input
            type="number" min="0" step="1"
            value={validityDaysEnabled(form.billing_frequency) ? form.validity_days : ''}
            onChange={(e) => setForm({ validity_days: e.target.value })}
            placeholder={EMPTY_VALUE}
            disabled={!validityDaysEnabled(form.billing_frequency)}
            style={formControlStyle}
          />
        );
      case 'tax_rate_id':
        return (
          <select
            value={form.tax_rate_id}
            onChange={(e) => setForm({ tax_rate_id: e.target.value })}
            style={formControlStyle}
          >
            <option value="">{t('option_no_tax')}</option>
            {taxRateOptions(form.tax_rate_id).map((tr) => (
              <option key={tr.id} value={tr.id}>{tr.name} ({parseFloat(tr.rate_percent)}%)</option>
            ))}
          </select>
        );
      case 'professional_services':
        return renderProfessionalServiceCheckboxes(
          form.professionalServiceIds,
          (ids) => setForm({ professionalServiceIds: ids }),
        );
      case 'package_information':
        return (
          <textarea
            value={form.package_information}
            onChange={(e) => setForm({ package_information: e.target.value })}
            rows={3}
            placeholder={t('placeholder_package_info')}
            style={productTextareaStyle}
          />
        );
      case 'notes':
        return (
          <textarea
            value={form.notes}
            onChange={(e) => setForm({ notes: e.target.value })}
            rows={3}
            style={productTextareaStyle}
          />
        );
    }
  }

  const listText: ProductListText = {
    t: t as any,
    tFreq: tFreq as any,
    tStatus: tStatus as any,
    formatDate: (iso) => fmtDate(iso, gymFmt),
  };

  function renderRow(item: Product, dragHandle: React.ReactNode = null) {
    const isExpanded = expanded.has(item.id);
    const isEditing = editingId === item.id;
    const isSystem = Boolean(item.is_system);
    const isMandatory = Boolean(item.mandatory);
    // #942: resolved once per row, for the collapsed Price cell and the
    // expanded card's Price row — one rule, so the two cannot disagree about
    // whether this item's price is a package total. The editor's own note comes
    // from the form instead, so it tracks a Type or Units the user has changed
    // but not yet saved.
    const sessionNote = noteText(sessionPackageNote(item));

    // #974: both halves ask the one declaration which sections this row shows
    // and which of its fields it may edit. The Session-only Professional
    // Services section follows the *draft's* Type while the editor is open, so
    // choosing Sessions reveals it before the row is saved — and a System row's
    // frozen name/type/units come back as `editable: false`, which is what
    // renders them as values in the form instead of as controls `PUT
    // /products/:id` would ignore.
    const draftType = isEditing && editForm ? editForm.type : item.type;
    const sections = visibleProductSections({
      isSystem,
      isSessionType: draftType === SESSION_TYPE,
    });

    /** The persisted value of one field, in the box its control occupies. */
    function renderReadOnlyValue(field: VisibleProductField): React.ReactNode {
      switch (field.key) {
        case 'name':
          return (
            <div style={globeRowStyle}>
              <div style={{ ...productValueStyle, flex: 1 }}>{shownName(item)}</div>
              <GlobeButton label={t('translations_open', { field: textFieldLabel('name') })} onClick={() => setLangModal({ field: 'name', item })} />
            </div>
          );
        case 'type':
          return <div style={productValueStyle}>{t(`type_${item.type}` as any)}</div>;
        case 'description':
          return (
            <div style={globeRowStyle}>
              <div style={{ ...productValueStyle, flex: 1 }}>{shownDescription(item) ?? EMPTY_VALUE}</div>
              <GlobeButton label={t('translations_open', { field: textFieldLabel('description') })} onClick={() => setLangModal({ field: 'description', item })} />
            </div>
          );
        case 'units':
          return (
            <div style={productValueStyle}>
              {item.units != null ? String(item.units) : EMPTY_VALUE}
            </div>
          );
        case 'status':
          return <div style={productValueStyle}>{tStatus(isEditing && editForm ? editForm.status : item.status)}</div>;
        case 'enrollment_status':
          return <div style={productValueStyle}>{tStatus(item.enrollment_status)}</div>;
        case 'mandatory':
          // #2606: the three flags, one below the other, as the Base Products form draws them.
          // #2623: each flag on one row, label left and value right; Sharing Type below them.
          return (
            <div style={productFlagsColumnStyle}>
              {/* #3743: the form's order, each Yes/No as a non-interactive switch. */}
              {([
                ['label_online_product', Boolean(item.online_product)],
                ['label_mandatory_online', Boolean(item.mandatory_online)],
                ['label_mandatory', isMandatory],
                ['one_time_purchase', Boolean(item.one_time_purchase)],
                ['one_per_member', Boolean(item.one_per_member)],
              ] as const).map(([labelKey, on]) => (
                <ProductFlagRow key={labelKey} label={t(labelKey)}>
                  <YesNoToggleValue checked={on} yesLabel={t('yes')} noLabel={t('no')} ariaLabel={t(labelKey)} />
                </ProductFlagRow>
              ))}
              <div>
                <label style={formFieldLabelStyle}>{t('sharing_type')}</label>
                <div style={productValueStyle}>{t(productSharingLabelKey(item) ?? (item.sharing_type === 'shared' ? 'sharing_shared' : 'sharing_individual'))}</div>
              </div>
            </div>
          );
        case 'amount':
          // #942: the figure, then the line that says what it covers. The note
          // is the row's own (`sessionPackageNote`), so the collapsed cell and
          // this one cannot disagree about whether the price is a package total.
          return (
            <div>
              <div style={productValueStyle}>
                {withTaxNote(fmtAmount(item.amount, item.currency), item)}
              </div>
              {sessionNote && <p style={valueHintStyle}>{sessionNote}</p>}
            </div>
          );
        case 'billing_frequency':
          // A retired frequency (#821 'week', #945 'per_session') still reads
          // truthfully here; the notice that flags it for correction belongs
          // beside the editor's select and nowhere else.
          return (
            <div style={productValueStyle}>
              {billingFrequencyLabel(item.billing_frequency, tFreq) ?? EMPTY_VALUE}
            </div>
          );
        case 'validity_days':
          return (
            <div style={productValueStyle}>
              {item.validity_days != null ? String(item.validity_days) : EMPTY_VALUE}
            </div>
          );
        case 'tax_rate_id':
          return (
            <div style={productValueStyle}>
              {item.tax_rate_name
                ? `${item.tax_rate_name} (${item.tax_rate_percent}%)`
                : t('option_no_tax')}
            </div>
          );
        case 'professional_services':
          // Spans wearing the editor's own selected-chip style, never disabled
          // checkboxes: the read-only half of a "catalogue, selected ones
          // highlighted" section reuses the form's colours through one helper
          // (#799) rather than collapsing the selection into a sentence.
          return item.professional_services.length === 0 ? (
            <p style={cardMutedTextStyle}>{t('professional_services_empty')}</p>
          ) : (
            <div style={chipRowStyle}>
              {item.professional_services.map((ps) => (
                <span key={ps.id} style={selectedChipStyle}>{ps.name}</span>
              ))}
            </div>
          );
        case 'package_information':
          return <div style={productValueStyle}>{item.package_information ?? EMPTY_VALUE}</div>;
        case 'notes':
          return <div style={productValueStyle}>{item.notes ?? EMPTY_VALUE}</div>;
      }
    }

    // #1188: Details is always the last option (#802's order), after
    // Activate / Deactivate and after Delete where a row has one.
    const menuItems: ContextMenuItem[] = [
      { kind: 'edit' as const, label: t('edit'), onClick: () => openEdit(item), disabled: !canWrite, title: readOnlyTitle },
      { label: t('duplicate'), onClick: () => handleDuplicate(item), disabled: !canWrite, title: readOnlyTitle },
      ...(item.base_product_id != null ? [{ label: t('resync_system'), onClick: () => handleResync(item), disabled: !canWrite, title: readOnlyTitle }] : []),
      item.status === 'active'
        ? { label: t('deactivate'), onClick: () => handleDeactivate(item), disabled: !canWrite, title: readOnlyTitle }
        : { label: t('activate'), onClick: () => handleActivate(item), disabled: !canWrite, title: readOnlyTitle },
      ...((item.deletable ?? !isSystem) ? [{ kind: 'delete' as const, label: t('delete'), onClick: () => requestDelete(item), danger: true, disabled: !canWrite, title: readOnlyTitle }] : []),
      { kind: 'details' as const, label: t('details'), onClick: () => setDetails(item) },
    ];

    return (
      <div key={item.id} id={`product-card-${item.id}`} style={cardStyle}>
        {view === 'cards' ? (
          <ProductCardHeader
            dragHandle={dragHandle}
            item={{ ...item, name: shownName(item) }}
            isExpanded={isExpanded}
            menuItems={menuItems}
            text={listText}
            onToggle={() => toggleExpand(item.id)}
          />
        ) : (
        <ProductListRow
          dragHandle={dragHandle}
          item={{ ...item, name: shownName(item) }}
          isExpanded={isExpanded}
          menuItems={menuItems}
          sessionNote={sessionNote}
          text={listText}
          onToggle={() => toggleExpand(item.id)}
          onImageClick={() => setImageOf(item)}
        />
        )}

        {/* #974: one layout, two modes. Expanding the card reads and
            `⋮ → Edit` writes (#797), and because both halves render
            `ProductLayout` over the same declaration neither can lay the
            item out differently from the other, or show a field the other does
            not. */}
        {(isExpanded || isEditing) && (
          <div style={expandedBodyStyle}>
            {/* #4018: the card's one Status control, top-right, only while expanded. */}
            <div style={statusCornerStyle}>
              {renderStatusToggle(
                isEditing && editForm ? editForm.status : item.status,
                (next) => handleStatusChange(item, next),
                !canWrite || statusSavingId === item.id || (isEditing && editSaving),
              )}
            </div>
            <ProductLayout
              sections={sections}
              editing={isEditing}
              sectionTitle={(section) => t(section.titleKey as any)}
              fieldLabel={(field) => t(field.labelKey as any)}
              renderField={(field) => editForm && renderFormControl(
                field,
                editForm,
                (patch) => setEditForm((f) => f && { ...f, ...patch }),
                (textField) => setLangModal({ field: textField, item }),
                editTextLocale,
                true,
              )}
              renderValue={renderReadOnlyValue}
            />
            {/* #1715 — the product's image. Read-only outside Edit mode; in it
                the control acts on the server straight away (`POST`/`DELETE
                /products/:id/image`), so the surrounding PUT neither carries
                nor can undo it. The key carries the product's id, so the create
                row offers none. */}
            <div style={{ margin: '12px 0 4px' }}>
              {isEditing ? (
                <MemberImageField
                  target={{
                    kind: 'immediate',
                    memberId: item.id,
                    basePath: '/products',
                    imageUrl: item.image_url ?? null,
                    stamp: item.modified_at,
                    onChanged: (updated) => {
                      setItems((prev) => prev.map((p) => (p.id === item.id ? { ...p, ...(updated as Product) } : p)));
                    },
                  }}
                  disabled={!canWrite}
                  disabledTitle={readOnlyTitle}
                  label={(key) => t(key as any)}
                />
              ) : (
                <MemberImagePreview
                  src={memberImagePreviewSrc(item.image_url ?? null, item.modified_at)}
                  emptyLabel={t('image_none')}
                />
              )}
            </div>
            {isEditing && editForm && (
              <>
                {editError && <p style={formErrorStyle}>{editError}</p>}
                {/* #974 §4: the editor's pair sits at the fields' own content
                    margin, left-aligned and with no rule above it — where every
                    other inline editor in the app puts it (#929's
                    `inlineActionsRowStyle`, #968). It used to be a
                    `justifyContent: 'flex-end'` row with a grey Cancel of its
                    own, so this card's actions sat where no other card's do. */}
                <div style={inlineActionsRowStyle}>
                  <button onClick={cancelEdit} style={secondaryBtnSmall}>{t('cancel')}</button>
                  <button onClick={() => handleSave(item)} disabled={editSaving} style={primaryBtnSmall()}>
                    {editSaving ? t('saving') : t('save')}
                  </button>
                </div>
              </>
            )}
          </div>
        )}
      </div>
    );
  }

  if (gymLoading || !canRead) return null;

  return (
    <div>
      {/* Header */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 16, flexWrap: 'wrap', gap: 10 }}>
        <h1 style={{ margin: 0 }}>{t('title')}</h1>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          {sort.key !== 'position' && (
            <button type="button" onClick={() => setSort(DEFAULT_PRODUCT_SORT.gym)} style={secondaryBtnSmall}>{t('custom_order')}</button>
          )}
          <ExerciseViewToggle value={view} onChange={setView} />
          <button onClick={() => setImportOpen(true)} title={readOnlyTitle} style={readOnlyStyle(primaryBtnStyle(), !canWrite)} disabled={!canWrite}>{t('import_system')}</button>
          <button onClick={openInlineNew} title={readOnlyTitle} style={readOnlyStyle(primaryBtnStyle(), !canWrite)} disabled={!canWrite || inlineNew !== null}>{t('add')}</button>
        </div>
      </div>

      {/* #2251: filters on the left, as on Base Products. */}
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginBottom: 16 }}>
          <form onSubmit={handleSearch} style={{ display: 'flex', gap: 6 }}>
            <input
              value={searchQ}
              onChange={(e) => setSearchQ(e.target.value)}
              placeholder={t('search_placeholder')}
              style={{ ...filterControlStyle, width: 180 }}
            />
            <button type="submit" style={primaryBtnSmall()}>{t('search')}</button>
          </form>
          <select
            value={typeFilter}
            onChange={(e) => setTypeFilter(e.target.value)}
            style={filterControlStyle}
          >
            <option value="">{t('filter_all_types')}</option>
            {TYPES.map((tp) => <option key={tp} value={tp}>{t(`type_${tp}`)}</option>)}
          </select>
          <StatusFilter
            value={statusFilter}
            onChange={setStatusFilter}
            options={STATUSES.map((s) => ({ value: s, label: tStatus(s) }))}
            allLabel={tStatus('all')}
          />
      </div>

      {view === 'cards' ? (
        <>
          {renderInlineNewRow()}
          {loading ? (
            <p style={{ color: cardMutedTextStyle.color }}>{t('loading')}</p>
          ) : items.length === 0 && !inlineNew ? (
            <p style={{ color: cardMutedTextStyle.color }}>{t('empty')}</p>
          ) : (
            <>
              <ProductSortLabels t={t as any} list="gym" sort={sort} onSort={toggleSort} />
              <SortableItems ids={items.map((p) => p.id)} layout="grid" onReorder={handleReorder}>
                <CardGrid>{items.map(renderSortableRow)}</CardGrid>
              </SortableItems>
            </>
          )}
        </>
      ) : (
      <ProductListFrame showHeader={items.length > 0 || inlineNew !== null} t={t as any} list="gym" sort={sort} onSort={toggleSort}>
        {/* Inline new */}
        {renderInlineNewRow()}

        {/* List */}
        {loading ? (
          <p style={{ color: cardMutedTextStyle.color }}>{t('loading')}</p>
        ) : items.length === 0 && !inlineNew ? (
          <p style={{ color: cardMutedTextStyle.color }}>{t('empty')}</p>
        ) : (
          <SortableItems ids={items.map((p) => p.id)} layout="list" onReorder={handleReorder}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {items.map(renderSortableRow)}
            </div>
          </SortableItems>
        )}
      </ProductListFrame>
      )}

      {/* Details modal */}
      <FieldTranslationsModal
        open={langModal !== null}
        title={langModal ? t('translations_title', { field: textFieldLabel(langModal.field) }) : ''}
        locales={langLocales}
        values={langModal
          ? productTextValues(
            langModal.item === null
              ? (inlineNew ?? newProductFormValues())
              : editForm && editingId === langModal.item.id ? editForm : toProductFormValues(langModal.item),
            langModal.field,
          )
          : {}}
        multiline={langModal?.field === 'description'}
        readOnly={!(langModal && (langModal.item === null || (editForm && editingId === langModal.item.id)))}
        saveLabel={t('save')}
        cancelLabel={t('cancel')}
        closeLabel={t('translations_close')}
        emptyLabel="—"
        onClose={() => setLangModal(null)}
        onSave={(vals) => {
          if (langModal?.item === null) setInlineNew((n) => n && { ...n, ...applyProductTextValues(n, langModal.field, vals) });
          else if (langModal) setEditForm((f) => f && { ...f, ...applyProductTextValues(f, langModal.field, vals) });
          setLangModal(null);
        }}
      />
      <CrudModal
        open={details !== null}
        title={t('details_title')}
        error={null}
        saving={false}
        hideSave
        cancelLabel={t('close')}
        saveLabel=""
        extraFooter={<ViewAuditLogButton entityType="product" entityId={details?.id} onNavigate={() => setDetails(null)} />}
        onCancel={() => setDetails(null)}
        onSave={() => setDetails(null)}
      >
        {details && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <ModalSection title={t('section_general')} />
            <ModalField label={t('label_name')} value={shownName(details)} />
            <ModalField label={t('label_type')} value={t(`type_${details.type}`)} />
            <ModalField label={t('label_description')} value={shownDescription(details) ?? '—'} />
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
              <ModalField label={t('label_units')} value={details.units != null ? String(details.units) : '—'} />
              <ModalField label={t('label_status')} value={tStatus(details.status)} />
              <ModalField label={t('label_enrollment_status')} value={tStatus(details.enrollment_status)} />
              <ModalField label={t('label_online_product')} value={details.online_product ? t('yes') : t('no')} />
              <ModalField label={t('label_mandatory_online')} value={details.mandatory_online ? t('yes') : t('no')} />
              <ModalField label={t('label_mandatory')} value={details.mandatory ? t('yes') : t('no')} />
            </div>

            <hr style={{ margin: '4px 0', borderColor: '#eee' }} />
            <ModalSection title={t('section_billing')} />
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
              <ModalField
                label={t('label_price')}
                value={withTaxNote(fmtAmount(details.amount, details.currency), details)}
                hint={noteText(sessionPackageNote(details))}
              />
              <ModalField label={t('label_frequency')} value={billingFrequencyLabel(details.billing_frequency, tFreq) ?? '—'} />
              <ModalField label={t('label_validity_days')} value={details.validity_days != null ? String(details.validity_days) : '—'} />
              <ModalField
                label={t('label_tax_rate')}
                value={details.tax_rate_name ? `${details.tax_rate_name} (${details.tax_rate_percent}%)` : t('option_no_tax')}
              />
            </div>

            {details.type === SESSION_TYPE && (
              <>
                <hr style={{ margin: '4px 0', borderColor: '#eee' }} />
                <ModalSection title={t('section_professional_services')} />
                <ModalField
                  label=""
                  value={details.professional_services.length ? details.professional_services.map((s) => s.name).join(', ') : t('professional_services_empty')}
                />
              </>
            )}

            {details.package_information && (
              <>
                <hr style={{ margin: '4px 0', borderColor: '#eee' }} />
                <ModalSection title={t('section_package_info')} />
                <ModalField label="" value={details.package_information} />
              </>
            )}

            {details.notes && (
              <>
                <hr style={{ margin: '4px 0', borderColor: '#eee' }} />
                <ModalSection title={t('section_notes')} />
                <ModalField label="" value={details.notes} />
              </>
            )}

            <hr style={{ margin: '4px 0', borderColor: '#eee' }} />
            <ModalSection title={t('section_audit')} />
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
              <ModalField label={t('audit_created_at')} value={fmtDate(details.created_at, gymFmt)} />
              <ModalField label={t('audit_created_by')} value={details.created_by ?? '—'} />
              <ModalField label={t('audit_modified_at')} value={fmtDate(details.modified_at, gymFmt)} />
              <ModalField label={t('audit_modified_by')} value={details.modified_by ?? '—'} />
              <ModalField label={t('audit_deleted_at')} value="—" />
              <ModalField label={t('audit_deleted_by')} value="—" />
            </div>
          </div>
        )}
      </CrudModal>

      {/* Delete confirm */}
      <ProfessionalServiceImageModal
        target={imageOf ? { name: shownName(imageOf), imageUrl: imageOf.image_url, description: shownDescription(imageOf), version: imageOf.modified_at } : null}
        onClose={() => setImageOf(null)}
        closeLabel={t('close')}
        noImageLabel={t('image_none')}
        noDescriptionLabel={t('no_description')}
      />

      <StaffOnlyMandatoryConflictDialog conflicts={enrollmentConflicts} onClose={() => setEnrollmentConflicts(null)} />

      <ConfirmDialog
        open={deleting !== null}
        message={(<div><p style={{ margin: '0 0 8px', fontWeight: 600 }}>{t('confirm_delete_title')}</p><p style={{ margin: 0 }}>{t('confirm_delete_body')}</p></div>) as any}
        confirmLabel={t('confirm_delete')}
        cancelLabel={t('cancel')}
        onConfirm={handleDelete}
        onCancel={() => setDeleting(null)}
      />

      <DependencyDialog
        open={depDialog !== null}
        message={depDialog ? tDeps('product_delete', { name: shownName(depDialog.entity), count: depDialog.refs.usageCount }) : ''}
        question={tDeps('question')}
        references={depDialog?.refs.references ?? []}
        referenceLabel={dependencyReferenceLabel}
        moreLabel={depDialog && depDialog.refs.usageCount > depDialog.refs.references.length
          ? tDeps('more', { n: depDialog.refs.usageCount - depDialog.refs.references.length }) : null}
        confirmLabel={tDeps('continue')}
        cancelLabel={tDeps('cancel')}
        onConfirm={depContinue}
        onCancel={() => setDepDialog(null)}
        busy={depBusy}
      />

      {/* #1851: Import System Products */}
      <ImportSystemProductsModal
        open={importOpen}
        onCancel={() => setImportOpen(false)}
        onImported={(result) => {
          setImportOpen(false);
          toast(t('import_done', { n: result.imported.length }) + (result.skipped.length > 0 ? ` ${t('import_skipped', { n: result.skipped.length })}` : ''), 'success');
          load();
        }}
      />
    </div>
  );
}

// ─── Styles ───────────────────────────────────────────────────────────────────

/** The row the Professional Services chips wrap in, in both modes. */
const chipRowStyle: React.CSSProperties = { display: 'flex', flexWrap: 'wrap', gap: 8 };

/**
 * A linked Professional Service as the read-only card shows it: the editor's own
 * selected chip, through the same helper, so the two halves cannot colour the
 * same selection differently (#799). It is a `<span>` and not a disabled
 * checkbox, and it loses only the pointer the editor's chip carries.
 */
const selectedChipStyle: React.CSSProperties = { ...chipCheckboxLabel(true), cursor: 'default' };

/** #945: the line that flags a retired Billing Frequency for correction. */
const legacyFrequencyNoticeStyle: React.CSSProperties = {
  fontSize: 11, color: '#8a6d1f', marginTop: 4,
};

function chipCheckboxLabel(checked: boolean): React.CSSProperties {
  return {
    display: 'flex', alignItems: 'center', padding: '4px 12px', borderRadius: 12,
    border: `1px solid ${checked ? '#bfdbfe' : '#e5e7eb'}`,
    background: checked ? '#eff6ff' : 'transparent',
    color: checked ? '#1d4ed8' : 'inherit',
    cursor: 'pointer', fontSize: 13, fontWeight: 500, userSelect: 'none',
  };
}
