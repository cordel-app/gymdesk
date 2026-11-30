'use client';

import { useEffect, useRef, useState } from 'react';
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
import { StatusFilter } from '@/components/StatusFilter';
import { GymWebsiteIntegrationSection } from '@/components/gyms/GymWebsiteIntegrationSection';
import { TaxProfileSection } from '@/app/[locale]/tax-compliance/TaxProfileSection';
import { btnSmall, cardSurfaceStyle, primaryBtnSmall, primaryBtnStyle } from '@/components/ui';
import {
  LIST_GRID_ROW_CLASS, LIST_MIN_WIDTH_CLASS, type ListGridColumn,
  listCellClasses, listScrollerClass,
} from '@/components/listChrome';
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
}

// #3614: `maintenance` blocks both apps until a superadmin changes it back by hand.
const STATUSES = ['active', 'inactive', 'maintenance'] as const;

type EditForm = {
  name: string;
  description: string;
  status: (typeof STATUSES)[number];
  /** #3614: `datetime-local` value (browser zone), only sent while `status` is maintenance. */
  maintenance_until: string;
  /** #636: mandatory — the select has no empty option. */
  payment_provider_id: number | null;
};

type InlineNew = {
  name: string;
  description: string;
  /** #636: pre-populated with the default provider; cannot be left empty. */
  payment_provider_id: number | null;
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
  const [editForm, setEditForm] = useState<EditForm>({ name: '', description: '', status: 'active', maintenance_until: '', payment_provider_id: null });
  const [editSaving, setEditSaving] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);

  const [inlineNew, setInlineNew] = useState<InlineNew | null>(null);
  const newNameRef = useRef<HTMLInputElement>(null);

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
      const [gymRows, providers] = await Promise.all([
        apiFetch<Gym[]>(`/platform/gyms${statusFilter ? `?status=${statusFilter}` : ''}`),
        apiFetch<PaymentProviderOption[]>('/platform/payment-providers?status=active'),
      ]);
      setGyms(gymRows);
      setPaymentProviders(providers);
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
    setInlineNew({
      name: prefill?.name ?? '',
      description: prefill?.description ?? '',
      payment_provider_id: prefill?.payment_provider_id ?? defaultProviderId(),
      saving: false,
      error: null,
    });
    setTimeout(() => newNameRef.current?.focus(), 50);
  }

  function cancelInlineNew() { setInlineNew(null); }

  async function saveInlineNew() {
    if (!inlineNew) return;
    if (!inlineNew.name.trim()) {
      setInlineNew({ ...inlineNew, error: t('error_required') });
      return;
    }
    if (!inlineNew.payment_provider_id) {
      setInlineNew({ ...inlineNew, error: t('error_payment_provider_required') });
      return;
    }
    setInlineNew({ ...inlineNew, saving: true, error: null });
    try {
      await apiFetch<Gym>('/platform/gyms', {
        method: 'POST',
        body: JSON.stringify({
          name: inlineNew.name.trim(),
          description: inlineNew.description.trim() || null,
          payment_provider_id: inlineNew.payment_provider_id,
        }),
      });
      setInlineNew(null);
      await load();
      await refreshGyms();
    } catch (err: any) {
      setInlineNew({ ...inlineNew, saving: false, error: err.message ?? t('error_generic') });
    }
  }

  // ─── Edit ────────────────────────────────────────────────────────────────────

  function openEdit(gym: Gym) {
    setEditingId(gym.id);
    setEditForm({
      name: gym.name,
      description: gym.description ?? '',
      status: gym.status === 'deleted' ? 'active' : gym.status,
      maintenance_until: toDateTimeLocalValue(gym.maintenance_until),
      payment_provider_id: gym.payment_provider?.id ?? gym.payment_provider_id ?? defaultProviderId(),
    });
    setEditError(null);
    setExpanded((prev) => new Set([...prev, gym.id]));
  }

  function cancelEdit() { setEditingId(null); setEditError(null); }

  async function handleSave(gym: Gym) {
    if (!editForm.name.trim()) { setEditError(t('error_required')); return; }
    if (!editForm.payment_provider_id) { setEditError(t('error_payment_provider_required')); return; }
    const maintenanceUntil = editForm.status === 'maintenance' ? fromDateTimeLocalValue(editForm.maintenance_until) : null;
    if (editForm.status === 'maintenance' && !maintenanceUntil) { setEditError(t('error_maintenance_until_required')); return; }
    setEditSaving(true); setEditError(null);
    try {
      await apiFetch(`/platform/gyms/${gym.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          name: editForm.name.trim(),
          description: editForm.description.trim() || null,
          status: editForm.status,
          ...(editForm.status === 'maintenance' ? { maintenance_until: maintenanceUntil } : {}),
          payment_provider_id: editForm.payment_provider_id,
        }),
      });
      setEditingId(null);
      await load();
      await refreshGyms();
    } catch (err: any) {
      setEditError(err.message ?? t('error_generic'));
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
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12, marginBottom: 12 }}>
            <div>
              <label style={inlineLabelStyle}>{t('label_name')} *</label>
              <input
                ref={newNameRef}
                value={inlineNew.name}
                onChange={(e) => setInlineNew({ ...inlineNew, name: e.target.value })}
                placeholder={t('placeholder_name')}
                style={inlineInputStyle}
              />
            </div>
            <div>
              <label style={inlineLabelStyle}>{t('label_description')}</label>
              <input
                value={inlineNew.description}
                onChange={(e) => setInlineNew({ ...inlineNew, description: e.target.value })}
                style={inlineInputStyle}
              />
            </div>
            <div>
              <label style={inlineLabelStyle}>{t('label_payment_provider')} *</label>
              <select
                value={inlineNew.payment_provider_id ?? ''}
                onChange={(e) => setInlineNew({ ...inlineNew, payment_provider_id: e.target.value ? Number(e.target.value) : null })}
                style={inlineSelectStyle}
              >
                {paymentProviders.map((p) => (
                  <option key={p.id} value={p.id}>{p.name}</option>
                ))}
              </select>
            </div>
          </div>
          {inlineNew.error && <p style={errorStyle}>{inlineNew.error}</p>}
          <div style={inlineActionsRowStyle}>
            <button onClick={cancelInlineNew} style={btnSmall('#888')}>{t('cancel')}</button>
            <button onClick={saveInlineNew} disabled={inlineNew.saving} style={primaryBtnSmall()}>
              {inlineNew.saving ? t('saving') : t('save_changes')}
            </button>
          </div>
        </div>
      </div>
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
          <div className={CELL_CLASS.description} style={{ fontSize: 13, color: '#666', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {descText}
          </div>
          <div className={CELL_CLASS.created} style={{ fontSize: 13, color: '#888' }}>
            {fmtDate(gym.created_at)}
          </div>
          <div className={CELL_CLASS.created_by} style={{ fontSize: 13, color: '#888', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {gym.created_by ?? '—'}
          </div>
          <div className={CELL_CLASS.status}>
            <StatusBadge status={gym.status} label={tStatus(gym.status)} />
          </div>
          <span className={CELL_CLASS.expand} style={{ fontSize: 14, color: '#aaa', transform: isExpanded ? 'rotate(180deg)' : 'none', transition: 'transform 0.15s' }}>▾</span>
          <div className={CELL_CLASS.actions} onClick={(e) => e.stopPropagation()}>
            <ContextMenu items={menuItems} ariaLabel={`Actions for ${gym.name}`} />
          </div>
        </div>

        {/* Inline edit */}
        {isEditing && (
          <div style={{ padding: '16px 20px', borderTop: '1px solid var(--gd-card-border, #eee)' }}>
            <SectionHeader title={t('section_general')} />
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
              <div>
                <label style={inlineLabelStyle}>{t('label_name')} *</label>
                <input
                  value={editForm.name}
                  onChange={(e) => setEditForm({ ...editForm, name: e.target.value })}
                  autoFocus
                  style={inlineInputStyle}
                />
              </div>
              <div>
                <label style={inlineLabelStyle}>{t('label_status')}</label>
                <select
                  value={editForm.status}
                  onChange={(e) => setEditForm({ ...editForm, status: e.target.value as EditForm['status'] })}
                  style={inlineSelectStyle}
                >
                  {STATUSES.map((s) => <option key={s} value={s}>{tStatus(s)}</option>)}
                </select>
              </div>
              {editForm.status === 'maintenance' && (
                <div>
                  <label style={inlineLabelStyle} htmlFor={`maintenance-until-${gym.id}`}>{t('label_maintenance_until')} *</label>
                  <input
                    id={`maintenance-until-${gym.id}`}
                    type="datetime-local"
                    value={editForm.maintenance_until}
                    onChange={(e) => setEditForm({ ...editForm, maintenance_until: e.target.value })}
                    style={inlineInputStyle}
                  />
                  <p style={{ margin: '4px 0 0', fontSize: 12, color: '#888' }}>{t('maintenance_until_help')}</p>
                </div>
              )}
              <div>
                <label style={inlineLabelStyle}>{t('label_payment_provider')} *</label>
                <select
                  value={editForm.payment_provider_id ?? ''}
                  onChange={(e) => setEditForm({ ...editForm, payment_provider_id: e.target.value ? Number(e.target.value) : null })}
                  style={inlineSelectStyle}
                >
                  {/* #636: mandatory, so no empty option. A provider that has been
                      deactivated since assignment is still listed for this gym —
                      otherwise saving any other field would silently move it. */}
                  {paymentProviders.map((p) => (
                    <option key={p.id} value={p.id}>{p.name}</option>
                  ))}
                  {gym.payment_provider && !paymentProviders.some((p) => p.id === gym.payment_provider!.id) && (
                    <option value={gym.payment_provider.id}>
                      {`${gym.payment_provider.name} (${tStatus(gym.payment_provider.status)})`}
                    </option>
                  )}
                </select>
              </div>
              <div style={{ gridColumn: '1 / -1' }}>
                <label style={inlineLabelStyle}>{t('label_description')}</label>
                <textarea
                  value={editForm.description}
                  onChange={(e) => setEditForm({ ...editForm, description: e.target.value })}
                  rows={2}
                  style={{ ...inlineInputStyle, resize: 'vertical' }}
                />
              </div>
            </div>

            {editError && <p style={errorStyle}>{editError}</p>}
            <div style={{ ...inlineActionsRowStyle, marginTop: 16 }}>
              <button onClick={cancelEdit} style={btnSmall('#888')}>{t('cancel')}</button>
              <button onClick={() => handleSave(gym)} disabled={editSaving} style={primaryBtnSmall()}>
                {editSaving ? t('saving') : t('save_changes')}
              </button>
            </div>
          </div>
        )}

        {/* Read-only expanded sections */}
        {isExpanded && !isEditing && (
          <div style={{ padding: '0 20px 16px', borderTop: '1px solid var(--gd-card-border, #eee)' }}>
            <SectionHeader title={t('section_general')} />
            <DetailRow label={t('label_description')} value={gym.description ?? '—'} />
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
              <p style={{ margin: '8px 0 0', fontSize: 13, color: '#c0392b' }}>{t('storage_not_configured')}</p>
            )}
            <div style={{ marginTop: 8 }}>
              <button
                onClick={() => handleInitializeStorage(gym)}
                disabled={initializingStorageId === gym.id}
                style={btnSmall('#444')}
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

            {/* #2648 stage 8: Cordel → Gyms → [Gym] → Fiscal Information, the
                same Tax Profile editor Settings → Tax & Compliance renders,
                run against this row's gym. These fields are what every
                receipt and invoice prints as the issuer. */}
            <SectionHeader title={t('section_fiscal')} />
            <TaxProfileSection gymId={gym.id} canWrite />

            {/* #1052: Cordel → Gyms → [Gym] → Website Integration. The section
                reads this row's gym, not the selected one, and is loaded when
                the card is expanded. */}
            <SectionHeader title={tWebsite('title')} />
            <GymWebsiteIntegrationSection gymId={gym.id} />

            <SectionHeader title={t('section_notes')} />
            <p style={{ margin: '4px 0 0', fontSize: 13, color: '#aaa', fontStyle: 'italic' }}>{t('notes_placeholder')}</p>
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
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <StatusFilter
            value={statusFilter}
            onChange={setStatusFilter}
            options={STATUSES.map((s) => ({ value: s, label: tStatus(s) }))}
            allLabel={tStatus('all')}
          />
          <button onClick={() => openInlineNew()} style={primaryBtnStyle()} disabled={inlineNew !== null}>
            {t('add')}
          </button>
        </div>
      </div>

      {/* Gym list */}
      {loading ? (
        <p style={{ color: '#888' }}>{t('loading')}</p>
      ) : gyms.length === 0 && !inlineNew ? (
        <>
          {renderInlineNewRow()}
          <p style={{ color: '#888' }}>{t('empty')}</p>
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
              <p style={{ margin: '2px 0 0', fontSize: 14, whiteSpace: 'pre-wrap', color: details.description ? '#333' : '#aaa' }}>
                {details.description ?? '—'}
              </p>
            </div>
            <div>
              <span style={detailLabelStyle}>{t('details_status')}</span>
              <div style={{ marginTop: 4 }}>
                <StatusBadge status={details.status} label={tStatus(details.status)} />
              </div>
            </div>

            <hr style={{ margin: '4px 0', borderColor: '#eee' }} />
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

            <hr style={{ margin: '4px 0', borderColor: '#eee' }} />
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
    <div style={{ borderBottom: '1px solid var(--gd-card-border, #eee)', margin: '16px 0 8px', paddingBottom: 4 }}>
      <span style={{ fontSize: 12, fontWeight: 600, color: '#888', textTransform: 'uppercase', letterSpacing: '0.05em' }}>{title}</span>
    </div>
  );
}

function DetailRow({ label, value }: { label: string; value: string }) {
  return (
    <div style={{ display: 'flex', gap: 8, padding: '3px 0', fontSize: 13 }}>
      <span style={{ width: 160, flexShrink: 0, color: '#666' }}>{label}</span>
      <span style={{ color: '#111', flex: 1 }}>{value}</span>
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
        border: '1px solid #e6b0aa',
        borderRadius: 8,
        background: '#fdf3f2',
        padding: '10px 12px',
        fontSize: 13,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8 }}>
        <strong style={{ color: '#c0392b', flex: 1 }}>{t('storage_failure_title')}</strong>
        <button onClick={onDismiss} style={btnSmall('#888')}>{t('btn_dismiss')}</button>
      </div>

      <p style={{ margin: '6px 0 0', color: '#7b241c', wordBreak: 'break-word' }}>{failure.message}</p>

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
              <p style={{ margin: '6px 0 0', color: '#b9770e' }}>{t('storage_failure_endpoint_path_hint')}</p>
            )}
          </>
        )}
      </div>

      <div style={{ marginTop: 10 }}>
        <button
          onClick={() => { navigator.clipboard?.writeText(report).then(onCopied, () => undefined); }}
          style={btnSmall('#444')}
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

const colHeaderStyle: React.CSSProperties = {
  display: 'grid', gridTemplateColumns: LIST_GRID_COLUMNS,
  alignItems: 'center', padding: `6px ${ROW_PADDING_X}px`, gap: LIST_COLUMN_GAP,
  fontSize: 12, fontWeight: 600, color: '#888', textTransform: 'uppercase', letterSpacing: '0.04em',
  marginBottom: 4,
};

const inlineLabelStyle: React.CSSProperties = {
  display: 'block', fontSize: 12.5, fontWeight: 600, color: '#555', marginBottom: 4,
};

const inlineInputStyle: React.CSSProperties = {
  width: '100%', padding: '8px 10px', borderRadius: 6, border: '1px solid #ccc',
  fontSize: 14, boxSizing: 'border-box', background: '#fff',
};

const inlineSelectStyle: React.CSSProperties = {
  width: '100%', padding: '8px 10px', borderRadius: 6, border: '1px solid #ccc',
  fontSize: 14, boxSizing: 'border-box', background: '#fff',
};

const detailLabelStyle: React.CSSProperties = {
  fontSize: 11, fontWeight: 600, color: '#888', textTransform: 'uppercase', letterSpacing: '0.04em',
};

const detailSectionLabelStyle: React.CSSProperties = {
  fontSize: 11, fontWeight: 700, color: '#888', textTransform: 'uppercase', letterSpacing: '0.06em',
};

const errorStyle: React.CSSProperties = {
  margin: '8px 0 0', fontSize: 13, color: '#c0392b',
};
