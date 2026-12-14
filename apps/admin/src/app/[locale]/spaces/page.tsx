'use client';

import { useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { useLocale } from 'next-intl';
import { useApiClient } from '@/lib/apiClient';
import { formatGymDate, formatGymDateTime } from '@/lib/gymFormat';
import { useGymFormatSettings } from '@/lib/useGymFormatSettings';
import { useGym } from '@/context/GymContext';
import { useModuleAccess } from '@/lib/useModuleAccess';
import { useToast } from '@/components/Toast';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { ContextMenu, ContextMenuItem } from '@/components/ContextMenu';
import {
  LIST_GRID_ROW_CLASS, LIST_MIN_WIDTH_CLASS, type ListGridColumn,
  listCellClasses, listScrollerClass,
} from '@/components/listChrome';
import { CrudModal } from '@/components/CrudModal';
import { ViewAuditLogButton } from '@/components/ViewAuditLogButton';
import { StatusBadge } from '@/components/StatusBadge';
import { StatusFilter } from '@/components/StatusFilter';
import { StatusToggle } from '@/components/StatusToggle';
import { FilterBar, FilterField, filterControlStyle } from '@/components/FilterBar';
import { sortableHeaderBandStyle } from '@/components/SortableHeader';
import { btnSmall, cardSurfaceStyle, primaryBtnSmall, primaryBtnStyle, readOnlyStyle } from '@/components/ui';
import { formCheckboxLabelStyle, formControlStyle, inlineActionsRowStyle } from '@/components/formChrome';
import { spaceCapacityFormValues, spaceCapacityLabel, spaceCapacityPayload } from './spaceCapacity';
import { MemberAvatar } from '@/components/MemberAvatar';
import { MemberImageField } from '@/components/MemberImageField';
import { CardGrid, CardSquareImage } from '@/components/CardGrid';
import { ExerciseViewToggle, useExerciseViewMode } from '@/components/exercises/ExerciseViewToggle';
import { MultilingualTextControl } from '@/components/MultilingualTextControl';
import {
  localizedText, profileEditLocale, profileFallbackText, rowTextValues, textValues, toMultilingualTexts,
  toTranslationsPayload, withBaseFromLocale,
  type MultilingualField, type MultilingualTexts, type TextTranslations,
} from '@/lib/multilingualText';

// #801: a Space has no ACTIVITIES section. The Space form used to carry a
// checkbox list writing `PUT /spaces/:id/activity-types`; both the section and
// that route are gone (migration 197 dropped the join table). Which Space an
// activity runs in is configured on the **Activity Type** — its own
// `default_space_id`, edited on the Activity Types page — and this page must not
// grow a second, Space-side copy of that relation.

// ─── Types ────────────────────────────────────────────────────────────────────

interface Space {
  id: number;
  gym_id: string;
  name: string;
  description: string | null;
  /** #4395: the other languages' Name and Description; `name`/`description` are the base (English) text. */
  translations?: TextTranslations | null;
  /** #4395: the API's Name / Description in the request's language (profile, English, then the first other alphabetically). */
  display_name?: string | null;
  display_description?: string | null;
  /** #3737: null = Unlimited. */
  capacity: number | null;
  status: 'active' | 'inactive' | 'under_maintenance' | 'deleted';
  center_id: number | null;
  center_name: string | null;
  notes: string | null;
  opening_time: string | null;
  closing_time: string | null;
  /** #2260: the 1080 x 1080 master and 256 x 256 thumbnail WebP; null = no image. */
  image_url?: string | null;
  image_thumbnail_url?: string | null;
  created_at: string;
  created_by: string | null;
  modified_at: string | null;
  modified_by: string | null;
  deleted_at: string | null;
  deleted_by: string | null;
}

interface Center { id: number; name: string }

const STATUSES = ['active', 'inactive', 'under_maintenance'] as const;

const emptyEditForm = {
  texts: toMultilingualTexts('', '', null) as MultilingualTexts,
  capacity: '',
  unlimited: false,
  status: 'active' as Space['status'],
  center_id: '',
  notes: '',
  opening_time: '',
  closing_time: '',
};

type EditForm = typeof emptyEditForm;

type InlineNew = {
  texts: MultilingualTexts;
  capacity: string;
  unlimited: boolean;
  center_id: string;
  saving: boolean;
  error: string | null;
};

// ─── Page ─────────────────────────────────────────────────────────────────────

// ─── List columns ─────────────────────────────────────────────────────────────

/**
 * #1011 stage 3 — the row and the header band are laid out from one declaration
 * rather than restating widths at each other (#637's shape). The header folded
 * the chevron and the `⋮` into one 68px cell while the row rendered two.
 *
 * `mobile` says what each column is on a phone. The Space's name is the row's
 * identity and its status is the one state worth seeing without tapping; the
 * capacity, the author and the date are read in the expanded card.
 */
interface ListColumn extends ListGridColumn {
  /** Header label, a key in the `spaces` namespace. Absent = no title. */
  labelKey?: string;
  /** Fixed track width in px — also the minimum for a flexible column. */
  width: number;
  /** Set on a flexible column: it becomes minmax(width, growfr). */
  grow?: number;
  /** A numeric column centres its title over its values. */
  align?: 'center';
}

const LIST_COLUMNS: ListColumn[] = [
  { key: 'name', labelKey: 'col_name', width: 140, grow: 2, mobile: 'name' },
  { key: 'description', labelKey: 'col_description', width: 160, grow: 3, mobile: 'secondary' },
  { key: 'capacity', labelKey: 'col_capacity', width: 70, align: 'center', mobile: 'secondary' },
  { key: 'status', labelKey: 'col_status', width: 90, mobile: 'keep' },
  { key: 'created_by', labelKey: 'col_created_by', width: 100, mobile: 'secondary' },
  { key: 'created', labelKey: 'col_created', width: 90, mobile: 'secondary' },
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

export default function SpacesPage() {
  const t = useTranslations('spaces');
  const gymFmt = useGymFormatSettings();
  const tStatus = useTranslations('status');
  const locale = useLocale();
  // #4395: Name and Description show the staff member's language (else English,
  // else the first language with text); the forms edit that language and the
  // globe opens every language.
  const textLocale = profileEditLocale(locale);
  const spaceName = (row: Pick<Space, 'name' | 'description' | 'translations' | 'display_name'>) =>
    row.display_name || localizedText(rowTextValues(row, 'name'), locale) || row.name;
  const spaceDescription = (row: Pick<Space, 'name' | 'description' | 'translations' | 'display_description'>) =>
    row.display_description !== undefined ? row.display_description || null
      : localizedText(rowTextValues(row, 'description'), locale) || null;
  const textLabels = (field: MultilingualField) => {
    const name = t(field === 'name' ? 'label_name' : 'label_description');
    return {
      field: name, open: t('translations_open', { field: name }), title: t('translations_title', { field: name }),
      save: t('translations_save'), cancel: t('translations_cancel'), close: t('translations_close'),
    };
  };
  const fallbackFor = (texts: MultilingualTexts, field: MultilingualField) =>
    profileFallbackText(textValues(texts, field), textLocale);
  const router = useRouter();
  const { apiFetch } = useApiClient();
  const { activeGymId, activeGym, loading: gymLoading, isSuperadmin } = useGym();
  const { toast } = useToast();

  const isAdmin = isSuperadmin || activeGym?.role === 'admin';
  const { canRead, canWrite, readOnlyTitle } = useModuleAccess('ORGANIZATION');

  const [view, setView] = useExerciseViewMode();
  const [spaces, setSpaces] = useState<Space[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [centerFilter, setCenterFilter] = useState('');
  const [centers, setCenters] = useState<Center[]>([]);
  const [centersError, setCentersError] = useState(false);

  // Accordion: which rows are expanded (read-only view)
  const [expanded, setExpanded] = useState<Set<number>>(new Set());

  // Inline edit
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editForm, setEditForm] = useState<EditForm>(emptyEditForm);
  const [editSaving, setEditSaving] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  const [statusSavingId, setStatusSavingId] = useState<number | null>(null);

  // Inline new space
  const [inlineNew, setInlineNew] = useState<InlineNew | null>(null);
  const newNameRef = useRef<HTMLInputElement>(null);

  // Details modal
  const [details, setDetails] = useState<Space | null>(null);

  // Delete confirm
  const [deleting, setDeleting] = useState<Space | null>(null);

  useEffect(() => {
    if (gymLoading) return;
    if (!canRead) { router.replace(`/${locale}`); return; }
    loadCenters();
  }, [gymLoading, canRead]);

  useEffect(() => { if (!gymLoading && canRead) load(); }, [activeGymId, gymLoading, statusFilter, centerFilter]);

  async function load() {
    if (!activeGymId) { setLoading(false); return; }
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (statusFilter) params.set('status', statusFilter);
      if (centerFilter) params.set('center_id', centerFilter);
      const qs = params.toString();
      setSpaces(await apiFetch<Space[]>(`/spaces${qs ? `?${qs}` : ''}`));
    } catch (err: any) {
      toast(err.message ?? t('error_generic'));
    } finally {
      setLoading(false);
    }
  }

  async function loadCenters() {
    try {
      setCenters(await apiFetch<Center[]>('/centers'));
      setCentersError(false);
    } catch {
      setCentersError(true);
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
    const defaultCenterId = centers.length === 1 ? String(centers[0].id) : '';
    setInlineNew({ texts: toMultilingualTexts('', '', null), capacity: '', unlimited: false, center_id: defaultCenterId, saving: false, error: null });
    setTimeout(() => newNameRef.current?.focus(), 50);
  }

  function cancelInlineNew() {
    setInlineNew(null);
  }

  async function saveInlineNew() {
    if (!inlineNew || !activeGymId) return;
    // #4395: the base text is required and every language's fallback, so a
    // create typed in another language fills it from that language's text.
    const texts = withBaseFromLocale(inlineNew.texts, textLocale);
    if (!texts.name.trim()) {
      setInlineNew({ ...inlineNew, error: t('error_required') });
      return;
    }
    const cap = spaceCapacityPayload(inlineNew.unlimited, inlineNew.capacity);
    if (cap === 'invalid') {
      setInlineNew({ ...inlineNew, error: t('error_capacity') });
      return;
    }
    if (centers.length > 1 && !inlineNew.center_id) {
      setInlineNew({ ...inlineNew, error: t('error_center_required') });
      return;
    }
    setInlineNew({ ...inlineNew, saving: true, error: null });
    try {
      await apiFetch<Space>('/spaces', {
        method: 'POST',
        body: JSON.stringify({
          name: texts.name.trim(),
          description: texts.description.trim() || null,
          translations: toTranslationsPayload(texts.tr),
          capacity: cap,
          ...(inlineNew.center_id ? { center_id: parseInt(inlineNew.center_id, 10) } : {}),
        }),
      });
      setInlineNew(null);
      load();
    } catch (err: any) {
      setInlineNew({ ...inlineNew, saving: false, error: err.message ?? t('error_generic') });
    }
  }

  // ─── Edit ────────────────────────────────────────────────────────────────────

  function openEdit(space: Space) {
    setEditingId(space.id);
    setEditForm({
      texts: toMultilingualTexts(space.name, space.description, space.translations),
      ...spaceCapacityFormValues(space.capacity),
      status: space.status,
      center_id: space.center_id ? String(space.center_id) : '',
      notes: space.notes ?? '',
      opening_time: space.opening_time ?? '',
      closing_time: space.closing_time ?? '',
    });
    setEditError(null);
    setExpanded((prev) => new Set([...prev, space.id]));
  }

  function cancelEdit() {
    setEditingId(null);
    setEditError(null);
  }

  async function handleSave(space: Space) {
    if (!editForm.texts.name.trim()) { setEditError(t('error_required')); return; }
    const cap = spaceCapacityPayload(editForm.unlimited, editForm.capacity);
    if (cap === 'invalid') { setEditError(t('error_capacity')); return; }
    setEditSaving(true); setEditError(null);
    try {
      await apiFetch(`/spaces/${space.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          name: editForm.texts.name.trim(),
          description: editForm.texts.description.trim() || null,
          translations: toTranslationsPayload(editForm.texts.tr),
          capacity: cap,
          status: editForm.status,
          center_id: editForm.center_id ? parseInt(editForm.center_id, 10) : null,
          notes: editForm.notes.trim() || null,
          opening_time: editForm.opening_time || null,
          closing_time: editForm.closing_time || null,
        }),
      });
      setEditingId(null);
      load();
    } catch (err: any) {
      setEditError(err.message ?? t('error_generic'));
    } finally {
      setEditSaving(false);
    }
  }

  // ─── Status toggle (#4257) ───────────────────────────────────────────────────
  // The expanded card's one Status control, in its top-right corner, in place of
  // the General section's Status dropdown (the Plans/Activities pattern, #4016,
  // #4063). In Edit mode it sets the draft the card's Save sends; on the
  // read-only card it persists at once through the existing `PUT /spaces/:id`
  // with a status-only body, so every rule that PUT applies is unchanged.
  async function handleStatusChange(space: Space, next: Space['status']) {
    if (editingId === space.id) { setEditForm((f) => ({ ...f, status: next })); return; }
    setStatusSavingId(space.id);
    try {
      await apiFetch(`/spaces/${space.id}`, { method: 'PUT', body: JSON.stringify({ status: next }) });
      load();
    } catch (err: any) {
      toast(err.message ?? t('error_generic'));
    } finally {
      setStatusSavingId(null);
    }
  }

  function renderStatusToggle(space: Space) {
    const isEditing = editingId === space.id;
    return (
      <div style={{ display: 'flex', justifyContent: 'flex-end', margin: '12px 0 4px' }}>
        <StatusToggle
          tone="theme"
          ariaLabel={t('label_status')}
          options={STATUSES.map((s) => ({ value: s, label: tStatus(s) }))}
          value={isEditing ? editForm.status : space.status}
          onChange={(next) => handleStatusChange(space, next as Space['status'])}
          disabled={!canWrite || statusSavingId === space.id || (isEditing && editSaving)}
          title={!canWrite ? readOnlyTitle : undefined}
        />
      </div>
    );
  }

  // ─── Duplicate ───────────────────────────────────────────────────────────────

  async function handleDuplicate(space: Space) {
    try {
      await apiFetch(`/spaces/${space.id}/duplicate`, { method: 'POST' });
      load();
    } catch (err: any) {
      toast(err.message ?? t('error_generic'));
    }
  }

  // ─── Delete ──────────────────────────────────────────────────────────────────

  async function handleDelete() {
    if (!deleting) return;
    try {
      await apiFetch(`/spaces/${deleting.id}`, { method: 'DELETE' });
      setDeleting(null);
      if (editingId === deleting.id) setEditingId(null);
      setExpanded((prev) => { const next = new Set(prev); next.delete(deleting.id); return next; });
      load();
    } catch (err: any) {
      setDeleting(null);
      toast(err.message ?? t('error_generic'));
    }
  }

  // ─── Render helpers ──────────────────────────────────────────────────────────

  function fmtDate(iso: string) {
    return formatGymDate(iso, gymFmt);
  }

  function renderInlineNewRow() {
    if (!inlineNew) return null;
    const hasNoCenters = !centersError && centers.length === 0;
    const isMultiCenter = centers.length > 1;
    const saveBlocked = hasNoCenters || centersError;

    return (
      <div style={cardStyle}>
        <div style={{ padding: '16px 20px' }}>
          <div style={{ display: 'grid', gridTemplateColumns: isMultiCenter ? '1fr 1fr 120px 1fr' : '1fr 1fr 120px', gap: 12, marginBottom: 12 }}>
            <div>
              <label style={inlineLabelStyle}>{t('label_name')} *</label>
              <MultilingualTextControl
                id="space-new-name" field="name" texts={inlineNew.texts} textLocale={textLocale}
                onChange={(texts) => setInlineNew({ ...inlineNew, texts })}
                labels={textLabels('name')} inputRef={newNameRef}
                placeholder={fallbackFor(inlineNew.texts, 'name') ?? t('placeholder_name')}
                inputStyle={inlineInputStyle}
              />
            </div>
            <div>
              <label style={inlineLabelStyle}>{t('label_description')}</label>
              <MultilingualTextControl
                id="space-new-description" field="description" texts={inlineNew.texts} textLocale={textLocale}
                onChange={(texts) => setInlineNew({ ...inlineNew, texts })}
                labels={textLabels('description')} rows={1}
                placeholder={fallbackFor(inlineNew.texts, 'description')}
                inputStyle={inlineInputStyle}
              />
            </div>
            <div>
              <label style={inlineLabelStyle}>{t('label_capacity')} *</label>
              <input
                type="number" min="1" step="1"
                value={inlineNew.unlimited ? '' : inlineNew.capacity}
                disabled={inlineNew.unlimited}
                aria-label={t('label_capacity')}
                onChange={(e) => setInlineNew({ ...inlineNew, capacity: e.target.value })}
                style={inlineInputStyle}
              />
              <label style={{ ...formCheckboxLabelStyle, marginTop: 6 }}>
                <input
                  type="checkbox"
                  checked={inlineNew.unlimited}
                  onChange={(e) => setInlineNew({ ...inlineNew, unlimited: e.target.checked })}
                />
                {t('capacity_unlimited')}
              </label>
            </div>
            {isMultiCenter && (
              <div>
                <label style={inlineLabelStyle}>{t('label_center')} *</label>
                <select
                  value={inlineNew.center_id}
                  onChange={(e) => setInlineNew({ ...inlineNew, center_id: e.target.value })}
                  style={inlineSelectStyle}
                >
                  <option value="">{t('placeholder_center')}</option>
                  {centers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
              </div>
            )}
          </div>
          {centersError && <p style={errorStyle}>{t('error_centers_load')}</p>}
          {hasNoCenters && <p style={errorStyle}>{t('no_centers_available')}</p>}
          {inlineNew.error && <p style={errorStyle}>{inlineNew.error}</p>}
          <div style={inlineActionsRowStyle}>
            <button onClick={cancelInlineNew} style={btnSmall('#888')}>{t('cancel')}</button>
            <button onClick={saveInlineNew} disabled={inlineNew.saving || saveBlocked} style={primaryBtnSmall()}>
              {inlineNew.saving ? t('saving') : t('save_changes')}
            </button>
          </div>
        </div>
      </div>
    );
  }

  /** The image routes answer the whole row: take the image fields into the list's row. */
  function applyImageChange(next: unknown) {
    const row = next as Partial<Space> & { id: number };
    setSpaces((rows) => rows.map((r) => (r.id === row.id
      ? { ...r, image_url: row.image_url ?? null, image_thumbnail_url: row.image_thumbnail_url ?? null, modified_at: row.modified_at ?? r.modified_at }
      : r)));
  }

  function renderSpaceRow(space: Space) {
    const isExpanded = expanded.has(space.id);
    const isEditing = editingId === space.id;

    const name = spaceName(space);
    const description = spaceDescription(space);
    const descText = description
      ? description.length > 70 ? description.slice(0, 70) + '…' : description
      : '—';

    const menuItems: ContextMenuItem[] = [
      { kind: 'details' as const, label: t('details'), onClick: () => setDetails(space) },
      { kind: 'edit' as const, label: t('edit'), onClick: () => openEdit(space), disabled: !canWrite, title: readOnlyTitle },
      { label: t('duplicate'), onClick: () => handleDuplicate(space), disabled: !canWrite, title: readOnlyTitle },
      { kind: 'delete' as const, label: t('delete'), onClick: () => setDeleting(space), danger: true, disabled: !canWrite, title: readOnlyTitle },
    ];

    return (
      <div key={space.id} style={cardStyle}>
        {view === 'cards' ? (
          <div style={{ display: 'flex', flexDirection: 'column' }}>
            {space.image_url && (
              <CardSquareImage src={space.image_url} alt={name} version={space.modified_at} placeholder={null} />
            )}
            <div
              style={{ padding: '12px 16px', display: 'flex', flexDirection: 'column', gap: 8, cursor: isEditing ? 'default' : 'pointer' }}
              onClick={() => { if (!isEditing) toggleExpand(space.id); }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <div style={{ flex: 1, minWidth: 0, fontWeight: 600, fontSize: 16, overflowWrap: 'anywhere' }}>{name}</div>
                <div onClick={(e) => e.stopPropagation()}>
                  <ContextMenu items={menuItems} ariaLabel={`Actions for ${name}`} />
                </div>
              </div>
              {space.center_name && <div style={{ fontSize: 13, color: '#888' }}>{space.center_name}</div>}
              <div style={{ fontSize: 13, color: '#666' }}>{t('label_capacity')}: {spaceCapacityLabel(space.capacity, t('capacity_unlimited'))}</div>
              <div style={{ fontSize: 12.5, color: '#888' }}>{space.created_by ?? '—'} · {fmtDate(space.created_at)}</div>
              <div><StatusBadge status={space.status} label={tStatus(space.status)} /></div>
            </div>
          </div>
        ) : (
        /* Collapsed row */
        <div className={LIST_GRID_ROW_CLASS} style={rowStyle} onClick={() => toggleExpand(space.id)}>
          <div className={CELL_CLASS.name} title={name} style={{ minWidth: 0, display: 'flex', alignItems: 'center', gap: 10 }}>
            {/* No image → no thumbnail at all, not an empty placeholder (#2260). */}
            {(space.image_thumbnail_url ?? space.image_url) && (
              <MemberAvatar name={name} imageUrl={space.image_thumbnail_url ?? space.image_url ?? null} stamp={space.modified_at} size={36} />
            )}
            <span style={{ fontWeight: 600, fontSize: 15, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{name}</span>
          </div>
          <div className={CELL_CLASS.description} style={{ fontSize: 13, color: '#666', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {descText}
          </div>
          <div className={CELL_CLASS.capacity} style={{ textAlign: 'center', fontSize: 14 }}>
            {spaceCapacityLabel(space.capacity, t('capacity_unlimited'))}
          </div>
          <div className={CELL_CLASS.status}>
            <StatusBadge status={space.status} label={tStatus(space.status)} />
          </div>
          <div className={CELL_CLASS.created_by} style={{ fontSize: 13, color: '#888', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {space.created_by ?? '—'}
          </div>
          <div className={CELL_CLASS.created} style={{ fontSize: 13, color: '#888' }}>
            {fmtDate(space.created_at)}
          </div>
          <span className={CELL_CLASS.expand} style={{ fontSize: 14, color: '#aaa', transform: isExpanded ? 'rotate(180deg)' : 'none', transition: 'transform 0.15s' }}>▾</span>
          <div className={CELL_CLASS.actions} onClick={(e) => e.stopPropagation()}>
            <ContextMenu items={menuItems} ariaLabel={`Actions for ${name}`} />
          </div>
        </div>
        )}

        {/* Inline edit form */}
        {isEditing && (
          <div style={{ padding: '16px 20px', borderTop: '1px solid var(--gd-card-border, #eee)' }}>
            {renderStatusToggle(space)}
            {/* General */}
            <SectionHeader title={t('section_general')} />
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
              <div>
                <label style={inlineLabelStyle}>{t('label_name')} *</label>
                <MultilingualTextControl
                  id={`space-${space.id}-name`} field="name" texts={editForm.texts} textLocale={textLocale}
                  onChange={(texts) => setEditForm({ ...editForm, texts })}
                  labels={textLabels('name')} autoFocus
                  placeholder={fallbackFor(editForm.texts, 'name')}
                  inputStyle={inlineInputStyle}
                />
              </div>
              <div>
                <label style={inlineLabelStyle}>{t('label_capacity')} *</label>
                <input
                  type="number" min="1" step="1"
                  value={editForm.unlimited ? '' : editForm.capacity}
                  disabled={editForm.unlimited}
                  aria-label={t('label_capacity')}
                  onChange={(e) => setEditForm({ ...editForm, capacity: e.target.value })}
                  style={inlineInputStyle}
                />
                <label style={{ ...formCheckboxLabelStyle, marginTop: 6 }}>
                  <input
                    type="checkbox"
                    checked={editForm.unlimited}
                    onChange={(e) => setEditForm({ ...editForm, unlimited: e.target.checked })}
                  />
                  {t('capacity_unlimited')}
                </label>
              </div>
              <div style={{ gridColumn: '1 / -1' }}>
                <label style={inlineLabelStyle}>{t('label_description')}</label>
                <MultilingualTextControl
                  id={`space-${space.id}-description`} field="description" texts={editForm.texts} textLocale={textLocale}
                  onChange={(texts) => setEditForm({ ...editForm, texts })}
                  labels={textLabels('description')} rows={2}
                  placeholder={fallbackFor(editForm.texts, 'description')}
                  inputStyle={inlineInputStyle}
                />
              </div>
              <div>
                <label style={inlineLabelStyle}>{t('label_center')}</label>
                <select
                  value={editForm.center_id}
                  onChange={(e) => setEditForm({ ...editForm, center_id: e.target.value })}
                  style={inlineSelectStyle}
                >
                  <option value="">—</option>
                  {centers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
              </div>
            </div>

            {/* Availability */}
            <SectionHeader title={t('section_availability')} />
            <p style={{ margin: '0 0 10px', fontSize: 13, color: '#888', fontStyle: 'italic' }}>{t('availability_hint')}</p>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
              <div>
                <label style={inlineLabelStyle}>{t('label_opening_time')}</label>
                <input
                  type="time"
                  value={editForm.opening_time}
                  onChange={(e) => setEditForm({ ...editForm, opening_time: e.target.value })}
                  style={inlineInputStyle}
                />
              </div>
              <div>
                <label style={inlineLabelStyle}>{t('label_closing_time')}</label>
                <input
                  type="time"
                  value={editForm.closing_time}
                  onChange={(e) => setEditForm({ ...editForm, closing_time: e.target.value })}
                  style={inlineInputStyle}
                />
              </div>
            </div>

            {/* Notes */}
            <SectionHeader title={t('section_notes')} />
            <textarea
              value={editForm.notes}
              onChange={(e) => setEditForm({ ...editForm, notes: e.target.value })}
              rows={3}
              placeholder={t('notes_placeholder')}
              style={{ ...inlineInputStyle, resize: 'vertical', width: '100%', boxSizing: 'border-box' }}
            />

            <SectionHeader title={t('section_media')} />
            <MemberImageField
              target={{
                kind: 'immediate',
                memberId: space.id,
                basePath: '/spaces',
                imageUrl: space.image_url ?? null,
                stamp: space.modified_at,
                onChanged: applyImageChange,
              }}
              disabled={!canWrite}
              disabledTitle={readOnlyTitle}
              label={(key) => t(key as any)}
            />

            {editError && <p style={errorStyle}>{editError}</p>}
            <div style={{ ...inlineActionsRowStyle, marginTop: 16 }}>
              <button onClick={cancelEdit} style={btnSmall('#888')}>{t('cancel')}</button>
              <button onClick={() => handleSave(space)} disabled={editSaving} style={primaryBtnSmall()}>
                {editSaving ? t('saving') : t('save_changes')}
              </button>
            </div>
          </div>
        )}

        {/* Read-only expanded sections */}
        {isExpanded && !isEditing && (
          <div style={{ padding: '0 20px 16px', borderTop: '1px solid var(--gd-card-border, #eee)' }}>
            {renderStatusToggle(space)}
            <SectionHeader title={t('section_general')} themed />
            <DetailRow label={t('label_description')} value={spaceDescription(space) ?? '—'} />
            <DetailRow label={t('label_center')} value={space.center_name ?? '—'} />
            <DetailRow label={t('label_capacity')} value={spaceCapacityLabel(space.capacity, t('capacity_unlimited'))} />

            <SectionHeader title={t('section_availability')} themed />
            <DetailRow label={t('label_opening_time')} value={space.opening_time ?? '—'} />
            <DetailRow label={t('label_closing_time')} value={space.closing_time ?? '—'} />

            <SectionHeader title={t('section_notes')} themed />
            <p style={{ margin: '4px 0 0', fontSize: 13, color: space.notes ? READ_ONLY_VALUE_COLOR : READ_ONLY_EMPTY_COLOR, whiteSpace: 'pre-wrap' }}>
              {space.notes ?? '—'}
            </p>
          </div>
        )}
      </div>
    );
  }

  if (gymLoading || !canRead) return null;

  const visibleSpaces = spaces.filter((s) => {
    if (!search) return true;
    const q = search.toLowerCase();
    // #4395: a Space is found by its name or description in any language.
    const texts = [s.name, s.description, ...Object.values(s.translations ?? {}).flatMap((v) => [v?.name, v?.description])];
    return [...texts, s.center_name].some((x) => (x ?? '').toLowerCase().includes(q));
  });

  return (
    <div>
      {/* Header */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 24, flexWrap: 'wrap', gap: 10 }}>
        <h1 style={{ margin: 0 }}>{t('title')}</h1>
        <button onClick={openInlineNew} title={readOnlyTitle} style={readOnlyStyle(primaryBtnStyle(), !canWrite)} disabled={!canWrite || inlineNew !== null}>{t('add')}</button>
      </div>

      {/* #3932: the Nutrition Plan Templates filter bar — the same three
          filters, labelled, with the Cards | List toggle on the right (#2260). */}
      <FilterBar>
        <FilterField label={t('filter_search')} htmlFor="spaces-search">
          <input
            id="spaces-search"
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={t('search_placeholder')}
            style={{ ...filterControlStyle, minWidth: 220 }}
          />
        </FilterField>
        <FilterField label={t('col_center')} htmlFor="spaces-center">
          <select id="spaces-center" value={centerFilter} onChange={(e) => setCenterFilter(e.target.value)} style={filterControlStyle}>
            <option value="">{t('filter_center')}</option>
            {centers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </FilterField>
        <FilterField label={t('label_status')} htmlFor="spaces-status">
          <StatusFilter
            id="spaces-status"
            value={statusFilter}
            onChange={setStatusFilter}
            options={STATUSES.map((s) => ({ value: s, label: tStatus(s) }))}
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
      ) : visibleSpaces.length === 0 && !inlineNew ? (
        <>
          {renderInlineNewRow()}
          <p style={{ color: '#888' }}>{t('empty')}</p>
        </>
      ) : view === 'cards' ? (
        <>
          {renderInlineNewRow()}
          <CardGrid>{visibleSpaces.map(renderSpaceRow)}</CardGrid>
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

            {/* Inline new row */}
            {renderInlineNewRow()}

            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {visibleSpaces.map(renderSpaceRow)}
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
        extraFooter={<ViewAuditLogButton entityType="space" entityId={details?.id} onNavigate={() => setDetails(null)} />}
        onCancel={() => setDetails(null)}
        onSave={() => setDetails(null)}
      >
        {details && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div style={detailSectionLabelStyle}>{t('section_general')}</div>
            <div>
              <span style={detailLabelStyle}>{t('details_name')}</span>
              <p style={{ margin: '2px 0 0', fontSize: 15, fontWeight: 500 }}>{spaceName(details)}</p>
            </div>
            <div>
              <span style={detailLabelStyle}>{t('details_description')}</span>
              <p style={{ margin: '2px 0 0', fontSize: 14, whiteSpace: 'pre-wrap' }}>{spaceDescription(details) ?? '—'}</p>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
              <div>
                <span style={detailLabelStyle}>{t('label_capacity')}</span>
                <p style={{ margin: '2px 0 0', fontSize: 14 }}>{spaceCapacityLabel(details.capacity, t('capacity_unlimited'))}</p>
              </div>
              <div>
                <span style={detailLabelStyle}>{t('label_status')}</span>
                <div style={{ marginTop: 4 }}>
                  <StatusBadge status={details.status} label={tStatus(details.status)} />
                </div>
              </div>
            </div>

            <hr style={{ margin: '4px 0', borderColor: '#eee' }} />
            <div style={detailSectionLabelStyle}>{t('section_availability')}</div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
              <div>
                <span style={detailLabelStyle}>{t('label_opening_time')}</span>
                <p style={{ margin: '2px 0 0', fontSize: 14 }}>{details.opening_time ?? '—'}</p>
              </div>
              <div>
                <span style={detailLabelStyle}>{t('label_closing_time')}</span>
                <p style={{ margin: '2px 0 0', fontSize: 14 }}>{details.closing_time ?? '—'}</p>
              </div>
            </div>

            <hr style={{ margin: '4px 0', borderColor: '#eee' }} />
            <div style={detailSectionLabelStyle}>{t('section_notes')}</div>
            <p style={{ margin: '2px 0 0', fontSize: 14, whiteSpace: 'pre-wrap', color: details.notes ? '#333' : '#aaa' }}>
              {details.notes ?? '—'}
            </p>

            <hr style={{ margin: '4px 0', borderColor: '#eee' }} />
            <div style={detailSectionLabelStyle}>Audit</div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
              <div>
                <span style={detailLabelStyle}>{t('details_created_at')}</span>
                <p style={{ margin: '2px 0 0', fontSize: 14 }}>{formatGymDateTime(details.created_at, gymFmt)}</p>
              </div>
              <div>
                <span style={detailLabelStyle}>{t('details_created_by')}</span>
                <p style={{ margin: '2px 0 0', fontSize: 14 }}>{details.created_by ?? '—'}</p>
              </div>
              <div>
                <span style={detailLabelStyle}>{t('details_modified_at')}</span>
                <p style={{ margin: '2px 0 0', fontSize: 14 }}>{details.modified_at ? formatGymDateTime(details.modified_at, gymFmt) : '—'}</p>
              </div>
              <div>
                <span style={detailLabelStyle}>{t('details_modified_by')}</span>
                <p style={{ margin: '2px 0 0', fontSize: 14 }}>{details.modified_by ?? '—'}</p>
              </div>
              <div>
                <span style={detailLabelStyle}>{t('details_deleted_at')}</span>
                <p style={{ margin: '2px 0 0', fontSize: 14 }}>{details.deleted_at ? formatGymDateTime(details.deleted_at, gymFmt) : '—'}</p>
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

// #4298: the expanded read-only row reads its headings, labels, values and
// empty values in the Theme's own colours (Global Style → Text and Typography),
// each keeping its old grey as the fallback. The Edit form's headings are left
// as they were (`themed` is passed by the read-only half only).
const READ_ONLY_HEADING_COLOR = 'var(--gd-text-muted, #888)';
const READ_ONLY_LABEL_COLOR = 'var(--gd-text-muted, #666)';
const READ_ONLY_VALUE_COLOR = 'var(--gd-color-body, #333)';
const READ_ONLY_DETAIL_VALUE_COLOR = 'var(--gd-color-body, #111)';
const READ_ONLY_EMPTY_COLOR = 'var(--gd-text-muted, #aaa)';

function SectionHeader({ title, themed = false }: { title: string; themed?: boolean }) {
  return (
    <div style={{ borderBottom: '1px solid var(--gd-card-border, #eee)', margin: '16px 0 8px', paddingBottom: 4 }}>
      <span style={{ fontSize: 12, fontWeight: 600, color: themed ? READ_ONLY_HEADING_COLOR : '#888', textTransform: 'uppercase', letterSpacing: '0.05em' }}>{title}</span>
    </div>
  );
}

function DetailRow({ label, value }: { label: string; value: string }) {
  const empty = value === '—';
  return (
    <div style={{ display: 'flex', gap: 8, padding: '3px 0', fontSize: 13 }}>
      <span style={{ width: 160, flexShrink: 0, color: READ_ONLY_LABEL_COLOR }}>{label}</span>
      <span style={{ color: empty ? READ_ONLY_EMPTY_COLOR : READ_ONLY_DETAIL_VALUE_COLOR, flex: 1 }}>{value}</span>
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

const inlineLabelStyle: React.CSSProperties = {
  display: 'block', fontSize: 12.5, fontWeight: 600, color: '#555', marginBottom: 4,
};

// #4263: every text control of the Space form (create and edit) wears the one
// control box, so its background, text, border, border width and radius are
// Global Style → Inputs; the focus ring and the disabled background come from
// the app-wide FORM_CONTROL_THEME_CSS. The geometry is the one it already had.
const inlineInputStyle: React.CSSProperties = formControlStyle;

const inlineSelectStyle: React.CSSProperties = formControlStyle;

const detailLabelStyle: React.CSSProperties = {
  fontSize: 11, fontWeight: 600, color: '#888', textTransform: 'uppercase', letterSpacing: '0.04em',
};

const detailSectionLabelStyle: React.CSSProperties = {
  fontSize: 11, fontWeight: 700, color: '#888', textTransform: 'uppercase', letterSpacing: '0.06em',
};

const errorStyle: React.CSSProperties = {
  margin: '8px 0 0', fontSize: 13, color: '#c0392b',
};
