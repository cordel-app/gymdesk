'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useLocale } from 'next-intl';
import { useRouter } from 'next/navigation';
import { useApiClient } from '@/lib/apiClient';
import { useGym } from '@/context/GymContext';
import { useModuleAccess } from '@/lib/useModuleAccess';
import { useGymFormatSettings } from '@/lib/useGymFormatSettings';
import { formatGymDate, formatGymDateTime, type GymFormatSettings } from '@/lib/gymFormat';
import { useCenter } from '@/context/CenterContext';
import { useToast } from '@/components/Toast';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { ContextMenu, ContextMenuItem } from '@/components/ContextMenu';
import {
  LIST_GRID_ROW_CLASS, LIST_MIN_WIDTH_CLASS, type ListGridColumn,
  listCellClasses, listScrollerClass,
} from '@/components/listChrome';
import { StatusToggle } from '@/components/StatusToggle';
import { StatusBadge } from '@/components/StatusBadge';
import { StatusFilter } from '@/components/StatusFilter';
import { FilterBar, FilterField, filterControlStyle } from '@/components/FilterBar';
import { sortableHeaderBandStyle } from '@/components/SortableHeader';
import { CrudModal } from '@/components/CrudModal';
import { ViewAuditLogButton } from '@/components/ViewAuditLogButton';
import { btnSmall, btnStyle, cardSurfaceStyle, primaryBtnStyle, readOnlyStyle } from '@/components/ui';
import {
  CENTER_PROFILE_SECTIONS,
  CENTER_STATUSES,
  CenterEditFormValues,
  CenterProfile,
  CenterStatus,
  EMPTY_VALUE,
  centerDescriptionEditLocale,
  centerDescriptionIn,
  setCenterDescriptionIn,
  formatCenterField,
  formatCenterTheme,
  isCenterFormValid,
  toCenterEditFormValues,
  toCenterUpdatePayload,
} from './centerProfile';
import { inlineActionsRowStyle, inputControlColors } from '@/components/formChrome';
import { MemberAvatar } from '@/components/MemberAvatar';
import { MemberImageField, MemberImagePreview, memberImagePreviewSrc } from '@/components/MemberImageField';
import { FieldTranslationsModal, GlobeButton } from '@/components/exercises/FieldTranslationsModal';
import { localeLabel, NAMED_LOCALES } from '@/lib/localeLabels';
import { CenterImageModal } from './CenterImageModal';
import { CardGrid, CardSquareImage } from '@/components/CardGrid';
import { ExerciseViewToggle, useExerciseViewMode } from '@/components/exercises/ExerciseViewToggle';

/**
 * #800 — the Center row expands into a read-only view of the Center and
 * `⋮ → Edit` expands it into the inline form instead. There is no Edit Center
 * modal any more. The field set both halves render is declared once, in
 * `centerProfile.ts`.
 */
interface Center extends CenterProfile {
  id: number;
  /** #3342: the description in the request locale, else the base text. */
  display_description: string | null;
  code: string | null;
  theme_name: string | null;
  gym_theme_name: string | null;
  active_member_count: number;
  /** #2261: the 1080 x 1080 master and 256 x 256 thumbnail WebP; null = no image. */
  image_url: string | null;
  image_thumbnail_url: string | null;
  created_at: string;
  created_by: string | null;
  modified_at: string | null;
  modified_by: string | null;
  deleted_at: string | null;
  deleted_by: string | null;
}

interface Theme { id: string; name: string }

const inputStyle: React.CSSProperties = {
  ...inputControlColors,
  width: '100%', padding: '8px 10px', fontSize: 14, boxSizing: 'border-box',
};

const selectStyle: React.CSSProperties = { ...inputStyle, cursor: 'pointer' };

/** A thumbnail is a button that opens the image modal (#3342); it draws no chrome of its own. */
const thumbButtonStyle: React.CSSProperties = {
  background: 'transparent', border: 'none', padding: 0, cursor: 'zoom-in', flexShrink: 0, lineHeight: 0,
};

const subsectionLabelStyle: React.CSSProperties = {
  margin: '0 0 12px 0',
  fontSize: 11,
  fontWeight: 700,
  textTransform: 'uppercase',
  letterSpacing: '0.05em',
  color: '#aaa',
};

/** #3342: the description spans the whole row in both halves. */
const fullWidthCellStyle: React.CSSProperties = { gridColumn: '1 / -1' };

/** The base locale is the entity's own column; the others are its translations (#3342). */
const BASE_LOCALE = NAMED_LOCALES[0];

const fieldGridStyle: React.CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))',
  gap: 16,
};

function formatDate(s: GymFormatSettings, iso: string | null | undefined): string {
  if (!iso) return EMPTY_VALUE;
  return formatGymDateTime(iso, s);
}

function formatDateShort(s: GymFormatSettings, iso: string | null | undefined): string {
  if (!iso) return EMPTY_VALUE;
  return formatGymDate(iso, s);
}

// ─── List columns ─────────────────────────────────────────────────────────────

/**
 * #1011 stage 3 — the row and the header band are laid out from one declaration
 * rather than restating widths at each other (#637's shape). The header band
 * carried a hand-measured 44px left inset to clear the row's chevron; the
 * chevron is a column now, so the two share one inset by construction.
 *
 * `mobile` says what each column is on a phone. The Center's name is the row's
 * identity and its status is the one state worth seeing without tapping; the
 * description, the author and the date are read in the expanded profile.
 */
interface ListColumn extends ListGridColumn {
  /** Header label, a key in the `centers` namespace. Absent = no title. */
  labelKey?: string;
  /** Fixed track width in px — also the minimum for a flexible column. */
  width: number;
  /** Set on a flexible column: it becomes minmax(width, growfr). */
  grow?: number;
}

const LIST_COLUMNS: ListColumn[] = [
  // The chevron is the row's own affordance rather than a value, so it stays.
  { key: 'expand', width: 14, mobile: 'keep' },
  { key: 'name', labelKey: 'col_name', width: 140, grow: 2, mobile: 'name' },
  { key: 'description', labelKey: 'col_description', width: 120, grow: 2, mobile: 'secondary' },
  { key: 'created_by', labelKey: 'col_created_by', width: 120, grow: 2, mobile: 'secondary' },
  { key: 'created_at', labelKey: 'col_created_at', width: 110, mobile: 'secondary' },
  { key: 'status', labelKey: 'col_status', width: 90, mobile: 'keep' },
  { key: 'actions', width: 44, mobile: 'actions' },
];

/** The mobile class a column's header cell and its row cells share (#1011). */
const CELL_CLASS = listCellClasses(LIST_COLUMNS);

const LIST_COLUMN_GAP = 12;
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

const listRowStyle = (editing: boolean): React.CSSProperties => ({
  display: 'grid', gridTemplateColumns: LIST_GRID_COLUMNS,
  alignItems: 'center', padding: `12px ${ROW_PADDING_X}px`, gap: LIST_COLUMN_GAP,
  cursor: editing ? 'default' : 'pointer',
});

// #3932: the Nutrition Plan Templates header band — its type and hairline
// (`sortableHeaderBandStyle`) over this list's own grid geometry.
const colHeaderStyle: React.CSSProperties = {
  display: 'grid', gridTemplateColumns: LIST_GRID_COLUMNS,
  alignItems: 'center', gap: LIST_COLUMN_GAP, padding: `8px ${ROW_PADDING_X}px`,
  ...sortableHeaderBandStyle,
};

export default function CentersPage() {
  const t = useTranslations('centers');
  const tStatus = useTranslations('status');
  const tAll = useTranslations();
  const locale = useLocale();
  const gymFmt = useGymFormatSettings();
  const router = useRouter();
  const { apiFetch } = useApiClient();
  const { activeGymId, loading: gymLoading } = useGym();
  const { refreshCenters } = useCenter();
  const { toast } = useToast();

  const { canRead, canWrite, readOnlyTitle } = useModuleAccess('ORGANIZATION');

  const [view, setView] = useExerciseViewMode();
  const [centers, setCenters] = useState<Center[]>([]);
  const [loading, setLoading] = useState(true);
  const [statusFilter, setStatusFilter] = useState('');
  // #3932: the Name filter, debounced into the query the list reads.
  const [nameInput, setNameInput] = useState('');
  const [nameQuery, setNameQuery] = useState('');
  useEffect(() => {
    const id = setTimeout(() => setNameQuery(nameInput.trim()), 300);
    return () => clearTimeout(id);
  }, [nameInput]);
  const [themes, setThemes] = useState<Theme[]>([]);

  // #800: expanding a card and editing it are two separate interactions.
  // `expandedId` is the strictly read-only view; `editingId` is the inline
  // form, which is reachable only through ⋮ → Edit. Never both at once.
  const [expandedId, setExpandedId] = useState<number | null>(null);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [form, setForm] = useState<CenterEditFormValues | null>(null);
  const [saving, setSaving] = useState(false);
  const [statusSavingId, setStatusSavingId] = useState<number | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  // #3342: the description's translations modal (the form) and the thumbnail modal (the list).
  const [translationsOpen, setTranslationsOpen] = useState(false);
  const [imageCenter, setImageCenter] = useState<Center | null>(null);

  // Details / delete
  const [detailsCenter, setDetailsCenter] = useState<Center | null>(null);
  const [deleting, setDeleting] = useState<Center | null>(null);

  useEffect(() => {
    if (!gymLoading && !canRead) router.replace(`/${locale}`);
  }, [gymLoading, canRead]);

  async function load() {
    if (!activeGymId) { setLoading(false); return; }
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (statusFilter) params.set('status', statusFilter);
      if (nameQuery) params.set('q', nameQuery);
      const qs = params.toString();
      setCenters(await apiFetch<Center[]>(`/centers${qs ? `?${qs}` : ''}`));
    } catch (err: any) {
      setCenters([]);
      toast(err.message ?? t('error_generic'));
    } finally {
      setLoading(false);
    }
  }

  async function loadThemes() {
    try {
      setThemes(await apiFetch<Theme[]>('/system/themes'));
    } catch { /* non-fatal */ }
  }

  useEffect(() => {
    if (!gymLoading && canRead) { load(); loadThemes(); }
  }, [activeGymId, gymLoading, statusFilter, nameQuery]);

  async function handleAdd() {
    try {
      const row = await apiFetch<Center>('/centers', {
        method: 'POST',
        body: JSON.stringify({ name: t('new_center_name') }),
      });
      await load();
      refreshCenters();
      // The new Center is created empty; drop straight into its inline form.
      startEdit(row);
    } catch (err: any) {
      toast(err.message ?? t('error_generic'));
    }
  }

  /** #800: expanding a card only reads. It never seeds the form and never starts an edit. */
  function openExpand(center: Center) {
    if (expandedId === center.id) { setExpandedId(null); return; }
    setEditingId(null);
    setForm(null);
    setFormError(null);
    setExpandedId(center.id);
  }

  /** #800: ⋮ → Edit is the only way into the form, and it expands the row itself. */
  function startEdit(center: Center) {
    setExpandedId(null);
    setForm(toCenterEditFormValues(center));
    setEditingId(center.id);
    setFormError(null);
  }

  /** Cancel discards the draft without touching the API; the row keeps its persisted values. */
  function cancelEdit() {
    setEditingId(null);
    setForm(null);
    setFormError(null);
  }

  async function handleSaveEdit() {
    if (editingId === null || !form) return;
    if (!isCenterFormValid(form)) { setFormError(t('error_generic')); return; }
    setSaving(true);
    setFormError(null);
    try {
      await apiFetch(`/centers/${editingId}`, {
        method: 'PUT',
        body: JSON.stringify(toCenterUpdatePayload(form)),
      });
      setEditingId(null);
      setForm(null);
      load();
      refreshCenters();
    } catch (err: any) {
      // The form stays open with the user's input so the problem can be fixed.
      setFormError(err.message ?? t('error_generic'));
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete() {
    if (!deleting) return;
    try {
      await apiFetch(`/centers/${deleting.id}`, { method: 'DELETE' });
      if (expandedId === deleting.id) setExpandedId(null);
      if (editingId === deleting.id) cancelEdit();
      setDeleting(null);
      load();
      refreshCenters();
    } catch (err: any) {
      setDeleting(null);
      toast(err.message ?? t('error_generic'));
    }
  }

  /** The image routes answer the raw row: keep the list's joined columns, take the image fields. */
  function applyImageChange(next: unknown) {
    const row = next as Partial<Center> & { id: number };
    setCenters((rows) => rows.map((r) => (r.id === row.id
      ? { ...r, image_url: row.image_url ?? null, image_thumbnail_url: row.image_thumbnail_url ?? null, modified_at: row.modified_at ?? r.modified_at }
      : r)));
  }

  function themeLabel(center: Center): string {
    return formatCenterTheme(center, t('theme_inherited_suffix'));
  }

  function patchForm(patch: Partial<CenterEditFormValues>) {
    setForm((current) => (current ? { ...current, ...patch } : current));
  }

  // ─── Status toggle (#4257) ───────────────────────────────────────────────────
  // The expanded card's one Status control, in its top-right corner, in place of
  // the Settings section's Status dropdown (the Plans/Activities pattern, #4016,
  // #4063). In Edit mode it sets the draft the card's Save sends; on the
  // read-only card it persists at once through the existing `PUT /centers/:id`
  // with a status-only body, so every rule that PUT applies is unchanged.
  async function handleStatusChange(center: Center, next: CenterStatus) {
    if (editingId === center.id) { patchForm({ status: next }); return; }
    setStatusSavingId(center.id);
    try {
      await apiFetch(`/centers/${center.id}`, { method: 'PUT', body: JSON.stringify({ status: next }) });
      load();
      refreshCenters();
    } catch (err: any) {
      toast(err.message ?? t('error_generic'));
    } finally {
      setStatusSavingId(null);
    }
  }

  function renderStatusToggle(center: Center) {
    const isEditing = editingId === center.id;
    return (
      <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: 8 }}>
        <StatusToggle
          tone="theme"
          ariaLabel={t('col_status')}
          options={CENTER_STATUSES.map((s) => ({ value: s, label: tStatus(s) }))}
          value={isEditing && form ? form.status : center.status}
          onChange={(next) => handleStatusChange(center, next as CenterStatus)}
          disabled={!canWrite || statusSavingId === center.id || (isEditing && saving)}
          title={!canWrite ? readOnlyTitle : undefined}
        />
      </div>
    );
  }

  // ---------------------------------------------------------------------------
  // Read-only expanded card (#800). Nothing between here and renderInlineEditor
  // writes: no input, select, textarea, checkbox, Save, Cancel or Edit
  // affordance. Editing is ⋮ → Edit, which renders renderInlineEditor().
  // ---------------------------------------------------------------------------

  function ReadRow({ label, value, fullWidth }: { label: string; value: string; fullWidth?: boolean }) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0, ...(fullWidth ? fullWidthCellStyle : {}) }}>
        <div style={{ fontSize: 12, color: '#888', fontWeight: 500 }}>{label}</div>
        <div style={{ fontSize: 14, overflowWrap: 'anywhere', whiteSpace: fullWidth ? 'pre-wrap' : undefined }}>{value}</div>
      </div>
    );
  }

  function renderReadOnlyProfile(center: Center) {
    return (
      <div style={{ borderTop: '1px solid #eee', padding: 20 }}>
        {renderStatusToggle(center)}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 28 }}>
          {CENTER_PROFILE_SECTIONS.map((section) => (
            <div key={section.titleKey}>
              <p style={subsectionLabelStyle}>{t(section.titleKey as any)}</p>
              <div style={fieldGridStyle}>
                {section.fields.map((field) => (
                  <ReadRow
                    key={field.key}
                    label={t(field.labelKey as any)}
                    fullWidth={field.fullWidth}
                    value={formatCenterField(center, field, (key) => tStatus(key as any), t('theme_inherited_suffix'))}
                  />
                ))}
              </div>
            </div>
          ))}
        </div>

        {/* #3342: the Edit form's Media section, read-only — the same preview, no controls. */}
        <div style={{ marginTop: 28 }}>
          <p style={subsectionLabelStyle}>{t('section_media')}</p>
          {/* #4488: the stored image opens the one Center image modal. */}
          <MemberImagePreview
            src={memberImagePreviewSrc(center.image_url, center.modified_at)}
            emptyLabel={t('image_none')}
            openLabel={t('image_open', { name: center.name })}
            onOpen={() => setImageCenter(center)}
          />
        </div>
      </div>
    );
  }

  // ---------------------------------------------------------------------------
  // Inline Edit form (#800) — what the Edit Center modal used to render.
  // ---------------------------------------------------------------------------

  function renderInlineEditor(center: Center) {
    if (!form) return null;
    return (
      <div style={{ borderTop: '1px solid #eee', padding: 20 }}>
        {renderStatusToggle(center)}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 28 }}>
          {CENTER_PROFILE_SECTIONS.map((section) => {
            const fields = section.fields.filter((f) => f.editable);
            if (fields.length === 0) return null;
            return (
              <div key={section.titleKey}>
                <p style={subsectionLabelStyle}>{t(section.titleKey as any)}</p>
                <div style={fieldGridStyle}>
                  {fields.map((field) => (
                    <div key={field.key} style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0, ...(field.fullWidth ? fullWidthCellStyle : {}) }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                        <label htmlFor={`center-${center.id}-${field.key}`} style={{ fontSize: 12, color: '#888', fontWeight: 500 }}>
                          {t(field.labelKey as any)}
                        </label>
                        {field.key === 'description' && (
                          <GlobeButton
                            label={t('translations_open', { field: t('label_description') })}
                            onClick={() => setTranslationsOpen(true)}
                          />
                        )}
                      </div>
                      {renderFieldControl(center, field.key)}
                    </div>
                  ))}
                </div>
              </div>
            );
          })}
        </div>

        <div style={{ marginTop: 28 }}>
          <p style={subsectionLabelStyle}>{t('section_media')}</p>
          <MemberImageField
            target={{
              kind: 'immediate',
              memberId: center.id,
              basePath: '/centers',
              imageUrl: center.image_url ?? null,
              stamp: center.modified_at,
              onChanged: applyImageChange,
            }}
            disabled={!canWrite}
            disabledTitle={readOnlyTitle}
            label={(key) => (key === 'image_open' ? t('image_open', { name: center.name }) : t(key as any))}
            // #4488: the Edit view's image opens the same modal as the read-only view.
            onOpen={() => setImageCenter(center)}
          />
        </div>

        {formError && <p style={{ color: '#c0392b', fontSize: 13, marginTop: 16 }}>{formError}</p>}

        <div style={{ ...inlineActionsRowStyle, marginTop: 20 }}>
          <button onClick={cancelEdit} style={btnSmall('#888')}>{t('cancel')}</button>
          <button
            onClick={handleSaveEdit}
            disabled={!canWrite || saving}
            title={readOnlyTitle}
            style={readOnlyStyle(btnStyle(), !canWrite)}
          >
            {saving ? t('saving') : t('save_changes')}
          </button>
        </div>
      </div>
    );
  }

  function renderFieldControl(center: Center, key: string) {
    if (!form) return null;
    const id = `center-${center.id}-${key}`;
    switch (key) {
      case 'name':
        return (
          <input
            id={id}
            style={inputStyle}
            value={form.name}
            autoFocus
            onChange={(e) => patchForm({ name: e.target.value })}
          />
        );
      case 'description':
        return (
          <textarea
            id={id}
            rows={4}
            style={{ ...inputStyle, resize: 'vertical', fontFamily: 'inherit' }}
            value={centerDescriptionIn(form, centerDescriptionEditLocale(locale))}
            onChange={(e) => patchForm(setCenterDescriptionIn(form, centerDescriptionEditLocale(locale), e.target.value))}
          />
        );
      case 'email':
        return (
          <input
            id={id}
            type="email"
            style={inputStyle}
            value={form.email}
            onChange={(e) => patchForm({ email: e.target.value })}
          />
        );
      case 'phone':
        return (
          <input
            id={id}
            style={inputStyle}
            value={form.phone}
            onChange={(e) => patchForm({ phone: e.target.value })}
          />
        );
      case 'address':
        return (
          <input
            id={id}
            style={inputStyle}
            value={form.address}
            onChange={(e) => patchForm({ address: e.target.value })}
          />
        );
      case 'theme_id':
        return (
          <select
            id={id}
            style={selectStyle}
            value={form.theme_id}
            onChange={(e) => patchForm({ theme_id: e.target.value })}
          >
            <option value="">
              {center.gym_theme_name ? `${center.gym_theme_name} ${t('theme_inherited_suffix')}` : t('theme_none')}
            </option>
            {themes.map((th) => <option key={th.id} value={th.id}>{th.name}</option>)}
          </select>
        );
      default:
        return null;
    }
  }

  function renderRow(center: Center) {
    const isExpanded = expandedId === center.id;
    const isEditing = editingId === center.id;

    // #800: Edit lives here and nowhere else — the expanded card adds no Edit
    // affordance of any kind, and the item stays gated like every write action.
    const menuItems: ContextMenuItem[] = [
      { kind: 'details' as const, label: t('details'), onClick: () => setDetailsCenter(center) },
      { kind: 'edit' as const, label: t('edit'), onClick: () => startEdit(center), disabled: !canWrite, title: readOnlyTitle },
      {
        label: t('view_members'),
        onClick: () => router.push(`/${locale}/members?centerId=${center.id}`),
      },
      { kind: 'delete' as const, label: t('delete'), onClick: () => setDeleting(center), danger: true, disabled: !canWrite, title: readOnlyTitle },
    ];

    const contact = [center.email, center.phone, center.address].filter(Boolean) as string[];

    return (
      <div key={center.id} style={{ ...cardSurfaceStyle, marginBottom: view === 'cards' ? 0 : 8, overflow: 'hidden' }}>
        {view === 'cards' ? (
          <div style={{ display: 'flex', flexDirection: 'column' }}>
            {center.image_url && (
              <button
                type="button"
                aria-label={t('image_open', { name: center.name })}
                title={t('image_open', { name: center.name })}
                onClick={() => setImageCenter(center)}
                style={{ ...thumbButtonStyle, display: 'block', width: '100%' }}
              >
                <CardSquareImage src={center.image_url} alt={center.name} version={center.modified_at} placeholder={null} />
              </button>
            )}
            <div
              style={{ padding: '12px 16px', display: 'flex', flexDirection: 'column', gap: 8, cursor: isEditing ? 'default' : 'pointer' }}
              onClick={() => { if (!isEditing) openExpand(center); }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <div style={{ flex: 1, minWidth: 0, fontWeight: 600, fontSize: 16, overflowWrap: 'anywhere' }}>{center.name}</div>
                <div onClick={(e) => e.stopPropagation()}>
                  <ContextMenu items={menuItems} ariaLabel={`Actions for ${center.name}`} />
                </div>
              </div>
              {contact.length > 0 && (
                <div style={{ fontSize: 13, color: '#888', display: 'flex', flexDirection: 'column', gap: 2, overflowWrap: 'anywhere' }}>
                  {contact.map((line) => <span key={line}>{line}</span>)}
                </div>
              )}
              <div style={{ fontSize: 12.5, color: '#888' }}>
                {center.created_by ?? EMPTY_VALUE} · {formatDateShort(gymFmt, center.created_at)}
              </div>
              <div><StatusBadge status={center.status} label={tStatus(center.status)} /></div>
            </div>
          </div>
        ) : (
        <div
          className={LIST_GRID_ROW_CLASS}
          style={listRowStyle(isEditing)}
          onClick={() => { if (!isEditing) openExpand(center); }}
        >
          <span className={CELL_CLASS.expand} style={{ fontSize: 13, color: '#aaa', transform: isExpanded || isEditing ? 'rotate(90deg)' : 'none', transition: 'transform 0.15s', display: 'inline-block' }}>▶</span>

          {/* Name */}
          <div className={CELL_CLASS.name} title={center.name} style={{ minWidth: 0, display: 'flex', alignItems: 'center', gap: 10 }}>
            {/* No image → no thumbnail at all, not an empty placeholder (#2261). */}
            {(center.image_thumbnail_url ?? center.image_url) && (
              <button
                type="button"
                aria-label={t('image_open', { name: center.name })}
                title={t('image_open', { name: center.name })}
                onClick={(e) => { e.stopPropagation(); setImageCenter(center); }}
                style={thumbButtonStyle}
              >
                <MemberAvatar name={center.name} imageUrl={center.image_thumbnail_url ?? center.image_url ?? null} stamp={center.modified_at} size={36} />
              </button>
            )}
            <span style={{ fontWeight: 600, fontSize: 15, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{center.name}</span>
          </div>

          {/* Description */}
          <div
            className={CELL_CLASS.description}
            title={center.display_description ?? undefined}
            style={{ minWidth: 0, fontSize: 13, color: center.display_description ? '#666' : '#aaa', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
          >
            {center.display_description || EMPTY_VALUE}
          </div>

          {/* Created By */}
          <div className={CELL_CLASS.created_by} style={{ minWidth: 0, fontSize: 13, color: '#666', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {center.created_by ?? EMPTY_VALUE}
          </div>

          {/* Created At */}
          <div className={CELL_CLASS.created_at} style={{ fontSize: 13, color: '#666' }}>
            {formatDateShort(gymFmt, center.created_at)}
          </div>

          {/* Status badge */}
          <div className={CELL_CLASS.status}>
            <StatusBadge status={center.status} label={tStatus(center.status)} />
          </div>

          {/* Actions */}
          <div className={CELL_CLASS.actions} onClick={(e) => e.stopPropagation()}>
            <ContextMenu items={menuItems} ariaLabel={`Actions for ${center.name}`} />
          </div>
        </div>
        )}

        {isEditing ? renderInlineEditor(center) : isExpanded ? renderReadOnlyProfile(center) : null}
      </div>
    );
  }

  if (gymLoading || !canRead) return null;

  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 24 }}>
        <h1 style={{ margin: 0 }}>{t('title')}</h1>
        <div style={{ display: 'flex', gap: 10 }}>
          <button onClick={handleAdd} disabled={!canWrite} title={readOnlyTitle} style={readOnlyStyle(primaryBtnStyle(), !canWrite)}>{t('add')}</button>
        </div>
      </div>

      {/* #3932: the Nutrition Plan Templates filter bar — labelled Name and
          Status filters, the Cards | List toggle on the right (#2261). */}
      <FilterBar>
        <FilterField label={t('filter_search')} htmlFor="centers-search">
          <input
            id="centers-search"
            type="search"
            value={nameInput}
            onChange={(e) => setNameInput(e.target.value)}
            placeholder={t('filter_name')}
            style={filterControlStyle}
          />
        </FilterField>
        <FilterField label={t('label_status')} htmlFor="centers-status">
          <StatusFilter
            id="centers-status"
            value={statusFilter}
            onChange={setStatusFilter}
            options={CENTER_STATUSES.map((s) => ({ value: s, label: tStatus(s) }))}
            allLabel={tStatus('all')}
            style={filterControlStyle}
          />
        </FilterField>
        <div style={{ marginLeft: 'auto' }}>
          <ExerciseViewToggle value={view} onChange={setView} />
        </div>
      </FilterBar>

      {loading ? (
        <p style={{ color: '#aaa', padding: 16 }}>{t('loading')}</p>
      ) : centers.length === 0 ? (
        <p style={{ color: '#aaa', padding: 16 }}>{t('empty')}</p>
      ) : view === 'cards' ? (
        <CardGrid>{centers.map(renderRow)}</CardGrid>
      ) : (
        /* The header band and the cards share LIST_GRID_COLUMNS and scroll
           together, so they cannot fall out of line, and a narrow viewport
           scrolls the list instead of the page (#1011). */
        <div className={listScrollerClass('collapse')} style={{ overflowX: 'auto' }}>
          <div className={LIST_MIN_WIDTH_CLASS} style={{ minWidth: LIST_MIN_WIDTH }}>
            {/* Column header */}
            <div className={LIST_GRID_ROW_CLASS} style={colHeaderStyle}>
              {LIST_COLUMNS.map((col) => (
                <div key={col.key} className={CELL_CLASS[col.key]}>
                  {col.labelKey ? t(col.labelKey) : null}
                </div>
              ))}
            </div>
            {centers.map(renderRow)}
          </div>
        </div>
      )}

      {/* Details modal */}
      {detailsCenter && (
        <CrudModal
          open
          title={t('details_title')}
          cancelLabel={t('cancel')}
          saveLabel=""
          hideSave
          extraFooter={<ViewAuditLogButton entityType="center" entityId={detailsCenter.id} onNavigate={() => setDetailsCenter(null)} />}
          onCancel={() => setDetailsCenter(null)}
          onSave={() => setDetailsCenter(null)}
        >
          <DetailRow label={t('col_name')} value={detailsCenter.name} />
          <DetailRow label={t('label_description')} value={detailsCenter.display_description} />
          <DetailRow label={t('label_code')} value={detailsCenter.code} />
          <DetailRow label={t('label_email')} value={detailsCenter.email} />
          <DetailRow label={t('label_phone')} value={detailsCenter.phone} />
          <DetailRow label={t('label_address')} value={detailsCenter.address} />
          <DetailRow label={t('label_theme')} value={themeLabel(detailsCenter)} />
          <DetailRow label={t('col_status')} value={tStatus(detailsCenter.status)} />
          <div style={{ marginTop: 16, borderTop: '1px solid #eee', paddingTop: 16 }} />
          <DetailRow label={t('created_at')} value={formatDate(gymFmt, detailsCenter.created_at)} />
          <DetailRow label={t('created_by')} value={detailsCenter.created_by} />
          <DetailRow label={t('modified_at')} value={formatDate(gymFmt, detailsCenter.modified_at)} />
          <DetailRow label={t('modified_by')} value={detailsCenter.modified_by} />
          {detailsCenter.deleted_at && (
            <>
              <DetailRow label={t('deleted_at')} value={formatDate(gymFmt, detailsCenter.deleted_at)} />
              <DetailRow label={t('deleted_by')} value={detailsCenter.deleted_by} />
            </>
          )}
        </CrudModal>
      )}

      {/* #3342/#4013: the description in every language — the base locale is the form's
          own column, the others its `description_translations`. */}
      <FieldTranslationsModal
        open={translationsOpen && form !== null}
        title={t('translations_title', { field: t('label_description') })}
        locales={NAMED_LOCALES.map((c) => ({ code: c, label: localeLabel(c, (key) => tAll(key as any)) }))}
        values={form ? { ...form.description_translations, [BASE_LOCALE]: form.description } : {}}
        multiline
        saveLabel={t('translations_save')}
        cancelLabel={t('cancel')}
        closeLabel={t('translations_close')}
        emptyLabel={EMPTY_VALUE}
        onSave={(values) => {
          const { [BASE_LOCALE]: base, ...translations } = values;
          patchForm({ description: base ?? '', description_translations: translations });
          setTranslationsOpen(false);
        }}
        onClose={() => setTranslationsOpen(false)}
      />

      {imageCenter && (
        <CenterImageModal
          name={imageCenter.name}
          imageUrl={memberImagePreviewSrc(imageCenter.image_url, imageCenter.modified_at)}
          description={imageCenter.display_description}
          descriptionLabel={t('label_description')}
          closeLabel={t('translations_close')}
          onClose={() => setImageCenter(null)}
        />
      )}

      <ConfirmDialog
        open={deleting !== null}
        message={t('confirm_delete')}
        confirmLabel={t('delete')}
        cancelLabel={t('cancel')}
        onConfirm={handleDelete}
        onCancel={() => setDeleting(null)}
      />
    </div>
  );
}

function DetailRow({ label, value }: { label: string; value: string | null | undefined }) {
  return (
    <div style={{ display: 'flex', gap: 12, marginBottom: 6, fontSize: 14 }}>
      <span style={{ minWidth: 120, color: '#888', fontWeight: 500, flexShrink: 0 }}>{label}</span>
      <span style={{ color: '#333' }}>{value ?? EMPTY_VALUE}</span>
    </div>
  );
}
