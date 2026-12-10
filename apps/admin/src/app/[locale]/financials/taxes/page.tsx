'use client';

import { useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { useLocale } from 'next-intl';
import { useApiClient } from '@/lib/apiClient';
import { useGym } from '@/context/GymContext';
import { useModuleAccess } from '@/lib/useModuleAccess';
import { useGymFormatSettings } from '@/lib/useGymFormatSettings';
import { formatGymDate, type GymFormatSettings } from '@/lib/gymFormat';
import { useToast } from '@/components/Toast';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { ContextMenu, ContextMenuItem } from '@/components/ContextMenu';
import { StatusToggle } from '@/components/StatusToggle';
import { CrudModal } from '@/components/CrudModal';
import { ViewAuditLogButton } from '@/components/ViewAuditLogButton';
import { StatusBadge } from '@/components/StatusBadge';
import { StatusFilter } from '@/components/StatusFilter';
import { FilterBar, FilterField, filterControlStyle } from '@/components/FilterBar';
import { sortableHeaderBandStyle } from '@/components/SortableHeader';
import { btnSmall, cardSurfaceStyle, primaryBtnSmall, primaryBtnStyle, readOnlyStyle } from '@/components/ui';
import {
  LIST_GRID_ROW_CLASS, LIST_MIN_WIDTH_CLASS, type ListGridColumn,
  listCellClasses, listNameBadgeAccentStyle, listNameBadgeStyle, listScrollerClass,
} from '@/components/listChrome';
import { inlineActionsRowStyle } from '@/components/formChrome';

// ─── Types ────────────────────────────────────────────────────────────────────

const STATUSES = ['active', 'inactive'] as const;
type TaxStatus = typeof STATUSES[number];

interface TaxImpact {
  products: number;
  membership_plans: number;
}

interface TaxRate {
  id: number;
  gym_id: string;
  name: string;
  description: string | null;
  rate_percent: string;
  is_system: number;
  is_default: number;
  status: TaxStatus;
  deleted_at: string | null;
  created_at: string;
  modified_at: string | null;
  created_by: string | null;
  modified_by: string | null;
}

type EditForm = {
  name: string;
  description: string;
  rate_percent: string;
  status: TaxStatus;
  /** #3615 follow-up — the Default toggle; saved through POST /:id/default. */
  is_default: boolean;
};

type InlineNew = {
  name: string;
  description: string;
  rate_percent: string;
  is_default: boolean;
  saving: boolean;
  error: string | null;
};

function emptyEditForm(item: TaxRate): EditForm {
  return {
    name: item.name,
    description: item.description ?? '',
    rate_percent: parseFloat(item.rate_percent).toString(),
    status: item.status,
    is_default: Number(item.is_default) === 1,
  };
}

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
 * `mobile` says what each column is on a phone. The rate's name is the row's
 * identity and its status is the one state worth seeing without tapping; the
 * percentage itself is read in the expanded card.
 */
interface ListColumn extends ListGridColumn {
  /** Header label, a key in the `taxes` namespace. Absent = no title. */
  labelKey?: string;
  /** Fixed track width in px — also the minimum for a flexible column. */
  width: number;
  /** Set on a flexible column: it becomes minmax(width, growfr). */
  grow?: number;
  /** A numeric column aligns its title over its values. */
  align?: 'center' | 'right';
}

const LIST_COLUMNS: ListColumn[] = [
  { key: 'name', labelKey: 'col_name', width: 160, grow: 2, mobile: 'name' },
  { key: 'rate', labelKey: 'col_rate', width: 80, align: 'right', mobile: 'secondary' },
  { key: 'status', labelKey: 'col_status', width: 100, mobile: 'keep' },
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

export default function TaxesPage() {
  const gymFmt = useGymFormatSettings();
  const t = useTranslations('taxes');
  const tStatus = useTranslations('status');
  const locale = useLocale();
  const router = useRouter();
  const { apiFetch } = useApiClient();
  const { activeGymId, activeGym, loading: gymLoading, isSuperadmin } = useGym();
  const { toast } = useToast();

  const isAdmin = isSuperadmin || activeGym?.role === 'admin';
  const { canRead, canWrite, readOnlyTitle } = useModuleAccess('FINANCIALS');

  const [items, setItems] = useState<TaxRate[]>([]);
  // #3932: the Name and Status filters (the list had none), matched by the API.
  const [statusFilter, setStatusFilter] = useState('');
  const [nameInput, setNameInput] = useState('');
  const [nameQuery, setNameQuery] = useState('');
  useEffect(() => {
    const id = setTimeout(() => setNameQuery(nameInput.trim()), 300);
    return () => clearTimeout(id);
  }, [nameInput]);
  const [loading, setLoading] = useState(true);

  const [expanded, setExpanded] = useState<Set<number>>(new Set());
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editForm, setEditForm] = useState<EditForm | null>(null);
  const [editSaving, setEditSaving] = useState(false);
  const [statusSavingId, setStatusSavingId] = useState<number | null>(null);
  const [editError, setEditError] = useState<string | null>(null);
  const [pendingImpact, setPendingImpact] = useState<{ item: TaxRate; impact: TaxImpact } | null>(null);

  const [inlineNew, setInlineNew] = useState<InlineNew | null>(null);
  const newNameRef = useRef<HTMLInputElement>(null);

  const [details, setDetails] = useState<TaxRate | null>(null);
  const [deleting, setDeleting] = useState<TaxRate | null>(null);

  useEffect(() => {
    if (gymLoading) return;
    if (!canRead) { router.replace(`/${locale}`); return; }
  }, [gymLoading, canRead]);

  useEffect(() => {
    if (!gymLoading && canRead) load();
  }, [activeGymId, gymLoading, statusFilter, nameQuery]);

  async function load() {
    if (!activeGymId) { setLoading(false); return; }
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (statusFilter) params.set('status', statusFilter);
      if (nameQuery) params.set('q', nameQuery);
      const qs = params.toString();
      setItems(await apiFetch<TaxRate[]>(`/taxes${qs ? `?${qs}` : ''}`));
    } catch (err: any) {
      toast(err.message ?? t('error_generic'));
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
    setInlineNew({ name: '', description: '', rate_percent: '', is_default: false, saving: false, error: null });
    setTimeout(() => newNameRef.current?.focus(), 50);
  }

  function cancelInlineNew() { setInlineNew(null); }

  async function saveInlineNew() {
    if (!inlineNew) return;
    if (!inlineNew.name.trim()) { setInlineNew({ ...inlineNew, error: t('error_name_required') }); return; }
    const rate = parseFloat(inlineNew.rate_percent);
    if (isNaN(rate) || rate < 0 || rate > 100) { setInlineNew({ ...inlineNew, error: t('error_rate_invalid') }); return; }
    setInlineNew({ ...inlineNew, saving: true, error: null });
    try {
      const created = await apiFetch<TaxRate>('/taxes', {
        method: 'POST',
        body: JSON.stringify({
          name: inlineNew.name.trim(),
          description: inlineNew.description.trim() || null,
          rate_percent: rate,
        }),
      });
      // The default is replaced through its own transactional route, never by
      // writing the flag on the rate (#3615).
      if (inlineNew.is_default) await apiFetch(`/taxes/${created.id}/default`, { method: 'POST' });
      setInlineNew(null);
      load();
    } catch (err: any) {
      setInlineNew({ ...inlineNew, saving: false, error: err.message ?? t('error_generic') });
    }
  }

  // ─── Edit ────────────────────────────────────────────────────────────────────

  function openEdit(item: TaxRate) {
    setEditingId(item.id);
    setEditForm(emptyEditForm(item));
    setEditError(null);
    setExpanded((prev) => new Set([...prev, item.id]));
  }

  function cancelEdit() {
    setEditingId(null);
    setEditForm(null);
    setEditError(null);
  }

  async function submitSave(item: TaxRate, confirmImpact: boolean) {
    if (!editForm) return;
    setEditSaving(true); setEditError(null);
    try {
      await apiFetch(`/taxes/${item.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          name: editForm.name.trim(),
          description: editForm.description.trim() || null,
          rate_percent: parseFloat(editForm.rate_percent),
          status: editForm.status,
          confirmImpact,
        }),
      });
      if (editForm.is_default && Number(item.is_default) !== 1) {
        await apiFetch(`/taxes/${item.id}/default`, { method: 'POST' });
      }
      setPendingImpact(null);
      cancelEdit();
      load();
    } catch (err: any) {
      if (err.status === 409 && err.body?.error === 'confirmation_required') {
        setPendingImpact({ item, impact: err.body.impact });
      } else {
        setEditError(err.message ?? t('error_generic'));
      }
    } finally {
      setEditSaving(false);
    }
  }

  async function handleSave(item: TaxRate) {
    if (!editForm) return;
    if (!editForm.name.trim()) { setEditError(t('error_name_required')); return; }
    const rate = parseFloat(editForm.rate_percent);
    if (isNaN(rate) || rate < 0 || rate > 100) { setEditError(t('error_rate_invalid')); return; }
    if (editForm.is_default && editForm.status !== 'active') { setEditError(t('error_default_inactive')); return; }
    await submitSave(item, false);
  }

  async function handleConfirmImpact() {
    if (!pendingImpact) return;
    await submitSave(pendingImpact.item, true);
  }

  // ─── Activate / Deactivate ───────────────────────────────────────────────────

  async function handleActivate(item: TaxRate) {
    try {
      await apiFetch(`/taxes/${item.id}/activate`, { method: 'POST' });
      load();
    } catch (err: any) { toast(err.message ?? t('error_generic')); }
  }

  async function handleSetDefault(item: TaxRate) {
    try {
      await apiFetch(`/taxes/${item.id}/default`, { method: 'POST' });
      load();
    } catch (err: any) { toast(err.message ?? t('error_generic')); }
  }

  async function handleDeactivate(item: TaxRate) {
    try {
      await apiFetch(`/taxes/${item.id}/deactivate`, { method: 'POST' });
      load();
    } catch (err: any) { toast(err.message ?? t('error_generic')); }
  }

  // ─── Status toggle (#4257) ───────────────────────────────────────────────────
  // The expanded card's one Status control, in its top-right corner, in place of
  // the Edit form's Status dropdown and the ⋮ menu's Activate / Deactivate. In
  // Edit mode it sets the draft the card's Save sends; on the read-only card it
  // persists at once through the existing activate / deactivate routes. The
  // default rate cannot be deactivated (#3615), so its Inactive segment is
  // disabled with the reason, exactly as the menu used to hide the action.
  async function handleStatusChange(item: TaxRate, next: TaxStatus) {
    if (editingId === item.id) { setEditForm((f) => (f ? { ...f, status: next } : f)); return; }
    setStatusSavingId(item.id);
    try {
      if (next === 'active') await handleActivate(item);
      else await handleDeactivate(item);
    } finally {
      setStatusSavingId(null);
    }
  }

  function renderStatusToggle(item: TaxRate) {
    const isEditing = editingId === item.id;
    const isDefault = Number(item.is_default) === 1;
    return (
      <div style={{ display: 'flex', justifyContent: 'flex-end', margin: '12px 0 4px' }}>
        <StatusToggle
          tone="theme"
          ariaLabel={t('label_status')}
          options={STATUSES.map((s) => ({
            value: s,
            label: tStatus(s),
            ...(s === 'inactive' && isDefault ? { disabled: true, title: t('error_default_inactive') } : {}),
          }))}
          value={isEditing && editForm ? editForm.status : item.status}
          onChange={(next) => handleStatusChange(item, next as TaxStatus)}
          disabled={!canWrite || statusSavingId === item.id || (isEditing && editSaving)}
          title={!canWrite ? readOnlyTitle : undefined}
        />
      </div>
    );
  }

  // ─── Delete ──────────────────────────────────────────────────────────────────

  async function handleDelete() {
    if (!deleting) return;
    try {
      await apiFetch(`/taxes/${deleting.id}`, { method: 'DELETE' });
      setDeleting(null);
      if (editingId === deleting.id) { setEditingId(null); setEditForm(null); }
      setExpanded((prev) => { const next = new Set(prev); next.delete(deleting.id); return next; });
      load();
    } catch (err: any) {
      setDeleting(null);
      toast(err.message ?? t('error_generic'));
    }
  }

  // ─── Render helpers ──────────────────────────────────────────────────────────

  function renderDefaultToggle(checked: boolean, locked: boolean, onChange: (checked: boolean) => void) {
    return (
      <div style={{ marginBottom: 12 }}>
        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 14, cursor: locked ? 'default' : 'pointer' }}>
          <input
            type="checkbox"
            role="switch"
            checked={checked}
            disabled={locked}
            onChange={(e) => onChange(e.target.checked)}
          />
          {t('label_default')}
        </label>
        <p style={{ margin: '4px 0 0', fontSize: 12.5, color: '#888' }}>
          {t(locked ? 'default_locked_help' : 'default_toggle_help')}
        </p>
      </div>
    );
  }

  function renderInlineNewRow() {
    if (!inlineNew) return null;
    return (
      <div style={cardStyle}>
        <div style={{ padding: '16px 20px' }}>
          <div style={{ display: 'grid', gridTemplateColumns: '2fr 2fr 1fr', gap: 12, marginBottom: 12 }}>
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
                placeholder={t('placeholder_description')}
                style={inlineInputStyle}
              />
            </div>
            <div>
              <label style={inlineLabelStyle}>{t('label_rate')}</label>
              <input
                type="number" min="0" max="100" step="0.01"
                value={inlineNew.rate_percent}
                onChange={(e) => setInlineNew({ ...inlineNew, rate_percent: e.target.value })}
                placeholder="21.00"
                style={inlineInputStyle}
              />
            </div>
          </div>
          {renderDefaultToggle(
            inlineNew.is_default,
            false,
            (checked) => setInlineNew({ ...inlineNew, is_default: checked }),
          )}
          {inlineNew.error && <p style={errorStyle}>{inlineNew.error}</p>}
          <div style={inlineActionsRowStyle}>
            <button onClick={cancelInlineNew} style={btnSmall('#888')}>{t('cancel')}</button>
            <button onClick={saveInlineNew} disabled={inlineNew.saving} style={primaryBtnSmall()}>
              {inlineNew.saving ? t('saving') : t('save')}
            </button>
          </div>
        </div>
      </div>
    );
  }

  function renderRow(item: TaxRate) {
    const isSystem = Boolean(item.is_system);
    const isDefault = Number(item.is_default) === 1;
    const isExpanded = expanded.has(item.id);
    const isEditing = editingId === item.id;

    const menuItems: ContextMenuItem[] = [
      { kind: 'details' as const, label: t('details'), onClick: () => setDetails(item) },
      { kind: 'edit' as const, label: t('edit'), onClick: () => openEdit(item), disabled: !canWrite, title: readOnlyTitle },
      // #3615 — the default is replaced by making another rate the default; it
      // is never deactivated or deleted (the API refuses both with a 409).
      ...(!isDefault && item.status === 'active'
        ? [{ label: t('set_default'), onClick: () => handleSetDefault(item), disabled: !canWrite, title: readOnlyTitle }]
        : []),
      ...(!isSystem && !isDefault ? [{ kind: 'delete' as const, label: t('delete'), onClick: () => setDeleting(item), danger: true, disabled: !canWrite, title: readOnlyTitle }] : []),
    ];

    return (
      <div key={item.id} style={cardStyle}>
        {/* Collapsed header */}
        <div className={LIST_GRID_ROW_CLASS} style={rowStyle} onClick={() => toggleExpand(item.id)}>
          <div className={CELL_CLASS.name} title={item.name} style={{ minWidth: 0 }}>
            <div style={{ fontWeight: 600, fontSize: 15, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {item.name}
              {isDefault && (
                <span style={listNameBadgeAccentStyle}>
                  {t('default_badge')}
                </span>
              )}
              {isSystem && (
                <span style={listNameBadgeStyle}>
                  {t('system_badge')}
                </span>
              )}
            </div>
            {item.description && (
              <div style={{ fontSize: 12.5, color: '#888', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', marginTop: 1 }}>
                {item.description}
              </div>
            )}
          </div>
          <div className={CELL_CLASS.rate} style={{ fontSize: 13, color: '#555', textAlign: 'right' }}>
            {parseFloat(item.rate_percent) === 0 ? '0%' : `${parseFloat(item.rate_percent)}%`}
          </div>
          <div className={CELL_CLASS.status}>
            <StatusBadge status={item.status} label={tStatus(item.status)} />
          </div>
          <span className={CELL_CLASS.expand} style={{ fontSize: 14, color: '#aaa', transform: isExpanded ? 'rotate(180deg)' : 'none', transition: 'transform 0.15s' }}>▾</span>
          <div className={CELL_CLASS.actions} onClick={(e) => e.stopPropagation()}>
            <ContextMenu items={menuItems} ariaLabel={`Actions for ${item.name}`} />
          </div>
        </div>

        {/* Inline edit */}
        {isEditing && editForm && (
          <div style={{ padding: '16px 20px', borderTop: '1px solid var(--gd-border, #eee)' }}>
            {renderStatusToggle(item)}
            <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr', gap: 12, marginBottom: 12 }}>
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
                <label style={inlineLabelStyle}>{t('label_rate')}</label>
                <input
                  type="number" min="0" max="100" step="0.01"
                  value={editForm.rate_percent}
                  onChange={(e) => setEditForm({ ...editForm, rate_percent: e.target.value })}
                  style={inlineInputStyle}
                />
              </div>
            </div>
            <div style={{ marginBottom: 12 }}>
              <label style={inlineLabelStyle}>{t('label_description')}</label>
              <input
                value={editForm.description}
                onChange={(e) => setEditForm({ ...editForm, description: e.target.value })}
                placeholder={t('placeholder_description')}
                style={inlineInputStyle}
              />
            </div>
            {renderDefaultToggle(
              editForm.is_default,
              // The current default can only be replaced by making another rate
              // the default, so its toggle stays on (#3615).
              isDefault,
              (checked) => setEditForm({ ...editForm, is_default: checked }),
            )}
            {editError && <p style={errorStyle}>{editError}</p>}
            <div style={inlineActionsRowStyle}>
              <button onClick={cancelEdit} style={btnSmall('#888')}>{t('cancel')}</button>
              <button onClick={() => handleSave(item)} disabled={editSaving} style={primaryBtnSmall()}>
                {editSaving ? t('saving') : t('save')}
              </button>
            </div>
          </div>
        )}

        {/* Read-only expanded */}
        {isExpanded && !isEditing && (
          <div style={{ padding: '0 20px 16px', borderTop: '1px solid var(--gd-border, #eee)' }}>
            {renderStatusToggle(item)}
            <DetailRow label={t('label_description')} value={item.description ?? t('no_description')} />
            <DetailRow label={t('label_default')} value={isDefault ? t('yes') : t('no')} />
          </div>
        )}
      </div>
    );
  }

  // ─── Render ───────────────────────────────────────────────────────────────────

  if (gymLoading || !canRead) return null;

  return (
    <div style={{ padding: '24px 32px' }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 20 }}>
        <h1 style={{ margin: 0, fontSize: 24, fontWeight: 700 }}>{t('title')}</h1>
        <button onClick={openInlineNew} title={readOnlyTitle} style={readOnlyStyle(primaryBtnStyle(), !canWrite)} disabled={!canWrite || inlineNew !== null}>{t('add')}</button>
      </div>

      {/* #3932: the Nutrition Plan Templates filter bar — a Name search and a
          Status filter, both matched by GET /taxes. */}
      <FilterBar>
        <FilterField label={t('filter_name')} htmlFor="taxes-search">
          <input
            id="taxes-search"
            type="search"
            value={nameInput}
            onChange={(e) => setNameInput(e.target.value)}
            placeholder={t('filter_name_placeholder')}
            style={{ ...filterControlStyle, minWidth: 220 }}
          />
        </FilterField>
        <FilterField label={t('label_status')} htmlFor="taxes-status">
          <StatusFilter
            id="taxes-status"
            value={statusFilter}
            onChange={setStatusFilter}
            options={STATUSES.map((s) => ({ value: s, label: tStatus(s) }))}
            allLabel={tStatus('all')}
            style={filterControlStyle}
          />
        </FilterField>
      </FilterBar>

      {loading ? (
        <p style={{ color: '#888' }}>{t('loading')}</p>
      ) : items.length === 0 && !inlineNew ? (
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
                <div key={col.key} className={CELL_CLASS[col.key]} style={col.align ? { textAlign: col.align } : undefined}>
                  {col.labelKey ? t(col.labelKey) : null}
                </div>
              ))}
            </div>

            {/* Inline new */}
            {renderInlineNewRow()}

            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {items.map(renderRow)}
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
        cancelLabel={t('close')}
        saveLabel=""
        extraFooter={<ViewAuditLogButton entityType="tax_rate" entityId={details?.id} onNavigate={() => setDetails(null)} />}
        onCancel={() => setDetails(null)}
        onSave={() => setDetails(null)}
      >
        {details && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <ModalField label={t('label_name')} value={details.name} />
            <ModalField label={t('label_description')} value={details.description ?? t('no_description')} />
            <ModalField label={t('label_rate')} value={`${parseFloat(details.rate_percent)}%`} />
            <ModalField label={t('label_status')} value={tStatus(details.status)} />
            <ModalField label={t('label_default')} value={Number(details.is_default) === 1 ? t('yes') : t('no')} />
            <hr style={{ margin: '4px 0', borderColor: '#eee' }} />
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
              <ModalField label={t('audit_created_at')} value={fmtDate(details.created_at, gymFmt)} />
              <ModalField label={t('audit_created_by')} value={details.created_by ?? '—'} />
              <ModalField label={t('audit_modified_at')} value={fmtDate(details.modified_at, gymFmt)} />
              <ModalField label={t('audit_modified_by')} value={details.modified_by ?? '—'} />
            </div>
          </div>
        )}
      </CrudModal>

      {/* Impact confirmation before persisting an edit */}
      <ConfirmDialog
        open={pendingImpact !== null}
        message={pendingImpact ? ((
          <div>
            <p style={{ margin: '0 0 8px', fontWeight: 600 }}>{t('impact_title')}</p>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4, margin: '0 0 8px' }}>
              <span>{t('impact_products')}: {t('impact_affected', { count: pendingImpact.impact.products })}</span>
              <span>{t('impact_membership_plans')}: {t('impact_affected', { count: pendingImpact.impact.membership_plans })}</span>
            </div>
            <p style={{ margin: 0 }}>{t('impact_body')}</p>
          </div>
        )) as any : ''}
        confirmLabel={t('impact_continue')}
        cancelLabel={t('cancel')}
        onConfirm={handleConfirmImpact}
        onCancel={() => setPendingImpact(null)}
      />

      {/* Delete confirm */}
      <ConfirmDialog
        open={deleting !== null}
        message={(<div><p style={{ margin: '0 0 8px', fontWeight: 600 }}>{t('confirm_delete_title')}</p><p style={{ margin: 0 }}>{t('confirm_delete_body')}</p></div>) as any}
        confirmLabel={t('confirm_delete')}
        cancelLabel={t('cancel')}
        onConfirm={handleDelete}
        onCancel={() => setDeleting(null)}
      />
    </div>
  );
}

// ─── Sub-components ───────────────────────────────────────────────────────────

function DetailRow({ label, value }: { label: string; value: string }) {
  return (
    <div style={{ display: 'flex', gap: 8, padding: '3px 0', fontSize: 13 }}>
      <span style={{ width: 160, flexShrink: 0, color: '#666' }}>{label}</span>
      <span style={{ color: '#111', flex: 1, whiteSpace: 'pre-wrap' }}>{value}</span>
    </div>
  );
}

function ModalField({ label, value }: { label: string; value: string }) {
  return (
    <div>
      {label && <span style={{ fontSize: 11, fontWeight: 600, color: '#888', textTransform: 'uppercase', letterSpacing: '0.04em' }}>{label}</span>}
      <p style={{ margin: '2px 0 0', fontSize: 14 }}>{value}</p>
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
  marginBottom: 4,
  ...sortableHeaderBandStyle,
};

const inlineLabelStyle: React.CSSProperties = {
  display: 'block', fontSize: 12.5, fontWeight: 600, color: '#555', marginBottom: 4,
};

const inlineInputStyle: React.CSSProperties = {
  width: '100%', padding: '8px 10px', borderRadius: 6, border: '1px solid #ccc',
  fontSize: 14, boxSizing: 'border-box', background: '#fff',
};

const inlineSelectStyle: React.CSSProperties = inlineInputStyle;

const errorStyle: React.CSSProperties = { margin: '8px 0 0', fontSize: 13, color: '#c0392b' };
