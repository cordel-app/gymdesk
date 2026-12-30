'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useLocale } from 'next-intl';
import { useRouter } from 'next/navigation';
import { useApiClient } from '@/lib/apiClient';
import { useGym } from '@/context/GymContext';
import { useToast } from '@/components/Toast';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { ContextMenu, ContextMenuItem } from '@/components/ContextMenu';
import { CrudModal } from '@/components/CrudModal';
import { ViewAuditLogButton } from '@/components/ViewAuditLogButton';
import { StatusBadge } from '@/components/StatusBadge';
import { StatusToggle } from '@/components/StatusToggle';
import { StatusFilter } from '@/components/StatusFilter';
import { FilterBar, FilterField, filterControlStyle } from '@/components/FilterBar';
import { sortableHeaderBandStyle } from '@/components/SortableHeader';
import { GymFinancialDataSecuritySection } from '@/components/gyms/GymFinancialDataSecuritySection';
import { GymPaymentTokenSecuritySection } from '@/components/gyms/GymPaymentTokenSecuritySection';
import { GymWebsiteIntegrationSection } from '@/components/gyms/GymWebsiteIntegrationSection';
import { TaxProfileSection } from '@/app/[locale]/tax-compliance/TaxProfileSection';
import type { TaxProfileOptions } from '@/app/[locale]/tax-compliance/taxComplianceView';
import { GymForm } from '@/components/gyms/GymForm';
import { Tabs } from '@/components/Tabs';
import { YesNoToggle, YesNoToggleValue } from '@/components/YesNoToggle';
import { TAX_PROFILE_LAYOUT } from '@/app/[locale]/tax-compliance/taxComplianceView';
import {
  GYM_CARD_TABS, GYM_MODULES, gymModuleForm, gymModuleLabelKey,
  type GymCardTab, type GymModuleStates,
} from '@/lib/gymModules';
import {
  GYM_CONTACT_LAYOUT,
  emptyGymForm,
  gymFormErrors,
  gymSaveErrorKey,
  gymToForm,
  toGymPayload,
  type GymFormField,
  type GymFormValues } from '@/components/gyms/gymForm';
import {
  bodyTextColor, cardBackgroundColor, errorTextColor, formControlStyle, formFieldLabelStyle,
  mutedTextColor, secondaryBtnSmall, separatorColor,
} from '@/components/formChrome';
import { cardSurfaceStyle, primaryBtnSmall, primaryBtnStyle } from '@/components/ui';
import {
  LIST_GRID_ROW_CLASS, LIST_MIN_WIDTH_CLASS, type ListGridColumn,
  listCellClasses, listScrollerClass } from '@/components/listChrome';
import { inlineActionsRowStyle } from '@/components/formChrome';
import { useGymFormatSettings } from '@/lib/useGymFormatSettings';
import { formatGymDate, formatGymDateTime } from '@/lib/gymFormat';
import { fromDateTimeLocalValue, maintenanceFormatSettings, toDateTimeLocalValue } from '@/lib/gymMaintenance';

// ─── Types ────────────────────────────────────────────────────────────────────

interface GymTheme {
  id: string;
  name: string;
}

/** #636: the gym's Payment Provider, joined from the Cordel catalogue. */
interface GymPaymentProvider {
  id: number;
  name: string;
  provider_key: string;
  status: 'active' | 'inactive';
  is_default: boolean;
}

interface PaymentProviderOption {
  id: number;
  name: string;
  provider_key: string;
  is_default: boolean;
  status: 'active' | 'inactive';
}

interface Gym {
  id: string;
  name: string;
  slug: string;
  plan: string;
  description: string | null;
  status: 'active' | 'inactive' | 'maintenance' | 'deleted';
  /** #3614: UTC instant of the expected end of a Maintenance; null outside one. */
  maintenance_until: string | null;
  /** #4192: the page the Members App's payment consent links to; null before one is entered. */
  terms_conditions_url: string | null;
  /** #4629: the gym's own native app, if it has one. */
  mobile_app_id?: string | null;
  mobile_app_scheme?: string | null;
  theme: GymTheme | null;
  payment_provider_id: number;
  payment_provider: GymPaymentProvider | null;
  created_at: string;
  created_by: string | null;
  modified_at: string | null;
  modified_by: string | null;
  deleted_at: string | null;
  deleted_by: string | null;
  storage_configured: boolean;
  storage_folder_prefix: string | null;
  storage_initialized_at: string | null;
  /** #4580: every Application Module resolved to on/off. */
  modules?: Partial<GymModuleStates>;
}

// #3614: `maintenance` blocks both apps until a superadmin changes it back by hand.
const STATUSES = ['active', 'inactive', 'maintenance'] as const;

type EditForm = {
  /** #3931: general, contact and fiscal information — the one Gym form. */
  gym: GymFormValues;
  status: (typeof STATUSES)[number];
  /** #3614: `datetime-local` value (browser zone), only sent while `status` is maintenance. */
  maintenance_until: string;
  /** #4580: the Modules tab's toggles, committed by the same Save. */
  modules: GymModuleStates;
};

/** #4580: the fiscal fields live on the Tax Information tab; every other field on General. */
const FISCAL_FIELDS = new Set<string>(TAX_PROFILE_LAYOUT.map((l) => l.key));

type InlineNew = {
  /** #3931: general, contact and fiscal information; #636: provider pre-populated. */
  gym: GymFormValues;
  fieldErrors: Partial<Record<GymFormField, string>>;
  saving: boolean;
  error: string | null;
};

/**
 * #542: structured failure detail returned by
 * `POST /platform/gyms/:id/storage/initialize`. A toast disappears before an
 * admin can read it, so the failure is also pinned into the gym's Storage
 * section as a copyable report.
 */
interface StorageErrorDetails {
  operation: string;
  message: string;
  name: string | null;
  code: string | null;
  httpStatusCode: number | null;
  requestId: string | null;
  attempts: number | null;
  key: string | null;
  bucket: string | null;
  causes: string[];
}

interface StorageDiagnostics {
  endpointHost: string | null;
  endpointProtocol: string | null;
  endpointPath: string | null;
  endpointMalformed: boolean;
  bucket: string | null;
  accessKeyIdLength: number;
  secretAccessKeyLength: number;
  missingConfig: string[];
}

type StorageFailure = {
  gymId: string;
  status: number | null;
  message: string;
  details: StorageErrorDetails | null;
  diagnostics: StorageDiagnostics | null;
  at: string;
};

// ─── List columns ─────────────────────────────────────────────────────────────

/**
 * #1011 stage 4 — the row and the header band are laid out from one declaration
 * rather than restating widths at each other (#637's shape, which stage 3's
 * eight card lists already adopted). The header folded the chevron and the `⋮`
 * into one 68px cell while the row rendered two.
 *
 * `mobile` says what each column is on a phone. The gym's name is the row's
 * identity and its status is the one state worth seeing without tapping; the
 * description, the author and the date are read in the expanded card.
 */
interface ListColumn extends ListGridColumn {
  /** Header label, a key in the `gyms` namespace. Absent = no title. */
  labelKey?: string;
  /** Fixed track width in px — also the minimum for a flexible column. */
  width: number;
  /** Set on a flexible column: it becomes minmax(width, growfr). */
  grow?: number;
}

const LIST_COLUMNS: ListColumn[] = [
  { key: 'name', labelKey: 'col_name', width: 140, grow: 2, mobile: 'name' },
  { key: 'description', labelKey: 'col_description', width: 160, grow: 3, mobile: 'secondary' },
  { key: 'created', labelKey: 'col_created', width: 100, mobile: 'secondary' },
  { key: 'created_by', labelKey: 'col_created_by', width: 110, mobile: 'secondary' },
  { key: 'status', labelKey: 'col_status', width: 90, mobile: 'keep' },
  // The chevron is the row's own affordance rather than a value, so it stays.
  { key: 'expand', width: 14, mobile: 'keep' },
  { key: 'actions', width: 44, mobile: 'actions' },
];

/** The mobile class a column's header cell and its row cells share (#1011). */
const CELL_CLASS = listCellClasses(LIST_COLUMNS);

const LIST_COLUMN_GAP = 10;
/** This list's own horizontal inset — a card row. */
const ROW_PADDING_X = 16;

const LIST_GRID_COLUMNS = LIST_COLUMNS
  .map((c) => (c.grow ? `minmax(${c.width}px, ${c.grow}fr)` : `${c.width}px`))
  .join(' ');

/** Tracks + gaps + a row's horizontal padding: below this the list scrolls. */
const LIST_MIN_WIDTH =
  LIST_COLUMNS.reduce((sum, c) => sum + c.width, 0)
  + LIST_COLUMN_GAP * (LIST_COLUMNS.length - 1)
  + ROW_PADDING_X * 2;

// ─── Page ─────────────────────────────────────────────────────────────────────

export default function SystemGymsPage() {
  const t = useTranslations('system_gyms');
  // #4629: a refusal the API names by code is said in the operator's language.
  const gymSaveErrorMessage = (err: any): string => {
    const key = gymSaveErrorKey(err?.body?.code);
    return key ? t(key) : (err?.message ?? t('error_generic'));
  };
  const tStatus = useTranslations('status');
  // #1052: Website Integration keeps its own copy — the section moved from the
  // gym's Configuration group to this card, the words did not change.
  const tWebsite = useTranslations('website_integration');
  const locale = useLocale();
  const router = useRouter();
  const { apiFetch } = useApiClient();
  const fmt = useGymFormatSettings();
  const { isSuperadmin, refreshGyms, loading: gymLoading } = useGym();
  const { toast } = useToast();

  const [gyms, setGyms] = useState<Gym[]>([]);
  const [paymentProviders, setPaymentProviders] = useState<PaymentProviderOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [statusFilter, setStatusFilter] = useState('');

  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [editingId, setEditingId] = useState<string | null>(null);
  const [statusSavingId, setStatusSavingId] = useState<string | null>(null);
  const [editForm, setEditForm] = useState<EditForm>({ gym: emptyGymForm(null), status: 'active', maintenance_until: '', modules: gymModuleForm(null) });
  // #4580: the tab each expanded card shows (General until another is picked).
  const [cardTabs, setCardTabs] = useState<Record<string, GymCardTab>>({});
  const tabOf = (gymId: string): GymCardTab => cardTabs[gymId] ?? 'general';
  const selectTab = (gymId: string, tab: GymCardTab) => setCardTabs((prev) => ({ ...prev, [gymId]: tab }));
  const [editSaving, setEditSaving] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  const [editFieldErrors, setEditFieldErrors] = useState<Partial<Record<GymFormField, string>>>({});
  const [taxOptions, setTaxOptions] = useState<TaxProfileOptions | null>(null);

  const [inlineNew, setInlineNew] = useState<InlineNew | null>(null);

  const [details, setDetails] = useState<Gym | null>(null);
  const [deleting, setDeleting] = useState<Gym | null>(null);
  const [initializingStorageId, setInitializingStorageId] = useState<string | null>(null);
  const [storageFailure, setStorageFailure] = useState<StorageFailure | null>(null);

  useEffect(() => {
    if (gymLoading) return;
    if (!isSuperadmin) { router.replace(`/${locale}`); return; }
  }, [gymLoading, isSuperadmin]);

  useEffect(() => {
    if (!gymLoading && isSuperadmin) load();
  }, [gymLoading, isSuperadmin, statusFilter]);

  async function load() {
    setLoading(true);
    try {
      // #636: only active providers are assignable, so the dropdown is loaded
      // filtered rather than filtered again in the browser.
      const [gymRows, providers, options] = await Promise.all([
        apiFetch<Gym[]>(`/platform/gyms${statusFilter ? `?status=${statusFilter}` : ''}`),
        apiFetch<PaymentProviderOption[]>('/platform/payment-providers?status=active'),
        apiFetch<TaxProfileOptions>('/platform/gyms/tax-profile-options'),
      ]);
      setGyms(gymRows);
      setPaymentProviders(providers);
      setTaxOptions(options);
    } catch (err: any) {
      toast(err.message ?? t('error_load'));
    } finally {
      setLoading(false);
    }
  }

  /** The default provider a new gym is pre-populated with (#636 §1). */
  function defaultProviderId(): number | null {
    return paymentProviders.find((p) => p.is_default)?.id ?? paymentProviders[0]?.id ?? null;
  }

  // ─── Accordion ──────────────────────────────────────────────────────────────

  function toggleExpand(id: string) {
    if (editingId === id) return;
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }

  // ─── Inline new ─────────────────────────────────────────────────────────────

  function openInlineNew(prefill?: { name: string; description: string; payment_provider_id?: number | null }) {
    const gym = emptyGymForm(prefill?.payment_provider_id ?? defaultProviderId());
    setInlineNew({
      gym: { ...gym, name: prefill?.name ?? '', description: prefill?.description ?? '' },
      fieldErrors: {},
      saving: false,
      error: null,
    });
    setTimeout(() => document.getElementById('gym-new-name')?.focus(), 50);
  }

  function cancelInlineNew() { setInlineNew(null); }

  async function saveInlineNew() {
    if (!inlineNew) return;
    // #3931: every required field of the three sections, each said beside itself.
    const fieldErrors = gymFormErrors(inlineNew.gym);
    if (Object.keys(fieldErrors).length > 0) {
      setInlineNew({ ...inlineNew, fieldErrors, error: t('error_form_incomplete') });
      return;
    }
    setInlineNew({ ...inlineNew, fieldErrors: {}, saving: true, error: null });
    try {
      await apiFetch<Gym>('/platform/gyms', {
        method: 'POST',
        body: JSON.stringify(toGymPayload(inlineNew.gym)),
      });
      setInlineNew(null);
      await load();
      await refreshGyms();
    } catch (err: any) {
      setInlineNew({ ...inlineNew, saving: false, error: gymSaveErrorMessage(err) });
    }
  }

  // ─── Edit ────────────────────────────────────────────────────────────────────

  function openEdit(gym: Gym) {
    setEditingId(gym.id);
    setEditForm({
      gym: gymToForm(gym as any, gym.payment_provider?.id ?? gym.payment_provider_id ?? defaultProviderId()),
      status: gym.status === 'deleted' ? 'active' : gym.status,
      maintenance_until: toDateTimeLocalValue(gym.maintenance_until),
      modules: gymModuleForm(gym.modules),
    });
    setEditError(null);
    setEditFieldErrors({});
    setExpanded((prev) => new Set([...prev, gym.id]));
  }

  function cancelEdit() { setEditingId(null); setEditError(null); setEditFieldErrors({}); }

  async function handleSave(gym: Gym) {
    // #4192: a gym created before the Terms & Conditions URL existed may be
    // saved without one; once on file it is required (replaced, never cleared).
    const fieldErrors = gymFormErrors(editForm.gym, { requireTermsUrl: !!gym.terms_conditions_url });
    setEditFieldErrors(fieldErrors);
    if (Object.keys(fieldErrors).length > 0) {
      // #4580: the form spans two tabs; show the one holding the first missing field.
      const fields = Object.keys(fieldErrors);
      selectTab(gym.id, fields.every((f) => FISCAL_FIELDS.has(f)) ? 'tax' : 'general');
      setEditError(t('error_form_incomplete'));
      return;
    }
    const maintenanceUntil = editForm.status === 'maintenance' ? fromDateTimeLocalValue(editForm.maintenance_until) : null;
    if (editForm.status === 'maintenance' && !maintenanceUntil) { selectTab(gym.id, 'general'); setEditError(t('error_maintenance_until_required')); return; }
    setEditSaving(true); setEditError(null);
    try {
      await apiFetch(`/platform/gyms/${gym.id}`, {
        method: 'PUT',
        // #3931: one Save for the general, contact and fiscal information.
        body: JSON.stringify({
          ...toGymPayload(editForm.gym),
          status: editForm.status,
          ...(editForm.status === 'maintenance' ? { maintenance_until: maintenanceUntil } : {}),
          // #4580: the Modules tab's toggles, every module named.
          modules: editForm.modules,
        }),
      });
      setEditingId(null);
      await load();
      await refreshGyms();
    } catch (err: any) {
      setEditError(gymSaveErrorMessage(err));
    } finally {
      setEditSaving(false);
    }
  }

  // ─── Duplicate ───────────────────────────────────────────────────────────────

  function handleDuplicate(gym: Gym) {
    openInlineNew({
      name: `Copy of ${gym.name}`,
      description: gym.description ?? '',
      payment_provider_id: gym.payment_provider?.id ?? gym.payment_provider_id ?? null,
    });
  }

  // ─── Delete ──────────────────────────────────────────────────────────────────

  async function handleDelete() {
    if (!deleting) return;
    try {
      await apiFetch(`/platform/gyms/${deleting.id}`, { method: 'DELETE' });
      setDeleting(null);
      if (editingId === deleting.id) setEditingId(null);
      setExpanded((prev) => { const next = new Set(prev); next.delete(deleting.id); return next; });
      await load();
      await refreshGyms();
    } catch (err: any) {
      setDeleting(null);
      toast(err.message ?? t('error_generic'));
    }
  }

  // ─── Storage (#417) ─────────────────────────────────────────────────────────

  async function handleInitializeStorage(gym: Gym) {
    setInitializingStorageId(gym.id);
    setStorageFailure(null);
    try {
      await apiFetch(`/platform/gyms/${gym.id}/storage/initialize`, { method: 'POST' });
      await load();
      // #4050: the gym's storage_folder_prefix now exists, so the global
      // GymContext must reload it too — every upload control reads
      // activeGym.storage_folder_prefix through gymStorageBlock() and would
      // keep reporting "not initialized" until a reload otherwise.
      await refreshGyms();
    } catch (err: any) {
      // #542: keep the toast for immediacy, but pin the full report to the
      // row — the toast alone was too small/short-lived to diagnose from.
      toast(err.message ?? t('error_storage_initialize'));
      setStorageFailure({
        gymId: gym.id,
        status: err.status ?? null,
        message: err.message ?? t('error_storage_initialize'),
        details: err.body?.details ?? null,
        diagnostics: err.body?.diagnostics ?? null,
        at: new Date().toISOString(),
      });
    } finally {
      setInitializingStorageId(null);
    }
  }

  /** Plain-text report an admin can paste straight into a support ticket. */
  function storageFailureReport(failure: StorageFailure): string {
    const lines = [
      `Gym: ${failure.gymId}`,
      `When: ${failure.at}`,
      `HTTP status: ${failure.status ?? '—'}`,
      `Error: ${failure.message}`,
    ];
    if (failure.details) {
      const d = failure.details;
      lines.push(
        `Operation: ${d.operation}`,
        `Failing key: ${d.key ?? '—'}`,
        `Bucket: ${d.bucket ?? '—'}`,
        `R2 error: ${d.name ?? '—'}${d.code && d.code !== d.name ? ` (${d.code})` : ''}`,
        `R2 HTTP status: ${d.httpStatusCode ?? '—'}`,
        `Request ID: ${d.requestId ?? '—'}`,
        `Attempts: ${d.attempts ?? '—'}`,
      );
      if (d.causes.length > 0) lines.push(`Caused by: ${d.causes.join(' ← ')}`);
    }
    if (failure.diagnostics) {
      const g = failure.diagnostics;
      lines.push(
        `Endpoint: ${g.endpointProtocol ?? '—'}://${g.endpointHost ?? '—'}${g.endpointPath ?? ''}`,
        `Endpoint malformed: ${g.endpointMalformed ? 'yes' : 'no'}`,
        `Configured bucket: ${g.bucket ?? '—'}`,
        `Access key ID length: ${g.accessKeyIdLength}`,
        `Secret access key length: ${g.secretAccessKeyLength}`,
        `Missing env vars: ${g.missingConfig.length > 0 ? g.missingConfig.join(', ') : 'none'}`,
      );
    }
    return lines.join('\n');
  }

  // ─── Helpers ─────────────────────────────────────────────────────────────────

  function fmtDate(iso: string) {
    return formatGymDate(iso, fmt);
  }

  // ─── Render ──────────────────────────────────────────────────────────────────

  function renderInlineNewRow() {
    if (!inlineNew) return null;
    return (
      <div style={cardStyle}>
        <div style={{ padding: '16px 20px' }}>
          <GymForm
            idPrefix="gym-new"
            values={inlineNew.gym}
            onChange={(gym) => setInlineNew({ ...inlineNew, gym })}
            errors={inlineNew.fieldErrors}
            paymentProviders={paymentProviders}
            options={taxOptions}
          />
          {inlineNew.error && <p style={errorStyle}>{inlineNew.error}</p>}
          <div style={inlineActionsRowStyle}>
            <button onClick={cancelInlineNew} style={secondaryBtnSmall}>{t('cancel')}</button>
            <button onClick={saveInlineNew} disabled={inlineNew.saving} style={primaryBtnSmall()}>
              {inlineNew.saving ? t('saving') : t('save_changes')}
            </button>
          </div>
        </div>
      </div>
    );
  }

  // ─── Status toggle (#4021) ──────────────────────────────────────────────────
  // The expanded card's one Status control, in its top-right corner: Active /
  // Inactive / Maintenance, the values the dropdown it replaced offered, drawn in
  // the Theme's toggle colours. In Edit mode it sets the draft the card's Save
  // sends; on the read-only card Active and Inactive persist at once through the
  // existing `PUT /platform/gyms/:id` (a status-only body), while Maintenance opens
  // Edit mode with it chosen, because the server requires its expected end
  // (`maintenance_until`) and that field lives in the form.
  async function handleStatusChange(gym: Gym, next: EditForm['status']) {
    if (editingId === gym.id) { setEditForm((f) => ({ ...f, status: next })); return; }
    if (next === 'maintenance') {
      openEdit(gym);
      setEditForm((f) => ({ ...f, status: 'maintenance' }));
      return;
    }
    setStatusSavingId(gym.id);
    try {
      await apiFetch(`/platform/gyms/${gym.id}`, { method: 'PUT', body: JSON.stringify({ status: next }) });
      await load();
      await refreshGyms();
    } catch (err: any) {
      toast(err.message ?? t('error_generic'));
    } finally {
      setStatusSavingId(null);
    }
  }

  function renderStatusToggleRow(gym: Gym) {
    const isEditing = editingId === gym.id;
    const value = isEditing ? editForm.status : gym.status;
    return (
      <div style={{ display: 'flex', justifyContent: 'flex-end', padding: '12px 20px 0', borderTop: `1px solid ${separatorColor}` }}>
        <StatusToggle
          tone="theme"
          ariaLabel={t('label_status')}
          options={STATUSES.map((s) => ({ value: s, label: tStatus(s) }))}
          value={value}
          onChange={(next) => handleStatusChange(gym, next as EditForm['status'])}
          disabled={statusSavingId === gym.id || (isEditing && editSaving)}
        />
      </div>
    );
  }

  /**
   * #4580: the Modules tab — one switch per Application Module. Read-only in
   * the expanded card (#797: a value, not a control); `⋮ → Edit` makes them
   * toggles committed by the form's Save. Switching a module off hides its
   * sections in both apps for this gym; it deletes nothing.
   */
  function renderModules(gym: Gym, editing: boolean) {
    const states = editing ? editForm.modules : gymModuleForm(gym.modules);
    return (
      <>
        <SectionHeader title={t('section_modules')} />
        <p style={{ margin: '0 0 8px', fontSize: 13, color: mutedTextColor }}>{t('modules_hint')}</p>
        {GYM_MODULES.map((module) => {
          const label = t(gymModuleLabelKey(module) as any);
          return (
            <div key={module} style={{ display: 'grid', gridTemplateColumns: '1fr auto', alignItems: 'center', gap: 10, padding: '6px 0' }}>
              <div style={{ fontSize: 13, fontWeight: 500, color: bodyTextColor }}>{label}</div>
              {editing ? (
                <YesNoToggle
                  checked={states[module]}
                  disabled={editSaving}
                  onChange={(on) => setEditForm({ ...editForm, modules: { ...editForm.modules, [module]: on } })}
                  yesLabel={t('module_enabled')}
                  noLabel={t('module_disabled')}
                  ariaLabel={label}
                />
              ) : (
                <YesNoToggleValue
                  checked={states[module]}
                  yesLabel={t('module_enabled')}
                  noLabel={t('module_disabled')}
                  ariaLabel={label}
                />
              )}
            </div>
          );
        })}
      </>
    );
  }

  function renderGymRow(gym: Gym) {
    const isExpanded = expanded.has(gym.id);
    const isEditing = editingId === gym.id;

    const descText = gym.description
      ? gym.description.length > 60 ? gym.description.slice(0, 60) + '…' : gym.description
      : '—';

    const menuItems: ContextMenuItem[] = [
      { kind: 'details' as const, label: t('details'), onClick: () => setDetails(gym) },
      { kind: 'edit' as const, label: t('edit'), onClick: () => openEdit(gym) },
      { label: t('duplicate'), onClick: () => handleDuplicate(gym) },
      { kind: 'delete' as const, label: t('delete'), onClick: () => setDeleting(gym), danger: true },
    ];

    return (
      <div key={gym.id} style={cardStyle}>
        {/* Collapsed header */}
        <div className={LIST_GRID_ROW_CLASS} style={rowStyle} onClick={() => toggleExpand(gym.id)}>
          <div className={CELL_CLASS.name} title={gym.name} style={{ fontWeight: 600, fontSize: 15, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {gym.name}
          </div>
          <div className={CELL_CLASS.description} style={{ fontSize: 13, color: mutedTextColor, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {descText}
          </div>
          <div className={CELL_CLASS.created} style={{ fontSize: 13, color: mutedTextColor }}>
            {fmtDate(gym.created_at)}
          </div>
          <div className={CELL_CLASS.created_by} style={{ fontSize: 13, color: mutedTextColor, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {gym.created_by ?? '—'}
          </div>
          <div className={CELL_CLASS.status}>
            <StatusBadge status={gym.status} label={tStatus(gym.status)} />
          </div>
          <span className={CELL_CLASS.expand} style={{ fontSize: 14, color: mutedTextColor, transform: isExpanded ? 'rotate(180deg)' : 'none', transition: 'transform 0.15s' }}>▾</span>
          <div className={CELL_CLASS.actions} onClick={(e) => e.stopPropagation()}>
            <ContextMenu items={menuItems} ariaLabel={`Actions for ${gym.name}`} />
          </div>
        </div>

        {(isExpanded || isEditing) && renderStatusToggleRow(gym)}

        {/* #4580: the card's tabs — General, Tax Information, Web Integration,
            Modules and Financial Data Security (#4828) — in the read-only card and in the Edit
            form alike. The Edit form's draft is the page's, so switching tabs
            discards nothing, and its one Save commits every tab. */}
        {(isExpanded || isEditing) && (
          <div style={{ padding: '4px 20px 0' }}>
            <Tabs
              tabs={GYM_CARD_TABS}
              active={tabOf(gym.id)}
              onChange={(tab) => selectTab(gym.id, tab)}
              label={(key) => t(key as any)}
              ariaLabel={gym.name}
            />
          </div>
        )}

        {/* Inline edit */}
        {isEditing && (
          <div style={{ padding: '8px 20px 16px' }}>
            {tabOf(gym.id) === 'general' && (
                <GymForm
                  idPrefix={`gym-${gym.id}`}
                  values={editForm.gym}
                  onChange={(next) => setEditForm({ ...editForm, gym: next })}
                  errors={editFieldErrors}
                  termsUrlRequired={!!gym.terms_conditions_url}
                  part="general"
                  paymentProviders={[
                    ...paymentProviders,
                    // #636: a provider deactivated since assignment is still listed
                    // for this gym — otherwise saving any other field would move it.
                    ...(gym.payment_provider && !paymentProviders.some((p) => p.id === gym.payment_provider!.id)
                      ? [{ id: gym.payment_provider.id, name: `${gym.payment_provider.name} (${tStatus(gym.payment_provider.status)})` }]
                      : []),
                  ]}
                  options={taxOptions}
                  generalExtra={(
                    <>
                      {editForm.status === 'maintenance' && (
                        <div>
                          <label style={formFieldLabelStyle} htmlFor={`maintenance-until-${gym.id}`}>{t('label_maintenance_until')} *</label>
                          <input
                            id={`maintenance-until-${gym.id}`}
                            type="datetime-local"
                            value={editForm.maintenance_until}
                            onChange={(e) => setEditForm({ ...editForm, maintenance_until: e.target.value })}
                            style={formControlStyle}
                          />
                          <p style={{ margin: '4px 0 0', fontSize: 12, color: mutedTextColor }}>{t('maintenance_until_help')}</p>
                        </div>
                      )}
                    </>
                  )}
                />
            )}
            {tabOf(gym.id) === 'tax' && (
                <GymForm
                  idPrefix={`gym-${gym.id}`}
                  values={editForm.gym}
                  onChange={(next) => setEditForm({ ...editForm, gym: next })}
                  errors={editFieldErrors}
                  paymentProviders={[
                    ...paymentProviders,
                    // #636: a provider deactivated since assignment is still listed
                    // for this gym — otherwise saving any other field would move it.
                    ...(gym.payment_provider && !paymentProviders.some((p) => p.id === gym.payment_provider!.id)
                      ? [{ id: gym.payment_provider.id, name: `${gym.payment_provider.name} (${tStatus(gym.payment_provider.status)})` }]
                      : []),
                  ]}
                  options={taxOptions}
                  part="fiscal"
                />
            )}
            {tabOf(gym.id) === 'web' && (
              <>
                <SectionHeader title={tWebsite('title')} />
                <GymWebsiteIntegrationSection gymId={gym.id} />
              </>
            )}
            {tabOf(gym.id) === 'modules' && renderModules(gym, true)}
            {tabOf(gym.id) === 'security' && (
              <>
                <SectionHeader title={t('section_supplier_iban')} />
                <GymFinancialDataSecuritySection gymId={gym.id} />
                <SectionHeader title={t('section_monei_tokens')} />
                <GymPaymentTokenSecuritySection gymId={gym.id} />
              </>
            )}

            {editError && <p style={errorStyle}>{editError}</p>}
            <div style={{ ...inlineActionsRowStyle, marginTop: 16 }}>
              <button onClick={cancelEdit} style={secondaryBtnSmall}>{t('cancel')}</button>
              <button onClick={() => handleSave(gym)} disabled={editSaving} style={primaryBtnSmall()}>
                {editSaving ? t('saving') : t('save_changes')}
              </button>
            </div>
          </div>
        )}

        {/* Read-only expanded tabs */}
        {isExpanded && !isEditing && (
          <div style={{ padding: '0 20px 16px' }}>
            {tabOf(gym.id) === 'general' && (
              <>
                <SectionHeader title={t('section_general')} />
                <DetailRow label={t('label_description')} value={gym.description ?? '—'} />
                <DetailRow label={t('label_terms_conditions_url')} value={gym.terms_conditions_url ?? '—'} />
                <DetailRow label={t('label_mobile_app_id')} value={gym.mobile_app_id ?? '—'} />
                <DetailRow label={t('label_mobile_app_scheme')} value={gym.mobile_app_scheme ?? '—'} />
                <DetailRow label={t('label_status')} value={tStatus(gym.status)} />
                {gym.status === 'maintenance' && (
                  <DetailRow label={t('label_maintenance_until')} value={gym.maintenance_until ? formatGymDateTime(gym.maintenance_until, maintenanceFormatSettings(fmt, gym as any)) : '—'} />
                )}

                <SectionHeader title={t('section_configuration')} />
                <DetailRow label={t('label_plan')} value={gym.plan} />
                <DetailRow label={t('label_theme')} value={gym.theme?.name ?? '—'} />
                <DetailRow label={t('label_payment_provider')} value={gym.payment_provider?.name ?? '—'} />

                <SectionHeader title={t('section_storage')} />
                <DetailRow
                  label={t('label_status')}
                  value={gym.storage_initialized_at ? t('storage_initialized') : t('storage_not_initialized')}
                />
                {gym.storage_initialized_at && (
                  <>
                    <DetailRow label={t('storage_initialized_at')} value={fmtDate(gym.storage_initialized_at)} />
                    <DetailRow label={t('storage_folder')} value={gym.storage_folder_prefix ?? '—'} />
                  </>
                )}
                {!gym.storage_configured && (
                  <p style={{ margin: '8px 0 0', fontSize: 13, color: errorTextColor }}>{t('storage_not_configured')}</p>
                )}
                <div style={{ marginTop: 8 }}>
                  <button
                    onClick={() => handleInitializeStorage(gym)}
                    disabled={initializingStorageId === gym.id}
                    style={secondaryBtnSmall}
                  >
                    {initializingStorageId === gym.id ? t('initializing_storage') : t('btn_initialize_storage')}
                  </button>
                </div>
                {storageFailure?.gymId === gym.id && (
                  <StorageFailurePanel
                    failure={storageFailure}
                    report={storageFailureReport(storageFailure)}
                    onDismiss={() => setStorageFailure(null)}
                    onCopied={() => toast(t('storage_report_copied'), 'success')}
                    t={t}
                  />
                )}

                {/* #3931: the contact person, read-only; `⋮ → Edit` writes it. */}
                <SectionHeader title={t('section_contact')} />
                {GYM_CONTACT_LAYOUT.map(({ key }) => (
                  <DetailRow key={key} label={t(key === 'contact_region' ? 'label_region' : `label_${key}`)} value={(gym as any)[key] || '—'} />
                ))}

                <SectionHeader title={t('section_notes')} />
                <p style={{ margin: '4px 0 0', fontSize: 13, color: mutedTextColor, fontStyle: 'italic' }}>{t('notes_placeholder')}</p>
              </>
            )}
            {tabOf(gym.id) === 'tax' && (
              <>
                {/* #2648 stage 8: Cordel → Gyms → [Gym] → Fiscal Information, the
                    same Tax Profile editor Settings → Tax & Compliance renders,
                    run against this row's gym. These fields are what every
                    receipt and invoice prints as the issuer. */}
                <SectionHeader title={t('section_fiscal')} />
                {/* #3931: read-only here — `⋮ → Edit` is the one entry point that
                    edits the gym's fiscal information. */}
                <TaxProfileSection gymId={gym.id} canWrite={false} />
              </>
            )}
            {tabOf(gym.id) === 'web' && (
              <>
                {/* #1052: Cordel → Gyms → [Gym] → Website Integration. The section
                    reads this row's gym, not the selected one, and is loaded when
                    the card is expanded. */}
                <SectionHeader title={tWebsite('title')} />
                <GymWebsiteIntegrationSection gymId={gym.id} />
              </>
            )}
            {tabOf(gym.id) === 'modules' && renderModules(gym, false)}
            {tabOf(gym.id) === 'security' && (
              <>
                <SectionHeader title={t('section_supplier_iban')} />
                <GymFinancialDataSecuritySection gymId={gym.id} />
                <SectionHeader title={t('section_monei_tokens')} />
                <GymPaymentTokenSecuritySection gymId={gym.id} />
              </>
            )}
          </div>
        )}
      </div>
    );
  }

  if (gymLoading || !isSuperadmin) return null;

  return (
    <div>
      {/* Header */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 16, flexWrap: 'wrap', gap: 10 }}>
        <h1 style={{ margin: 0 }}>{t('title')}</h1>
        <button onClick={() => openInlineNew()} style={primaryBtnStyle()} disabled={inlineNew !== null}>
          {t('add')}
        </button>
      </div>

      {/* #3932: the Nutrition Plan Templates filter bar — the Status filter
          moves out of the title row into a labelled FilterField. */}
      <FilterBar>
        <FilterField label={t('col_status')} htmlFor="gyms-status">
          <StatusFilter
            id="gyms-status"
            value={statusFilter}
            onChange={setStatusFilter}
            options={STATUSES.map((s) => ({ value: s, label: tStatus(s) }))}
            allLabel={tStatus('all')}
            style={filterControlStyle}
          />
        </FilterField>
      </FilterBar>

      {/* Gym list */}
      {loading ? (
        <p style={{ color: mutedTextColor }}>{t('loading')}</p>
      ) : gyms.length === 0 && !inlineNew ? (
        <>
          {renderInlineNewRow()}
          <p style={{ color: mutedTextColor }}>{t('empty')}</p>
        </>
      ) : (
        /* The header band and the cards share LIST_GRID_COLUMNS and scroll
           together, so they cannot fall out of line, and a narrow viewport
           scrolls the list instead of the page (#1011). */
        <div className={listScrollerClass('collapse')} style={{ overflowX: 'auto' }}>
          <div className={LIST_MIN_WIDTH_CLASS} style={{ minWidth: LIST_MIN_WIDTH }}>
            {/* Column headers */}
            <div className={LIST_GRID_ROW_CLASS} style={colHeaderStyle}>
              {LIST_COLUMNS.map((col) => (
                <div key={col.key} className={CELL_CLASS[col.key]}>
                  {col.labelKey ? t(col.labelKey) : null}
                </div>
              ))}
            </div>

            {/* Inline new row */}
            {renderInlineNewRow()}

            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {gyms.map(renderGymRow)}
            </div>
          </div>
        </div>
      )}

      {/* Details modal */}
      <CrudModal
        open={details !== null}
        title={t('details_title')}
        error={null}
        saving={false}
        hideSave
        cancelLabel={t('details_close')}
        saveLabel=""
        extraFooter={<ViewAuditLogButton entityType="gym" entityId={details?.id} scope="platform" onNavigate={() => setDetails(null)} />}
        onCancel={() => setDetails(null)}
        onSave={() => setDetails(null)}
      >
        {details && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div style={detailSectionLabelStyle}>{t('section_general')}</div>
            <div>
              <span style={detailLabelStyle}>{t('details_name')}</span>
              <p style={{ margin: '2px 0 0', fontSize: 15, fontWeight: 500 }}>{details.name}</p>
            </div>
            <div>
              <span style={detailLabelStyle}>{t('details_description')}</span>
              <p style={{ margin: '2px 0 0', fontSize: 14, whiteSpace: 'pre-wrap', color: details.description ? bodyTextColor : mutedTextColor }}>
                {details.description ?? '—'}
              </p>
            </div>
            <div>
              <span style={detailLabelStyle}>{t('details_status')}</span>
              <div style={{ marginTop: 4 }}>
                <StatusBadge status={details.status} label={tStatus(details.status)} />
              </div>
            </div>

            <hr style={{ margin: '4px 0', borderColor: separatorColor }} />
            <div style={detailSectionLabelStyle}>{t('section_configuration')}</div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
              <div>
                <span style={detailLabelStyle}>{t('details_slug')}</span>
                <p style={{ margin: '2px 0 0', fontSize: 14 }}><code>{details.slug}</code></p>
              </div>
              <div>
                <span style={detailLabelStyle}>{t('details_plan')}</span>
                <p style={{ margin: '2px 0 0', fontSize: 14 }}>{details.plan}</p>
              </div>
              <div>
                <span style={detailLabelStyle}>{t('details_theme')}</span>
                <p style={{ margin: '2px 0 0', fontSize: 14 }}>{details.theme?.name ?? '—'}</p>
              </div>
              <div>
                <span style={detailLabelStyle}>{t('label_payment_provider')}</span>
                <p style={{ margin: '2px 0 0', fontSize: 14 }}>{details.payment_provider?.name ?? '—'}</p>
              </div>
            </div>

            <hr style={{ margin: '4px 0', borderColor: separatorColor }} />
            <div style={detailSectionLabelStyle}>Audit</div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
              <div>
                <span style={detailLabelStyle}>{t('details_created_at')}</span>
                <p style={{ margin: '2px 0 0', fontSize: 14 }}>{formatGymDateTime(details.created_at, fmt)}</p>
              </div>
              <div>
                <span style={detailLabelStyle}>{t('details_created_by')}</span>
                <p style={{ margin: '2px 0 0', fontSize: 14 }}>{details.created_by ?? '—'}</p>
              </div>
              <div>
                <span style={detailLabelStyle}>{t('details_modified_at')}</span>
                <p style={{ margin: '2px 0 0', fontSize: 14 }}>{details.modified_at ? formatGymDateTime(details.modified_at, fmt) : '—'}</p>
              </div>
              <div>
                <span style={detailLabelStyle}>{t('details_modified_by')}</span>
                <p style={{ margin: '2px 0 0', fontSize: 14 }}>{details.modified_by ?? '—'}</p>
              </div>
              <div>
                <span style={detailLabelStyle}>{t('details_deleted_at')}</span>
                <p style={{ margin: '2px 0 0', fontSize: 14 }}>{details.deleted_at ? formatGymDateTime(details.deleted_at, fmt) : '—'}</p>
              </div>
              <div>
                <span style={detailLabelStyle}>{t('details_deleted_by')}</span>
                <p style={{ margin: '2px 0 0', fontSize: 14 }}>{details.deleted_by ?? '—'}</p>
              </div>
            </div>
          </div>
        )}
      </CrudModal>

      {/* Delete confirm */}
      <ConfirmDialog
        open={deleting !== null}
        message={`${t('confirm_delete_title')}\n\n${t('confirm_delete_body')}`}
        confirmLabel={t('confirm_delete')}
        cancelLabel={t('cancel')}
        onConfirm={handleDelete}
        onCancel={() => setDeleting(null)}
      />
    </div>
  );
}

// ─── Sub-components ───────────────────────────────────────────────────────────

function SectionHeader({ title }: { title: string }) {
  return (
    <div style={{ borderBottom: `1px solid ${separatorColor}`, margin: '16px 0 8px', paddingBottom: 4 }}>
      <span style={{ fontSize: 12, fontWeight: 600, color: mutedTextColor, textTransform: 'uppercase', letterSpacing: '0.05em' }}>{title}</span>
    </div>
  );
}

function DetailRow({ label, value }: { label: string; value: string }) {
  return (
    <div style={{ display: 'flex', gap: 8, padding: '3px 0', fontSize: 13 }}>
      <span style={{ width: 160, flexShrink: 0, color: mutedTextColor }}>{label}</span>
      <span style={{ color: bodyTextColor, flex: 1 }}>{value}</span>
    </div>
  );
}

/**
 * #542: pinned, copyable report for a failed "Initialize Cloudflare Bucket".
 * Stays on screen until dismissed or the next attempt, so an admin can read
 * the R2 error name, the failing object key and the deployment's R2 config
 * instead of chasing a toast that has already faded.
 */
function StorageFailurePanel({
  failure,
  report,
  onDismiss,
  onCopied,
  t,
}: {
  failure: StorageFailure;
  report: string;
  onDismiss: () => void;
  onCopied: () => void;
  t: (key: string, values?: Record<string, string | number>) => string;
}) {
  const d = failure.details;
  const g = failure.diagnostics;
  return (
    <div
      style={{
        marginTop: 10,
        border: `1px solid ${errorTextColor}`,
        borderRadius: 8,
        background: `color-mix(in srgb, ${errorTextColor} 8%, ${cardBackgroundColor})`,
        padding: '10px 12px',
        fontSize: 13,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8 }}>
        <strong style={{ color: errorTextColor, flex: 1 }}>{t('storage_failure_title')}</strong>
        <button onClick={onDismiss} style={secondaryBtnSmall}>{t('btn_dismiss')}</button>
      </div>

      <p style={{ margin: '6px 0 0', color: errorTextColor, wordBreak: 'break-word' }}>{failure.message}</p>

      <div style={{ marginTop: 8 }}>
        <DetailRow label={t('storage_failure_http_status')} value={failure.status != null ? String(failure.status) : '—'} />
        {d && (
          <>
            <DetailRow label={t('storage_failure_operation')} value={d.operation} />
            <DetailRow label={t('storage_failure_key')} value={d.key ?? '—'} />
            <DetailRow label={t('storage_failure_bucket')} value={d.bucket ?? '—'} />
            <DetailRow
              label={t('storage_failure_r2_error')}
              value={d.name ? `${d.name}${d.code && d.code !== d.name ? ` (${d.code})` : ''}` : '—'}
            />
            <DetailRow label={t('storage_failure_r2_status')} value={d.httpStatusCode != null ? String(d.httpStatusCode) : '—'} />
            <DetailRow label={t('storage_failure_request_id')} value={d.requestId ?? '—'} />
            <DetailRow label={t('storage_failure_attempts')} value={d.attempts != null ? String(d.attempts) : '—'} />
            {d.causes.length > 0 && (
              <DetailRow label={t('storage_failure_caused_by')} value={d.causes.join(' ← ')} />
            )}
          </>
        )}
        {g && (
          <>
            <DetailRow
              label={t('storage_failure_endpoint')}
              value={g.endpointMalformed
                ? t('storage_failure_endpoint_malformed')
                : `${g.endpointProtocol ?? '—'}://${g.endpointHost ?? '—'}${g.endpointPath ?? ''}`}
            />
            <DetailRow label={t('storage_failure_configured_bucket')} value={g.bucket ?? '—'} />
            <DetailRow
              label={t('storage_failure_credentials')}
              value={t('storage_failure_credentials_value', {
                keyLen: g.accessKeyIdLength,
                secretLen: g.secretAccessKeyLength,
              })}
            />
            <DetailRow
              label={t('storage_failure_missing_config')}
              value={g.missingConfig.length > 0 ? g.missingConfig.join(', ') : t('storage_failure_missing_none')}
            />
            {g.endpointPath && (
              <p style={{ margin: '6px 0 0', color: 'var(--gd-status-warning, #b9770e)' }}>{t('storage_failure_endpoint_path_hint')}</p>
            )}
          </>
        )}
      </div>

      <div style={{ marginTop: 10 }}>
        <button
          onClick={() => { navigator.clipboard?.writeText(report).then(onCopied, () => undefined); }}
          style={secondaryBtnSmall}
        >
          {t('btn_copy_storage_report')}
        </button>
      </div>
    </div>
  );
}

// ─── Styles ───────────────────────────────────────────────────────────────────

const cardStyle: React.CSSProperties = { ...cardSurfaceStyle, overflow: 'hidden' };

const rowStyle: React.CSSProperties = {
  display: 'grid', gridTemplateColumns: LIST_GRID_COLUMNS,
  alignItems: 'center', gap: LIST_COLUMN_GAP, padding: `12px ${ROW_PADDING_X}px`,
  cursor: 'pointer', userSelect: 'none',
};

// #3932: the Nutrition Plan Templates header band — its type and hairline
// (`sortableHeaderBandStyle`) over this list's own grid geometry.
const colHeaderStyle: React.CSSProperties = {
  display: 'grid', gridTemplateColumns: LIST_GRID_COLUMNS,
  alignItems: 'center', padding: `8px ${ROW_PADDING_X}px`, gap: LIST_COLUMN_GAP,
  ...sortableHeaderBandStyle,
};

const detailLabelStyle: React.CSSProperties = {
  fontSize: 11, fontWeight: 600, color: mutedTextColor, textTransform: 'uppercase', letterSpacing: '0.04em',
};

const detailSectionLabelStyle: React.CSSProperties = {
  fontSize: 11, fontWeight: 700, color: mutedTextColor, textTransform: 'uppercase', letterSpacing: '0.06em',
};

const errorStyle: React.CSSProperties = {
  margin: '8px 0 0', fontSize: 13, color: errorTextColor,
};
