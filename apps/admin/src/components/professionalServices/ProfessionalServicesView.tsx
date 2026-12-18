'use client';

import React, { useEffect, useRef, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { FieldTranslationsModal, GlobeButton } from '@/components/exercises/FieldTranslationsModal';
import { localeLabel } from '@/lib/localeLabels';
import { useApiClient } from '@/lib/apiClient';
import { useToast } from '@/components/Toast';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { ContextMenu, ContextMenuItem } from '@/components/ContextMenu';
import {
  LIST_GRID_ROW_CLASS, LIST_MIN_WIDTH_CLASS, type ListGridColumn,
  listCellClasses, listScrollerClass, listNameBadgeStyle,
} from '@/components/listChrome';
import { CrudModal } from '@/components/CrudModal';
import { ViewAuditLogButton } from '@/components/ViewAuditLogButton';
import { StatusBadge } from '@/components/StatusBadge';
import { StatusToggle } from '@/components/StatusToggle';
import { FilterBar, FilterField, filterControlStyle } from '@/components/FilterBar';
import { sortableHeaderBandStyle } from '@/components/SortableHeader';
import { cardSurfaceStyle, primaryBtnSmall, primaryBtnStyle, readOnlyStyle } from '@/components/ui';
import {
  cardSectionLabelStyle, formControlStyle, formErrorStyle, formFieldLabelStyle, formHelpTextStyle,
  inlineActionsRowStyle, inlineEditorStyle, secondaryBtnSmall,
  itemNameTextStyle, itemDescriptionTextStyle,
  bodyTextColor, mutedTextColor, separatorColor,
} from '@/components/formChrome';
import { ProfessionalServiceImageModal } from './ProfessionalServiceImageModal';
import { MemberAvatar } from '@/components/MemberAvatar';
import { MemberImageField } from '@/components/MemberImageField';
import { CardGrid, CardSquareImage } from '@/components/CardGrid';
import { ExerciseViewToggle, useExerciseViewMode } from '@/components/exercises/ExerciseViewToggle';
import { useGymFormatSettings } from '@/lib/useGymFormatSettings';
import { formatGymDateTime } from '@/lib/gymFormat';
import { SortableItems, SortableItem } from '@/components/SortableItems';
import {
  PS_LOCALES, PS_BOOKING_TYPES, bookingTypeLabelKey, type PsBookingType, PS_SHARING_TYPES, sharingTypeLabelKey, type PsSharingType, applyTextValues, editLocaleFor, emptyForm, formErrorKey, formFor, localizedText, matchesSearch, textValuesOf, textsOfRow, toPayload, type PsTextField, type Form, type Loc, type PsRow,
} from './psModel';

/**
 * #2110 — the one renderer of Professional Services. The gym's own page and
 * Cordel's Base page both render this component; what differs is data and
 * permissions, and that lives in `ProfessionalServicesConfig`, never in a second
 * set of cards, rows, editors or modals.
 */
export interface ProfessionalServicesConfig {
  /** API root: `/professional-services` or `/platform/professional-services`. */
  apiRoot: string;
  /** Base objects live under the platform root, so no gym bucket is needed. */
  requiresGymStorage: boolean;
  /** A gym's service has a per-gym Active/Inactive status; a Base one has none. Both have Duplicate (#4607). */
  hasStatus: boolean;
  /** A Base service needs a name in every language; a gym's own falls back to English. */
  requireAllTranslations: boolean;
  /** A row whose definition cannot be edited or deleted here (a gym's System service). */
  isReadOnlyDefinition: (item: PsRow) => boolean;
  canWrite: boolean;
  readOnlyTitle?: string;
  /** Re-fetch when this changes (the active gym). */
  reloadKey?: string | null;
  title: string;
  addLabel: string;
  emptyLabel: string;
  /** Extra header buttons (the gym page's Import), given the reload function. */
  headerActions?: (reload: () => void) => React.ReactNode;
  /**
   * #4303: the route a drag-and-drop order is saved to (the gym page's
   * `/professional-services/order`). Absent = the list has no custom order (a
   * Base service is listed by no gym), so no drag handle is drawn.
   */
  orderPath?: string;
}

interface ListColumn extends ListGridColumn {
  labelKey?: string;
  width: number;
  grow?: number;
}

/** #1011 — one declaration for the header band and the rows. */
/** The two per-gym availability states the activate/deactivate routes set. */
const PS_STATUSES = ['active', 'inactive'] as const;

// #4303: the columns in the issue's order. The headers are labels only — the
// list is shown in the order staff set by dragging, so no header sorts it — and
// the row itself (not a chevron cell) expands the read-only view.
const LIST_COLUMNS: ListColumn[] = [
  { key: 'drag', width: 18, mobile: 'keep' },
  { key: 'thumbnail', width: 36, mobile: 'secondary' },
  { key: 'name', labelKey: 'col_name', width: 160, grow: 2, mobile: 'name' },
  { key: 'description', labelKey: 'col_description', width: 160, grow: 2, mobile: 'secondary' },
  { key: 'created_by', labelKey: 'col_created_by', width: 120, mobile: 'secondary' },
  { key: 'created_at', labelKey: 'col_created_at', width: 140, mobile: 'secondary' },
  { key: 'booking_type', labelKey: 'col_booking_type', width: 120, mobile: 'secondary' },
  { key: 'status', labelKey: 'col_status', width: 100, mobile: 'keep' },
  { key: 'actions', width: 44, mobile: 'actions' },
];
const CELL_CLASS = listCellClasses(LIST_COLUMNS);
const LIST_COLUMN_GAP = 10;
const ROW_PADDING_X = 16;
const gridColumns = (cols: ListColumn[]) =>
  cols.map((c) => (c.grow ? `minmax(${c.width}px, ${c.grow}fr)` : `${c.width}px`)).join(' ');
const minWidth = (cols: ListColumn[]) =>
  cols.reduce((sum, c) => sum + c.width, 0) + LIST_COLUMN_GAP * (cols.length - 1) + ROW_PADDING_X * 2;

export function ProfessionalServicesView(cfg: ProfessionalServicesConfig) {
  const t = useTranslations('professional_services');
  const tStatus = useTranslations('status');
  const fmt = useGymFormatSettings();
  const { apiFetch } = useApiClient();
  const { toast } = useToast();
  const { canWrite, readOnlyTitle } = cfg;

  // A Base service carries no status, so its list has no status column; a list
  // with no custom order (`orderPath` absent) has no drag column.
  const columns = LIST_COLUMNS.filter((c) =>
    (c.key !== 'status' || cfg.hasStatus) && (c.key !== 'drag' || Boolean(cfg.orderPath)));
  const columnsCss = gridColumns(columns);
  const rowStyle: React.CSSProperties = {
    display: 'grid', gridTemplateColumns: columnsCss, alignItems: 'center', gap: LIST_COLUMN_GAP,
    padding: `12px ${ROW_PADDING_X}px`, cursor: 'pointer', userSelect: 'none',
  };
  // #3932: the Nutrition Plan Templates header band — its type and hairline
  // (`sortableHeaderBandStyle`) over this list's own grid geometry.
  const colHeaderStyle: React.CSSProperties = {
    display: 'grid', gridTemplateColumns: columnsCss, alignItems: 'center', gap: LIST_COLUMN_GAP,
    padding: `8px ${ROW_PADDING_X}px`, ...sortableHeaderBandStyle,
  };

  const [view, setView] = useExerciseViewMode();
  const [items, setItems] = useState<PsRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [q, setQ] = useState('');
  const [expanded, setExpanded] = useState<Set<number>>(new Set());
  const [form, setForm] = useState<Form | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [details, setDetails] = useState<PsRow | null>(null);
  const [imageOf, setImageOf] = useState<PsRow | null>(null);
  const [deleting, setDeleting] = useState<PsRow | null>(null);
  const [statusSavingId, setStatusSavingId] = useState<number | null>(null);
  // #2129: the server refuses a delete while records still reference the service.
  const [inUse, setInUse] = useState<{ activities: number; calendar_events: number; product_snapshots: number } | null>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  // #2331: which field's translations modal is open, and for which text source.
  const tAll = useTranslations();
  // #4393: the profile language the read-only texts are shown in and an existing
  // service's default Name/Description fields edit.
  const uiLocale = useLocale();
  const profileLoc = editLocaleFor(uiLocale);
  const [langModal, setLangModal] = useState<{ field: PsTextField; row: PsRow | null } | null>(null);
  const langLocales = PS_LOCALES.map((c) => ({ code: c, label: localeLabel(c, (key) => tAll(key as any)) }));
  const fieldLabel = (f: PsTextField) => t(f === 'name' ? 'label_name' : 'label_description');
  const globeRow: React.CSSProperties = { display: 'flex', alignItems: 'center', gap: 4 };

  useEffect(() => { load(); }, [cfg.reloadKey, cfg.apiRoot]);

  async function load() {
    setLoading(true);
    try {
      setItems(await apiFetch<PsRow[]>(cfg.apiRoot));
    } catch (err: any) {
      toast(err.message ?? t('error_generic'));
    } finally {
      setLoading(false);
    }
  }

  function toggleExpand(id: number) {
    if (form?.id === id) return;
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }

  function openNew() {
    setForm(emptyForm()); setError(null);
    setTimeout(() => nameRef.current?.focus(), 50);
  }

  function openEdit(item: PsRow) {
    // Editing happens in the List view only; Edit from a card switches to it (#2010).
    setView('list');
    setForm(formFor(item)); setError(null);
    setExpanded((prev) => new Set([...prev, item.id]));
  }

  function cancelEdit() { setForm(null); setError(null); }

  async function save() {
    if (!form) return;
    const key = formErrorKey(form, cfg.requireAllTranslations);
    if (key) { setError(t(key)); return; }
    setSaving(true); setError(null);
    try {
      await apiFetch(form.id == null ? cfg.apiRoot : `${cfg.apiRoot}/${form.id}`, {
        method: form.id == null ? 'POST' : 'PUT',
        body: JSON.stringify(toPayload(form)),
      });
      setForm(null);
      await load();
    } catch (err: any) {
      setError(err.message ?? t('error_generic'));
    } finally {
      setSaving(false);
    }
  }

  async function action(item: PsRow, verb: 'duplicate') {
    try {
      await apiFetch(`${cfg.apiRoot}/${item.id}/${verb}`, { method: 'POST' });
      load();
    } catch (err: any) { toast(err.message ?? t('error_generic')); }
  }

  // #2256: syncs name, description (+ translations) and an absent image from the Base service.
  async function handleUpdateSystemData(item: PsRow) {
    try {
      const res: any = await apiFetch(`${cfg.apiRoot}/${item.id}/update-system-data`, { method: 'POST' });
      toast(res?.updated?.length ? t('update_system_data_done') : t('update_system_data_up_to_date'));
      load();
    } catch (err: any) {
      toast(err?.body?.code === 'base_unavailable' ? t('update_system_data_base_gone') : (err.message ?? t('error_generic')));
    }
  }

  const handleDuplicate = (item: PsRow) => action(item, 'duplicate');

  async function handleDelete() {
    if (!deleting) return;
    try {
      await apiFetch(`${cfg.apiRoot}/${deleting.id}`, { method: 'DELETE' });
      const id = deleting.id;
      setDeleting(null);
      if (form?.id === id) setForm(null);
      setExpanded((prev) => { const next = new Set(prev); next.delete(id); return next; });
      load();
    } catch (err: any) {
      setDeleting(null);
      if (err?.status === 409 && err?.body?.code === 'professional_service_in_use') {
        setInUse(err.body.references);
        return;
      }
      toast(err.message ?? t('error_generic'));
    }
  }

  function applyImageChange(updated: unknown) {
    const next = updated as PsRow;
    setItems((prev) => prev.map((r) => (r.id === next.id
      ? { ...r, image_url: next.image_url, image_thumbnail_url: next.image_thumbnail_url, modified_at: next.modified_at }
      : r)));
  }

  function setText(l: Loc, field: 'name' | 'description', value: string) {
    setForm((f) => f && ({ ...f, texts: { ...f.texts, [l]: { ...f.texts[l], [field]: value } } }));
  }

  const dash = '—';
  const when = (v: string | null | undefined) => (v ? formatGymDateTime(v, fmt) : dash);
  const capacityText = (item: PsRow) => (item.max_capacity == null ? t('no_max_capacity') : String(item.max_capacity));
  const truncatedCell: React.CSSProperties = { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 13 };

  // ─── Display order (#4303) ─────────────────────────────────────────────────
  // The order staff set by dragging, persisted by the API and read by the
  // Members App and Members → Professional Services. The page shows the new
  // order at once and re-reads the list if the save is refused. A searched view
  // sends only the rows it shows; the API reorders them inside their own slots.
  const reorderable = Boolean(cfg.orderPath) && canWrite;
  async function handleReorder(orderedIds: number[]) {
    if (!cfg.orderPath) return;
    const moved = new Set(orderedIds);
    const byId = new Map(items.map((r) => [r.id, r]));
    const queue = orderedIds.map((id) => byId.get(id)!).filter(Boolean);
    setItems((prev) => prev.map((r) => (moved.has(r.id) ? queue.shift() ?? r : r)));
    try {
      await apiFetch(cfg.orderPath, { method: 'PUT', body: JSON.stringify({ order: orderedIds }) });
    } catch (err: any) {
      toast(err.message ?? t('error_generic'));
      await load();
    }
  }

  // ─── Editor (create and edit share it) ─────────────────────────────────────

  function renderEditor() {
    if (!form) return null;
    const item = form.id == null ? null : items.find((r) => r.id === form.id) ?? null;
    // #4393: editing an existing service reads and writes the profile language's
    // translation (English stays as it is); creating one still fills the required
    // English base name, the value every other language falls back to.
    const loc: Loc = form.id == null ? 'en' : profileLoc;
    const fallbackPlaceholder = (f: PsTextField, key: string) =>
      (form.texts[loc][f].trim() ? '' : localizedText(form.texts, f, loc)) || t(key as any);
    return (
      <div style={inlineEditorStyle}>
        {item && renderStatusToggle(item)}
        <label style={formFieldLabelStyle}>{t('label_name')} *</label>
        <div style={globeRow}>
          <input
            ref={nameRef}
            style={{ ...formControlStyle, flex: 1 }} value={form.texts[loc].name} maxLength={150}
            placeholder={fallbackPlaceholder('name', 'placeholder_name')}
            onChange={(e) => setText(loc, 'name', e.target.value)}
          />
          <GlobeButton label={t('translations_open', { field: fieldLabel('name') })} onClick={() => setLangModal({ field: 'name', row: null })} />
        </div>
        <label style={formFieldLabelStyle}>{t('label_description')}</label>
        <div style={globeRow}>
          <textarea
            style={{ ...formControlStyle, minHeight: 64, flex: 1 }} value={form.texts[loc].description} maxLength={2000}
            placeholder={fallbackPlaceholder('description', 'placeholder_description')}
            onChange={(e) => setText(loc, 'description', e.target.value)}
          />
          <GlobeButton label={t('translations_open', { field: fieldLabel('description') })} onClick={() => setLangModal({ field: 'description', row: null })} />
        </div>
        <label style={formFieldLabelStyle}>{t('label_max_capacity')}</label>
        <input
          style={formControlStyle} inputMode="numeric" value={form.unlimited ? '' : form.max_capacity}
          placeholder={t('placeholder_max_capacity')} disabled={form.unlimited}
          onChange={(e) => setForm({ ...form, max_capacity: e.target.value })}
        />
        <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13 }}>
          <input
            type="checkbox" checked={form.unlimited}
            onChange={(e) => setForm({ ...form, unlimited: e.target.checked })}
          />
          {t('label_unlimited')}
        </label>
        <div style={formHelpTextStyle}>{t('max_capacity_help')}</div>
        <label style={formFieldLabelStyle}>{t('label_min_participants')}</label>
        <input
          style={formControlStyle} inputMode="numeric" value={form.min_participants}
          onChange={(e) => setForm({ ...form, min_participants: e.target.value })}
        />
        <div style={formHelpTextStyle}>{t('min_participants_help')}</div>
        <label style={formFieldLabelStyle} htmlFor="ps-booking-type">{t('label_booking_type')} *</label>
        <select
          id="ps-booking-type" style={formControlStyle} value={form.booking_type}
          onChange={(e) => setForm({ ...form, booking_type: e.target.value as PsBookingType })}
        >
          {PS_BOOKING_TYPES.map((v) => <option key={v} value={v}>{t(bookingTypeLabelKey(v))}</option>)}
        </select>
        <div style={formHelpTextStyle}>{t('booking_type_help')}</div>
        <label style={formFieldLabelStyle} htmlFor="ps-sharing-type">{t('label_sharing_type')} *</label>
        <select
          id="ps-sharing-type" style={formControlStyle} value={form.sharing_type}
          onChange={(e) => setForm({ ...form, sharing_type: e.target.value as PsSharingType })}
        >
          {PS_SHARING_TYPES.map((v) => <option key={v} value={v}>{t(sharingTypeLabelKey(v))}</option>)}
        </select>
        <div style={formHelpTextStyle}>{t('sharing_type_help')}</div>
        {item && (
          <>
            <div style={{ ...cardSectionLabelStyle, margin: '12px 0 8px' }}>{t('section_media')}</div>
            <MemberImageField
              target={{
                kind: 'immediate',
                memberId: item.id,
                basePath: cfg.apiRoot,
                imageUrl: item.image_url ?? null,
                stamp: item.modified_at,
                onChanged: applyImageChange,
              }}
              disabled={!canWrite}
              disabledTitle={readOnlyTitle}
              requiresGymStorage={cfg.requiresGymStorage}
              label={(key) => t(key as any)}
            />
          </>
        )}
        {error && <div style={formErrorStyle} role="alert">{error}</div>}
        <div style={inlineActionsRowStyle}>
          <button style={primaryBtnSmall()} disabled={saving} onClick={save}>{saving ? t('saving') : t('save')}</button>
          <button style={secondaryBtnSmall} disabled={saving} onClick={cancelEdit}>{t('cancel')}</button>
        </div>
      </div>
    );
  }

  // ─── Status toggle (#4257) ─────────────────────────────────────────────────
  // A gym service's one Status control, in the top-right corner of its expanded
  // card (read-only and Edit mode alike), in place of the ⋮ menu's Activate /
  // Deactivate. The editor never carried a status, so the toggle persists at
  // once in both halves, through the existing `POST …/:id/activate|deactivate`
  // routes, which keep deciding the gym's own availability row (#2010). A Base
  // service has no status, so it has no toggle.
  async function handleStatusChange(item: PsRow, next: string) {
    setStatusSavingId(item.id);
    try {
      await apiFetch(`${cfg.apiRoot}/${item.id}/${next === 'active' ? 'activate' : 'deactivate'}`, { method: 'POST' });
      load();
    } catch (err: any) {
      toast(err.message ?? t('error_generic'));
    } finally {
      setStatusSavingId(null);
    }
  }

  function renderStatusToggle(item: PsRow) {
    if (!cfg.hasStatus || !item.status) return null;
    return (
      <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: 8 }}>
        <StatusToggle
          tone="theme"
          ariaLabel={t('label_status')}
          options={PS_STATUSES.map((s) => ({ value: s, label: tStatus(s) }))}
          value={item.status}
          onChange={(next) => handleStatusChange(item, next)}
          disabled={!canWrite || statusSavingId === item.id || saving}
          title={!canWrite ? readOnlyTitle : undefined}
        />
      </div>
    );
  }

  // ─── Read-only expanded body ───────────────────────────────────────────────

  function renderExpanded(item: PsRow) {
    return (
      <div style={{ padding: '12px 20px 16px', borderTop: `1px solid ${separatorColor}` }}>
        {renderStatusToggle(item)}
        <DetailRow role="name" label={t('label_name')} value={localizedText(textsOfRow(item), 'name', profileLoc) || dash} globe={() => setLangModal({ field: 'name', row: item })} globeLabel={t('translations_open', { field: fieldLabel('name') })} />
        <DetailRow role="description" label={t('label_description')} value={localizedText(textsOfRow(item), 'description', profileLoc) || t('no_description')} globe={() => setLangModal({ field: 'description', row: item })} globeLabel={t('translations_open', { field: fieldLabel('description') })} />
        <DetailRow label={t('label_max_capacity')} value={capacityText(item)} />
        <DetailRow label={t('label_min_participants')} value={item.min_participants == null ? dash : String(item.min_participants)} />
        <DetailRow label={t('label_booking_type')} value={t(bookingTypeLabelKey(item.booking_type))} />
        <DetailRow label={t('label_sharing_type')} value={t(sharingTypeLabelKey(item.sharing_type))} />
        {/* Same order as the editor: texts, capacity, then Media (#2241). */}
        <div style={{ ...cardSectionLabelStyle, margin: '12px 0 8px' }}>{t('section_media')}</div>
        {item.image_url ? (
          <div style={{ width: 160, cursor: 'zoom-in' }} role="button" tabIndex={0} aria-label={item.display_name}
            onClick={() => setImageOf(item)}
            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setImageOf(item); } }}>
            <CardSquareImage src={item.image_url} alt={item.display_name} version={item.modified_at} placeholder={null} />
          </div>
        ) : (
          <div style={{ fontSize: 13, color: mutedTextColor }}>{dash}</div>
        )}
      </div>
    );
  }

  // ─── Card header (Cards view, #2010) ───────────────────────────────────────

  function renderCardHeader(item: PsRow, menuItems: ContextMenuItem[], dragHandle: React.ReactNode) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column' }}>
        {item.image_url && (
          <div role="button" tabIndex={0} aria-label={item.display_name} style={{ cursor: 'zoom-in' }}
            onClick={() => setImageOf(item)}
            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setImageOf(item); } }}>
            <CardSquareImage src={item.image_url} alt={item.display_name} version={item.modified_at} placeholder={null} />
          </div>
        )}
        <div style={{ padding: '12px 16px', display: 'flex', flexDirection: 'column', gap: 8, cursor: 'pointer' }} onClick={() => toggleExpand(item.id)}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            {dragHandle}
            <div style={{ flex: 1, minWidth: 0, fontWeight: 600, fontSize: 16, overflowWrap: 'anywhere' }}>
              {item.display_name}
              {Boolean(item.is_system) && cfg.hasStatus && <span style={listNameBadgeStyle}>{t('system_badge')}</span>}
            </div>
            <div onClick={(e) => e.stopPropagation()}>
              <ContextMenu items={menuItems} ariaLabel={`Actions for ${item.display_name}`} />
            </div>
          </div>
          <div
            title={item.display_description ?? undefined}
            style={{ fontSize: 13, color: mutedTextColor, display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}
          >
            {item.display_description || dash}
          </div>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            {item.status ? <StatusBadge status={item.status} label={tStatus(item.status)} /> : <span />}
            <span style={{ fontSize: 13, color: mutedTextColor }}>{t('label_max_capacity')}: {item.max_capacity ?? dash}</span>
          </div>
        </div>
      </div>
    );
  }

  function renderRow(item: PsRow, dragHandle: React.ReactNode = null) {
    const isSystem = cfg.isReadOnlyDefinition(item);
    const isExpanded = expanded.has(item.id);
    const isEditing = form?.id === item.id;

    // #3347: Edit first, Delete penultimate, Details last (the shared menu
    // orders by `kind`); between them #802's Duplicate. Status is the expanded
    // card's top-right toggle since #4257, never a menu item. A read-only
    // definition hides Edit and Delete; a Base service has no status, so it
    // keeps Edit / Duplicate / Delete / Details. Duplicate is every row's,
    // Base and gym alike (#4607): the API names the copy and places it below.
    const menuItems: ContextMenuItem[] = [
      ...(!isSystem ? [{ kind: 'edit' as const, label: t('edit'), onClick: () => openEdit(item), disabled: !canWrite, title: readOnlyTitle }] : []),
      { label: t('duplicate'), onClick: () => handleDuplicate(item), disabled: !canWrite, title: readOnlyTitle },
      ...(cfg.hasStatus && item.base_professional_service_id
        ? [{ label: t('update_system_data'), onClick: () => handleUpdateSystemData(item), disabled: !canWrite, title: readOnlyTitle }] : []),
      ...(!isSystem ? [{ kind: 'delete' as const, label: t('delete'), onClick: () => setDeleting(item), danger: true, disabled: !canWrite, title: readOnlyTitle }] : []),
      { kind: 'details' as const, label: t('details'), onClick: () => setDetails(item) },
    ];

    return (
      <div key={item.id} style={{ ...cardSurfaceStyle, overflow: 'hidden' }}>
        {view === 'cards' ? renderCardHeader(item, menuItems, dragHandle) : (
          <div className={LIST_GRID_ROW_CLASS} style={rowStyle} onClick={() => toggleExpand(item.id)} aria-expanded={isExpanded}>
            {cfg.orderPath && <div className={CELL_CLASS.drag} onClick={(e) => e.stopPropagation()}>{dragHandle}</div>}
            <div className={CELL_CLASS.thumbnail}>
              {/* No image → no thumbnail at all, not an empty placeholder (#2110). */}
              {(item.image_thumbnail_url ?? item.image_url) && (
                <span role="button" tabIndex={0} aria-label={item.display_name} style={{ cursor: 'zoom-in', display: 'inline-flex' }}
                  onClick={(e) => { e.stopPropagation(); setImageOf(item); }}
                  onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); setImageOf(item); } }}>
                  <MemberAvatar name={item.display_name} imageUrl={item.image_thumbnail_url ?? item.image_url ?? null} stamp={item.modified_at} size={36} />
                </span>
              )}
            </div>
            <div className={CELL_CLASS.name} title={item.display_name} style={{ minWidth: 0, fontWeight: 600, fontSize: 15, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {item.display_name}
              {Boolean(item.is_system) && cfg.hasStatus && <span style={listNameBadgeStyle}>{t('system_badge')}</span>}
            </div>
            {/* Truncated here; the whole text is the expanded view's and the editor's. */}
            <div className={CELL_CLASS.description} title={item.display_description ?? undefined} style={{ ...truncatedCell, color: mutedTextColor }}>
              {item.display_description || dash}
            </div>
            <div className={CELL_CLASS.created_by} title={item.created_by ?? undefined} style={truncatedCell}>{item.created_by ?? dash}</div>
            <div className={CELL_CLASS.created_at} style={truncatedCell}>{when(item.created_at)}</div>
            <div className={CELL_CLASS.booking_type} style={truncatedCell}>{t(bookingTypeLabelKey(item.booking_type))}</div>
            {cfg.hasStatus && (
              <div className={CELL_CLASS.status}>
                {item.status && <StatusBadge status={item.status} label={tStatus(item.status)} />}
              </div>
            )}
            <div className={CELL_CLASS.actions} onClick={(e) => e.stopPropagation()}>
              <ContextMenu items={menuItems} ariaLabel={`Actions for ${item.display_name}`} />
            </div>
          </div>
        )}

        {isEditing && <div style={{ padding: 12, borderTop: '1px solid var(--gd-border, #eee)' }}>{renderEditor()}</div>}
        {isExpanded && !isEditing && renderExpanded(item)}
      </div>
    );
  }

  // ─── Render ────────────────────────────────────────────────────────────────

  const visible = items.filter((s) => matchesSearch(s, q));
  const visibleIds = visible.map((r) => r.id);
  const renderSortableRow = (item: PsRow) => (
    <SortableItem key={item.id} id={item.id} enabled={reorderable} label={t('drag_to_reorder')} style={{ minWidth: 0 }}>
      {(handle) => renderRow(item, handle)}
    </SortableItem>
  );
  const newEditor = form?.id === null ? <div style={{ marginBottom: 12 }}>{renderEditor()}</div> : null;

  return (
    <div style={{ padding: '24px 32px' }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', marginBottom: 20 }}>
        <h1 style={{ margin: 0, fontSize: 24, fontWeight: 700 }}>{cfg.title}</h1>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {cfg.headerActions?.(load)}
          <button onClick={openNew} title={readOnlyTitle} style={readOnlyStyle(primaryBtnStyle(), !canWrite)} disabled={!canWrite || form?.id === null}>{cfg.addLabel}</button>
        </div>
      </div>

      {/* #3932: the Nutrition Plan Templates filter bar — the same search,
          labelled, and the Cards | List toggle on the right. */}
      <FilterBar>
        <FilterField label={t('filter_search')} htmlFor="ps-search">
          <input
            id="ps-search"
            type="search"
            style={{ ...filterControlStyle, minWidth: 220 }}
            placeholder={t('search_placeholder')}
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
        </FilterField>
        <div style={{ marginLeft: 'auto' }}>
          <ExerciseViewToggle value={view} onChange={setView} />
        </div>
      </FilterBar>

      {newEditor}

      {loading ? (
        <p style={{ color: '#888' }}>{t('loading')}</p>
      ) : visible.length === 0 ? (
        form?.id === null ? null : <p style={{ color: '#888' }}>{cfg.emptyLabel}</p>
      ) : view === 'cards' ? (
        cfg.orderPath ? (
          <SortableItems ids={visibleIds} layout="grid" onReorder={handleReorder}>
            <CardGrid>{visible.map(renderSortableRow)}</CardGrid>
          </SortableItems>
        ) : <CardGrid>{visible.map((r) => renderRow(r))}</CardGrid>
      ) : (
        <div className={listScrollerClass('collapse')} style={{ overflowX: 'auto' }}>
          <div className={LIST_MIN_WIDTH_CLASS} style={{ minWidth: minWidth(columns) }}>
            <div className={LIST_GRID_ROW_CLASS} style={colHeaderStyle}>
              {columns.map((col) => (
                <div key={col.key} className={CELL_CLASS[col.key]}>{col.labelKey ? t(col.labelKey) : null}</div>
              ))}
            </div>
            {cfg.orderPath ? (
              <SortableItems ids={visibleIds} layout="list" onReorder={handleReorder}>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>{visible.map(renderSortableRow)}</div>
              </SortableItems>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>{visible.map((r) => renderRow(r))}</div>
            )}
          </div>
        </div>
      )}

      <FieldTranslationsModal
        open={langModal !== null}
        title={langModal ? t('translations_title', { field: fieldLabel(langModal.field) }) : ''}
        locales={langLocales}
        values={langModal ? textValuesOf(langModal.row ? textsOfRow(langModal.row) : (form?.texts ?? emptyForm().texts), langModal.field) : {}}
        multiline={langModal?.field === 'description'}
        readOnly={langModal?.row != null}
        saveLabel={t('save')}
        cancelLabel={t('cancel')}
        closeLabel={t('translations_close')}
        emptyLabel="—"
        onClose={() => setLangModal(null)}
        onSave={(vals) => {
          if (langModal) setForm((f) => f && applyTextValues(f, langModal.field, vals));
          setLangModal(null);
        }}
      />
      <ProfessionalServiceImageModal
        target={imageOf ? { name: imageOf.display_name, imageUrl: imageOf.image_url, description: imageOf.display_description, version: imageOf.modified_at } : null}
        onClose={() => setImageOf(null)}
        closeLabel={t('close')}
        noImageLabel={t('image_none')}
        noDescriptionLabel={t('no_description')}
      />
      <CrudModal
        open={details !== null}
        title={t('details_title')}
        error={null}
        saving={false}
        hideSave
        cancelLabel={t('close')}
        saveLabel=""
        extraFooter={<ViewAuditLogButton entityType="professional_service" entityId={details?.id} onNavigate={() => setDetails(null)} />}
        onCancel={() => setDetails(null)}
        onSave={() => setDetails(null)}
      >
        {details && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <ModalField label={t('label_name')} value={details.name || dash} />
            <ModalField label={t('label_description')} value={details.description || t('no_description')} />
            <ModalField label={t('label_max_capacity')} value={capacityText(details)} />
            <ModalField label={t('label_booking_type')} value={t(bookingTypeLabelKey(details.booking_type))} />
            <ModalField label={t('label_sharing_type')} value={t(sharingTypeLabelKey(details.sharing_type))} />
            {details.status && <ModalField label={t('label_status')} value={tStatus(details.status)} />}
            {/* #2951 §8: the persistent slug is read-only and shown here only — never on the card or in Edit. */}
            <ModalField label={t('details_slug')} value={details.slug || dash} />
            <hr style={{ margin: '4px 0', borderColor: '#eee' }} />
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
              <ModalField label={t('audit_created_at')} value={when(details.created_at)} />
              <ModalField label={t('created_by')} value={details.created_by ?? dash} />
              <ModalField label={t('audit_updated_at')} value={when(details.modified_at)} />
              <ModalField label={t('modified_by')} value={details.modified_by ?? dash} />
            </div>
          </div>
        )}
      </CrudModal>

      <ConfirmDialog
        open={deleting !== null}
        message={(<div><p style={{ margin: '0 0 8px', fontWeight: 600 }}>{t('confirm_delete_title')}</p><p style={{ margin: 0 }}>{t('confirm_delete_body')}</p></div>) as any}
        confirmLabel={t('confirm_delete')}
        cancelLabel={t('cancel')}
        onConfirm={handleDelete}
        onCancel={() => setDeleting(null)}
      />

      <ConfirmDialog
        open={inUse !== null}
        message={(<div>
          <p style={{ margin: '0 0 8px', fontWeight: 600 }}>{t('delete_blocked_title')}</p>
          <ul style={{ margin: '0 0 8px', paddingLeft: 18 }}>
            <li>{t('delete_blocked_activities', { count: inUse?.activities ?? 0 })}</li>
            <li>{t('delete_blocked_calendar_events', { count: inUse?.calendar_events ?? 0 })}</li>
            <li>{t('delete_blocked_product_snapshots', { count: inUse?.product_snapshots ?? 0 })}</li>
          </ul>
          <p style={{ margin: 0 }}>{t('delete_blocked_hint')}</p>
        </div>) as any}
        confirmLabel={t('close')}
        cancelLabel={t('close')}
        onConfirm={() => setInUse(null)}
        onCancel={() => setInUse(null)}
      />
    </div>
  );
}

function DetailRow({ label, value, globe, globeLabel, role }: { label: string; value: string; globe?: () => void; globeLabel?: string; role?: 'name' | 'description' }) {
  return (
    <div style={{ display: 'flex', gap: 8, padding: '3px 0', fontSize: 13, alignItems: 'center' }}>
      <span style={{ width: 160, flexShrink: 0, color: mutedTextColor }}>{label}</span>
      <span style={{ color: bodyTextColor, ...(role === 'name' ? itemNameTextStyle : role === 'description' ? itemDescriptionTextStyle : {}), flex: 1, whiteSpace: 'pre-wrap' }}>{value}</span>
      {globe && <GlobeButton label={globeLabel ?? ''} onClick={globe} />}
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
