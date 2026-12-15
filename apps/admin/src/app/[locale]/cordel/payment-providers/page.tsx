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
import { FilterBar, FilterField, filterControlStyle } from '@/components/FilterBar';
import { sortableHeaderBandStyle } from '@/components/SortableHeader';
import { cardSurfaceStyle, primaryBtnSmall, primaryBtnStyle } from '@/components/ui';
import {
  LIST_GRID_ROW_CLASS, LIST_MIN_WIDTH_CLASS, type ListGridColumn,
  listCellClasses, listScrollerClass,
} from '@/components/listChrome';
import {
  bodyTextColor,
  cardBackgroundColor,
  errorTextColor,
  formFieldLabelStyle,
  inlineActionsRowStyle,
  inputControlColors,
  mutedTextColor,
  secondaryBtnSmall,
  secondaryTextColor,
  separatorColor,
  themedCheckboxStyle,
} from '@/components/formChrome';
import { useGymFormatSettings } from '@/lib/useGymFormatSettings';
import { formatGymAmount, formatGymDate, formatGymNumber, type GymFormatSettings } from '@/lib/gymFormat';

// ─── Types ────────────────────────────────────────────────────────────────────

const STATUSES = ['active', 'inactive'] as const;
type ProviderStatus = typeof STATUSES[number];

interface PaymentProvider {
  id: number;
  name: string;
  slug: string;
  provider_key: string;
  description: string | null;
  is_default: boolean;
  status: ProviderStatus;
  /** #4455: configuration only — no payment reads these yet. */
  provider_fixed_fee: number;
  provider_percentage_fee: number;
  cordel_percentage_fee: number;
  gym_count: number;
  created_at: string;
  created_by: string | null;
  modified_at: string | null;
  modified_by: string | null;
  deleted_at: string | null;
  deleted_by: string | null;
}

interface Deployment {
  provider_key: string;
  environment: string | null;
  credentials_configured: boolean;
  missing_config: string[];
  webhook_url: string | null;
  supported_provider_keys: string[];
}

interface GymReference { id: string; name: string }

/**
 * #4455: the three commission settings, held as the inputs' own text. The API
 * validates them (non-negative, percentages within 0–100, at most 2 decimals)
 * and its refusal is shown as the form's error, so the rule lives in one place.
 */
const COMMISSION_FIELDS = ['provider_fixed_fee', 'provider_percentage_fee', 'cordel_percentage_fee'] as const;
type CommissionField = typeof COMMISSION_FIELDS[number];
type CommissionForm = Record<CommissionField, string>;

const EMPTY_COMMISSIONS: CommissionForm = {
  provider_fixed_fee: '0', provider_percentage_fee: '0', cordel_percentage_fee: '0',
};

function commissionForm(provider: PaymentProvider): CommissionForm {
  return {
    provider_fixed_fee: String(provider.provider_fixed_fee),
    provider_percentage_fee: String(provider.provider_percentage_fee),
    cordel_percentage_fee: String(provider.cordel_percentage_fee),
  };
}

function commissionBody(form: CommissionForm): Record<CommissionField, string> {
  return {
    provider_fixed_fee: form.provider_fixed_fee.trim(),
    provider_percentage_fee: form.provider_percentage_fee.trim(),
    cordel_percentage_fee: form.cordel_percentage_fee.trim(),
  };
}

function fmtPercent(value: number, s: GymFormatSettings) {
  return `${formatGymNumber(value, s)} %`;
}

type EditForm = {
  name: string;
  provider_key: string;
  description: string;
  status: ProviderStatus;
  is_default: boolean;
} & CommissionForm;

type InlineNew = {
  name: string;
  provider_key: string;
  description: string;
  is_default: boolean;
  saving: boolean;
  error: string | null;
} & CommissionForm;

function fmtDate(iso: string | null, s: GymFormatSettings) {
  if (!iso) return '—';
  return formatGymDate(iso, s);
}

// ─── List columns ─────────────────────────────────────────────────────────────

/**
 * #1011 stage 4 — the row and the header band are laid out from one declaration
 * rather than restating widths at each other (#637's shape, which stage 3's
 * eight card lists already adopted). The header folded the chevron and the `⋮`
 * into one 68px cell while the row rendered two.
 *
 * `mobile` says what each column is on a phone. The provider's name is the row's
 * identity and its status is the one state worth seeing without tapping; the
 * adapter key and the gym count are read in the expanded card.
 */
interface ListColumn extends ListGridColumn {
  /** Header label, a key in the `payment_providers` namespace. Absent = no title. */
  labelKey?: string;
  /** Fixed track width in px — also the minimum for a flexible column. */
  width: number;
  /** Set on a flexible column: it becomes minmax(width, growfr). */
  grow?: number;
}

const LIST_COLUMNS: ListColumn[] = [
  { key: 'name', labelKey: 'col_name', width: 160, grow: 2, mobile: 'name' },
  { key: 'provider_key', labelKey: 'col_provider_key', width: 120, grow: 1, mobile: 'secondary' },
  { key: 'gyms', labelKey: 'col_gyms', width: 80, mobile: 'secondary' },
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

export default function CordelPaymentProvidersPage() {
  const t = useTranslations('payment_providers');
  const tStatus = useTranslations('status');
  const locale = useLocale();
  const router = useRouter();
  const { apiFetch } = useApiClient();
  const fmt = useGymFormatSettings();
  const { isSuperadmin, loading: gymLoading } = useGym();
  const { toast } = useToast();

  const [providers, setProviders] = useState<PaymentProvider[]>([]);
  const [deployment, setDeployment] = useState<Deployment | null>(null);
  const [loading, setLoading] = useState(true);
  const [statusFilter, setStatusFilter] = useState('');

  const [expanded, setExpanded] = useState<Set<number>>(new Set());
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editForm, setEditForm] = useState<EditForm | null>(null);
  const [editSaving, setEditSaving] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  /** §"Editing a provider may affect several gyms → system will launch a warning". */
  const [editImpact, setEditImpact] = useState<{ id: number; usageCount: number; references: GymReference[] } | null>(null);

  const [inlineNew, setInlineNew] = useState<InlineNew | null>(null);
  const newNameRef = useRef<HTMLInputElement>(null);

  const [details, setDetails] = useState<PaymentProvider | null>(null);
  const [deleting, setDeleting] = useState<PaymentProvider | null>(null);

  const providerKeys = deployment?.supported_provider_keys ?? ['monei'];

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
      const [list, status] = await Promise.all([
        apiFetch<PaymentProvider[]>(`/platform/payment-providers${statusFilter ? `?status=${statusFilter}` : ''}`),
        apiFetch<Deployment>('/platform/payment-providers/deployment'),
      ]);
      setProviders(list);
      setDeployment(status);
    } catch (err: any) {
      toast(err.message ?? t('error_load'));
    } finally {
      setLoading(false);
    }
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
    setInlineNew({
      name: '',
      provider_key: providerKeys[0] ?? 'monei',
      description: '',
      is_default: providers.length === 0,
      saving: false,
      error: null,
      ...EMPTY_COMMISSIONS,
    });
    setTimeout(() => newNameRef.current?.focus(), 50);
  }

  async function saveInlineNew() {
    if (!inlineNew) return;
    if (!inlineNew.name.trim()) { setInlineNew({ ...inlineNew, error: t('error_name_required') }); return; }
    setInlineNew({ ...inlineNew, saving: true, error: null });
    try {
      await apiFetch('/platform/payment-providers', {
        method: 'POST',
        body: JSON.stringify({
          name: inlineNew.name.trim(),
          provider_key: inlineNew.provider_key,
          description: inlineNew.description.trim() || null,
          is_default: inlineNew.is_default,
          ...commissionBody(inlineNew),
        }),
      });
      setInlineNew(null);
      await load();
    } catch (err: any) {
      setInlineNew({ ...inlineNew, saving: false, error: err.message ?? t('error_generic') });
    }
  }

  // ─── Edit ────────────────────────────────────────────────────────────────────

  async function openEdit(provider: PaymentProvider) {
    setEditingId(provider.id);
    setEditForm({
      name: provider.name,
      provider_key: provider.provider_key,
      description: provider.description ?? '',
      status: provider.status,
      is_default: provider.is_default,
      ...commissionForm(provider),
    });
    setEditError(null);
    setEditImpact(null);
    setExpanded((prev) => new Set([...prev, provider.id]));

    // The warning is only meaningful when gyms actually point at this row, so
    // the names are fetched when the form opens rather than on every list read.
    if (provider.gym_count > 0) {
      try {
        const impact = await apiFetch<{ usageCount: number; references: GymReference[] }>(
          `/platform/payment-providers/${provider.id}/references`,
        );
        setEditImpact({ id: provider.id, usageCount: impact.usageCount, references: impact.references });
      } catch {
        // A failed warning must not block the edit — the count from the list row
        // is enough to tell the admin that other gyms are affected.
        setEditImpact({ id: provider.id, usageCount: provider.gym_count, references: [] });
      }
    }
  }

  function cancelEdit() {
    setEditingId(null);
    setEditForm(null);
    setEditError(null);
    setEditImpact(null);
  }

  async function handleSave(provider: PaymentProvider) {
    if (!editForm) return;
    if (!editForm.name.trim()) { setEditError(t('error_name_required')); return; }
    setEditSaving(true); setEditError(null);
    try {
      await apiFetch(`/platform/payment-providers/${provider.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          name: editForm.name.trim(),
          provider_key: editForm.provider_key,
          description: editForm.description.trim() || null,
          status: editForm.status,
          ...commissionBody(editForm),
          // Only ever sent when turning this row into the default: the API
          // refuses to clear the flag (another provider has to take it over).
          ...(editForm.is_default && !provider.is_default ? { is_default: true } : {}),
        }),
      });
      cancelEdit();
      await load();
    } catch (err: any) {
      setEditError(err.message ?? t('error_generic'));
    } finally {
      setEditSaving(false);
    }
  }

  // ─── Delete ──────────────────────────────────────────────────────────────────

  async function handleDelete() {
    if (!deleting) return;
    try {
      await apiFetch(`/platform/payment-providers/${deleting.id}`, { method: 'DELETE' });
      setDeleting(null);
      if (editingId === deleting.id) cancelEdit();
      setExpanded((prev) => { const next = new Set(prev); next.delete(deleting.id); return next; });
      await load();
    } catch (err: any) {
      // 409 with the linked gyms — §1's "system will launch an error in case
      // there are gyms linked to such payment provider".
      setDeleting(null);
      toast(err.message ?? t('error_generic'));
    }
  }

  // ─── Render ──────────────────────────────────────────────────────────────────

  function renderDeployment() {
    if (!deployment) return null;
    return (
      <div style={{ ...cardStyle, marginBottom: 12 }}>
        <div style={{ padding: '14px 20px' }}>
          <SectionHeader title={t('section_deployment')} />
          <p style={{ margin: '0 0 8px', fontSize: 13, color: mutedTextColor }}>{t('deployment_note')}</p>
          <DetailRow label={t('label_provider_key')} value={deployment.provider_key} />
          <DetailRow label={t('label_environment')} value={deployment.environment ?? '—'} />
          <DetailRow
            label={t('label_credentials')}
            value={deployment.credentials_configured ? t('credentials_configured') : t('credentials_incomplete')}
          />
          {deployment.missing_config.length > 0 && (
            <DetailRow label={t('label_missing_config')} value={deployment.missing_config.join(', ')} />
          )}
          <DetailRow label={t('label_webhook_url')} value={deployment.webhook_url ?? '—'} />
        </div>
      </div>
    );
  }

  /** #4455: the Commissions inputs, shared by the new-provider row and the edit form. */
  function renderCommissionInputs(form: CommissionForm, onChange: (field: CommissionField, value: string) => void) {
    const labels: Record<CommissionField, string> = {
      provider_fixed_fee: `${t('label_provider_fixed_fee')} (${fmt.currency === 'EUR' ? '€' : fmt.currency})`,
      provider_percentage_fee: `${t('label_provider_percentage_fee')} (%)`,
      cordel_percentage_fee: `${t('label_cordel_percentage_fee')} (%)`,
    };
    return (
      <div style={{ gridColumn: '1 / -1' }}>
        <div style={{ ...detailSectionLabelStyle, margin: '4px 0 8px' }}>{t('section_commissions')}</div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 12 }}>
          {COMMISSION_FIELDS.map((field) => (
            <div key={field}>
              <label style={inlineLabelStyle} htmlFor={`commission-${field}`}>{labels[field]}</label>
              <input
                id={`commission-${field}`}
                type="number"
                inputMode="decimal"
                min={0}
                max={field === 'provider_fixed_fee' ? undefined : 100}
                step="0.01"
                value={form[field]}
                onChange={(e) => onChange(field, e.target.value)}
                style={inlineInputStyle}
              />
            </div>
          ))}
        </div>
      </div>
    );
  }

  function renderInlineNewRow() {
    if (!inlineNew) return null;
    return (
      <div style={cardStyle}>
        <div style={{ padding: '16px 20px' }}>
          <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr', gap: 12, marginBottom: 12 }}>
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
              <label style={inlineLabelStyle}>{t('label_provider_key')} *</label>
              <select
                value={inlineNew.provider_key}
                onChange={(e) => setInlineNew({ ...inlineNew, provider_key: e.target.value })}
                style={inlineSelectStyle}
              >
                {providerKeys.map((key) => <option key={key} value={key}>{key}</option>)}
              </select>
            </div>
            <div style={{ gridColumn: '1 / -1' }}>
              <label style={inlineLabelStyle}>{t('label_description')}</label>
              <input
                value={inlineNew.description}
                onChange={(e) => setInlineNew({ ...inlineNew, description: e.target.value })}
                style={inlineInputStyle}
              />
            </div>
            <label style={{ ...inlineLabelStyle, display: 'flex', alignItems: 'center', gap: 8, marginBottom: 0 }}>
              <input
                type="checkbox"
                style={themedCheckboxStyle}
                checked={inlineNew.is_default}
                onChange={(e) => setInlineNew({ ...inlineNew, is_default: e.target.checked })}
              />
              {t('label_is_default')}
            </label>
            {renderCommissionInputs(inlineNew, (field, value) => setInlineNew({ ...inlineNew, [field]: value }))}
          </div>
          {inlineNew.error && <p style={errorStyle}>{inlineNew.error}</p>}
          <div style={inlineActionsRowStyle}>
            <button onClick={() => setInlineNew(null)} style={secondaryBtnSmall}>{t('cancel')}</button>
            <button onClick={saveInlineNew} disabled={inlineNew.saving} style={primaryBtnSmall()}>
              {inlineNew.saving ? t('saving') : t('save_changes')}
            </button>
          </div>
        </div>
      </div>
    );
  }

  function renderRow(provider: PaymentProvider) {
    const isExpanded = expanded.has(provider.id);
    const isEditing = editingId === provider.id;

    const menuItems: ContextMenuItem[] = [
      { kind: 'details' as const, label: t('details'), onClick: () => setDetails(provider) },
      { kind: 'edit' as const, label: t('edit'), onClick: () => openEdit(provider) },
      { kind: 'delete' as const, label: t('delete'), onClick: () => setDeleting(provider), danger: true },
    ];

    return (
      <div key={provider.id} style={cardStyle}>
        {/* Collapsed header */}
        <div className={LIST_GRID_ROW_CLASS} style={rowStyle} onClick={() => toggleExpand(provider.id)}>
          <div className={CELL_CLASS.name} title={provider.name} style={{ fontWeight: 600, fontSize: 15, minWidth: 0, display: 'flex', alignItems: 'center', gap: 8 }}>
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{provider.name}</span>
            {provider.is_default && <span style={defaultBadgeStyle}>{t('badge_default')}</span>}
          </div>
          <div className={CELL_CLASS.provider_key} style={{ fontSize: 13, color: secondaryTextColor, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{provider.provider_key}</div>
          <div className={CELL_CLASS.gyms} style={{ fontSize: 13, color: secondaryTextColor }}>{provider.gym_count}</div>
          <div className={CELL_CLASS.status}>
            <StatusBadge themed status={provider.status} label={tStatus(provider.status)} />
          </div>
          <span className={CELL_CLASS.expand} style={{ fontSize: 14, color: mutedTextColor, transform: isExpanded ? 'rotate(180deg)' : 'none', transition: 'transform 0.15s' }}>▾</span>
          <div className={CELL_CLASS.actions} onClick={(e) => e.stopPropagation()}>
            <ContextMenu items={menuItems} ariaLabel={`Actions for ${provider.name}`} />
          </div>
        </div>

        {/* Inline edit */}
        {isEditing && editForm && (
          <div style={{ padding: '16px 20px', borderTop: `1px solid ${separatorColor}` }}>
            {editImpact?.id === provider.id && editImpact.usageCount > 0 && (
              <div style={warningStyle}>
                <strong>{t('warning_shared_title')}</strong>
                <p style={{ margin: '4px 0 0' }}>{t('warning_shared_body', { count: editImpact.usageCount })}</p>
                {editImpact.references.length > 0 && (
                  <p style={{ margin: '4px 0 0' }}>
                    {editImpact.references.map((g) => g.name).join(', ')}
                    {editImpact.usageCount > editImpact.references.length
                      ? ` ${t('warning_shared_more', { count: editImpact.usageCount - editImpact.references.length })}`
                      : ''}
                  </p>
                )}
              </div>
            )}
            <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr', gap: 12 }}>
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
                <label style={inlineLabelStyle}>{t('label_provider_key')} *</label>
                <select
                  value={editForm.provider_key}
                  onChange={(e) => setEditForm({ ...editForm, provider_key: e.target.value })}
                  style={inlineSelectStyle}
                >
                  {providerKeys.map((key) => <option key={key} value={key}>{key}</option>)}
                </select>
              </div>
              <div>
                <label style={inlineLabelStyle}>{t('label_status')}</label>
                <select
                  value={editForm.status}
                  onChange={(e) => setEditForm({ ...editForm, status: e.target.value as ProviderStatus })}
                  style={inlineSelectStyle}
                >
                  {STATUSES.map((s) => <option key={s} value={s}>{tStatus(s)}</option>)}
                </select>
              </div>
              <div style={{ display: 'flex', alignItems: 'flex-end' }}>
                <label style={{ ...inlineLabelStyle, display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
                  <input
                    type="checkbox"
                    style={themedCheckboxStyle}
                    checked={editForm.is_default}
                    disabled={provider.is_default}
                    title={provider.is_default ? t('hint_default_locked') : undefined}
                    onChange={(e) => setEditForm({ ...editForm, is_default: e.target.checked })}
                  />
                  {t('label_is_default')}
                </label>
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
              {renderCommissionInputs(editForm, (field, value) => setEditForm({ ...editForm, [field]: value }))}
            </div>

            {editError && <p style={errorStyle}>{editError}</p>}
            <div style={{ ...inlineActionsRowStyle, marginTop: 16 }}>
              <button onClick={cancelEdit} style={secondaryBtnSmall}>{t('cancel')}</button>
              <button onClick={() => handleSave(provider)} disabled={editSaving} style={primaryBtnSmall()}>
                {editSaving ? t('saving') : t('save_changes')}
              </button>
            </div>
          </div>
        )}

        {/* Read-only expanded */}
        {isExpanded && !isEditing && (
          <div style={{ padding: '0 20px 16px', borderTop: `1px solid ${separatorColor}` }}>
            <SectionHeader title={t('section_general')} />
            <DetailRow label={t('label_provider_key')} value={provider.provider_key} />
            <DetailRow label={t('label_description')} value={provider.description ?? '—'} />
            <DetailRow label={t('label_status')} value={tStatus(provider.status)} />
            <DetailRow label={t('label_is_default')} value={provider.is_default ? t('yes') : t('no')} />

            <SectionHeader title={t('section_commissions')} />
            <DetailRow label={t('label_provider_fixed_fee')} value={formatGymAmount(provider.provider_fixed_fee, fmt)} />
            <DetailRow label={t('label_provider_percentage_fee')} value={fmtPercent(provider.provider_percentage_fee, fmt)} />
            <DetailRow label={t('label_cordel_percentage_fee')} value={fmtPercent(provider.cordel_percentage_fee, fmt)} />
            <p style={{ margin: '4px 0 0', fontSize: 13, color: mutedTextColor }}>{t('commissions_note')}</p>

            <SectionHeader title={t('section_usage')} />
            <DetailRow label={t('label_gym_count')} value={String(provider.gym_count)} />
            <p style={{ margin: '4px 0 0', fontSize: 13, color: mutedTextColor }}>{t('usage_note')}</p>
          </div>
        )}
      </div>
    );
  }

  if (gymLoading || !isSuperadmin) return null;

  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 16, flexWrap: 'wrap', gap: 10 }}>
        <h1 style={{ margin: 0 }}>{t('title')}</h1>
        <button onClick={openInlineNew} style={primaryBtnStyle()} disabled={inlineNew !== null}>
          {t('add')}
        </button>
      </div>

      {renderDeployment()}

      {/* #3932: the Nutrition Plan Templates filter bar, right above the list
          it filters — the Status filter as a labelled FilterField. */}
      <FilterBar>
        <FilterField label={t('col_status')} htmlFor="payment-providers-status">
          <StatusFilter
            id="payment-providers-status"
            value={statusFilter}
            onChange={setStatusFilter}
            options={STATUSES.map((s) => ({ value: s, label: tStatus(s) }))}
            allLabel={tStatus('all')}
            style={filterControlStyle}
          />
        </FilterField>
      </FilterBar>

      {loading ? (
        <p style={{ color: mutedTextColor }}>{t('loading')}</p>
      ) : providers.length === 0 && !inlineNew ? (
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
            <div className={LIST_GRID_ROW_CLASS} style={colHeaderStyle}>
              {LIST_COLUMNS.map((col) => (
                <div key={col.key} className={CELL_CLASS[col.key]}>
                  {col.labelKey ? t(col.labelKey) : null}
                </div>
              ))}
            </div>

            {renderInlineNewRow()}

            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {providers.map(renderRow)}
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
        extraFooter={<ViewAuditLogButton entityType="payment_provider" entityId={details?.id} scope="platform" onNavigate={() => setDetails(null)} />}
        onCancel={() => setDetails(null)}
        onSave={() => setDetails(null)}
      >
        {details && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div style={detailSectionLabelStyle}>{t('section_general')}</div>
            <div>
              <span style={detailLabelStyle}>{t('label_name')}</span>
              <p style={{ margin: '2px 0 0', fontSize: 15, fontWeight: 500 }}>{details.name}</p>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
              <div>
                <span style={detailLabelStyle}>{t('label_provider_key')}</span>
                <p style={{ margin: '2px 0 0', fontSize: 14 }}><code>{details.provider_key}</code></p>
              </div>
              <div>
                <span style={detailLabelStyle}>{t('details_slug')}</span>
                <p style={{ margin: '2px 0 0', fontSize: 14 }}><code>{details.slug}</code></p>
              </div>
              <div>
                <span style={detailLabelStyle}>{t('label_is_default')}</span>
                <p style={{ margin: '2px 0 0', fontSize: 14 }}>{details.is_default ? t('yes') : t('no')}</p>
              </div>
              <div>
                <span style={detailLabelStyle}>{t('label_status')}</span>
                <div style={{ marginTop: 4 }}>
                  <StatusBadge themed status={details.status} label={tStatus(details.status)} />
                </div>
              </div>
              <div>
                <span style={detailLabelStyle}>{t('label_gym_count')}</span>
                <p style={{ margin: '2px 0 0', fontSize: 14 }}>{details.gym_count}</p>
              </div>
            </div>
            <div>
              <span style={detailLabelStyle}>{t('label_description')}</span>
              <p style={{ margin: '2px 0 0', fontSize: 14, whiteSpace: 'pre-wrap', color: details.description ? bodyTextColor : mutedTextColor }}>
                {details.description ?? '—'}
              </p>
            </div>

            <div style={detailSectionLabelStyle}>{t('section_commissions')}</div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
              <div>
                <span style={detailLabelStyle}>{t('label_provider_fixed_fee')}</span>
                <p style={{ margin: '2px 0 0', fontSize: 14 }}>{formatGymAmount(details.provider_fixed_fee, fmt)}</p>
              </div>
              <div>
                <span style={detailLabelStyle}>{t('label_provider_percentage_fee')}</span>
                <p style={{ margin: '2px 0 0', fontSize: 14 }}>{fmtPercent(details.provider_percentage_fee, fmt)}</p>
              </div>
              <div>
                <span style={detailLabelStyle}>{t('label_cordel_percentage_fee')}</span>
                <p style={{ margin: '2px 0 0', fontSize: 14 }}>{fmtPercent(details.cordel_percentage_fee, fmt)}</p>
              </div>
            </div>

            <hr style={{ margin: '4px 0', border: 'none', borderTop: `1px solid ${separatorColor}` }} />
            <div style={detailSectionLabelStyle}>Audit</div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
              <div>
                <span style={detailLabelStyle}>{t('details_created_at')}</span>
                <p style={{ margin: '2px 0 0', fontSize: 14 }}>{fmtDate(details.created_at, fmt)}</p>
              </div>
              <div>
                <span style={detailLabelStyle}>{t('details_created_by')}</span>
                <p style={{ margin: '2px 0 0', fontSize: 14 }}>{details.created_by ?? '—'}</p>
              </div>
              <div>
                <span style={detailLabelStyle}>{t('details_modified_at')}</span>
                <p style={{ margin: '2px 0 0', fontSize: 14 }}>{fmtDate(details.modified_at, fmt)}</p>
              </div>
              <div>
                <span style={detailLabelStyle}>{t('details_modified_by')}</span>
                <p style={{ margin: '2px 0 0', fontSize: 14 }}>{details.modified_by ?? '—'}</p>
              </div>
            </div>
          </div>
        )}
      </CrudModal>

      {/* Delete confirm */}
      <ConfirmDialog
        open={deleting !== null}
        message={deleting && deleting.gym_count > 0
          ? `${t('confirm_delete_title')}\n\n${t('warning_shared_body', { count: deleting.gym_count })}`
          : `${t('confirm_delete_title')}\n\n${t('confirm_delete_body')}`}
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
      <span style={{ width: 200, flexShrink: 0, color: mutedTextColor }}>{label}</span>
      <span style={{ color: bodyTextColor, flex: 1, wordBreak: 'break-all' }}>{value}</span>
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

const inlineLabelStyle: React.CSSProperties = formFieldLabelStyle;

const inlineInputStyle: React.CSSProperties = {
  ...inputControlColors,
  width: '100%', padding: '8px 10px',
  fontSize: 14, boxSizing: 'border-box',
};

const inlineSelectStyle: React.CSSProperties = { ...inlineInputStyle };

const detailLabelStyle: React.CSSProperties = {
  fontSize: 11, fontWeight: 600, color: mutedTextColor, textTransform: 'uppercase', letterSpacing: '0.04em',
};

const detailSectionLabelStyle: React.CSSProperties = {
  fontSize: 11, fontWeight: 700, color: mutedTextColor, textTransform: 'uppercase', letterSpacing: '0.06em',
};

const errorStyle: React.CSSProperties = { margin: '8px 0 0', fontSize: 13, color: errorTextColor };

// #4454: the warning and the Default badge are the Theme's Status Warning and
// Status Success colours, tinted over the card background, so both stay
// legible on a dark Theme.
const WARNING_TONE = 'var(--gd-status-warning, #8a6d3b)';
const SUCCESS_TONE = 'var(--gd-status-success, #2d6a4f)';
function themeTint(color: string, percent: number): string {
  return `color-mix(in srgb, ${color} ${percent}%, ${cardBackgroundColor})`;
}

const warningStyle: React.CSSProperties = {
  margin: '0 0 12px', padding: '10px 12px', border: `1px solid ${themeTint(WARNING_TONE, 45)}`, borderRadius: 8,
  background: themeTint(WARNING_TONE, 12), fontSize: 13, color: WARNING_TONE,
};

const defaultBadgeStyle: React.CSSProperties = {
  fontSize: 11, fontWeight: 700, color: SUCCESS_TONE, background: themeTint(SUCCESS_TONE, 16), borderRadius: 4,
  padding: '2px 6px', textTransform: 'uppercase', letterSpacing: '0.04em', flexShrink: 0,
};
