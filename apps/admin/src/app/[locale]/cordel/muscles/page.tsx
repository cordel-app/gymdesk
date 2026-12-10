'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useApiClient } from '@/lib/apiClient';
import { useToast } from '@/components/Toast';
import { ContextMenu } from '@/components/ContextMenu';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { MuscleImageField } from '@/components/MuscleImageField';
import { ViewAuditLogButton } from '@/components/ViewAuditLogButton';
import { ProfessionalServiceImageModal } from '@/components/professionalServices/ProfessionalServiceImageModal';
import { FilterBar, FilterField, filterControlStyle } from '@/components/FilterBar';
import { SortableHeaderLabel, headerAriaSort, sortableHeaderBandStyle } from '@/components/SortableHeader';
import { appendListSortParams, nextSort, type ListSort } from '@/lib/listSort';
import { MuscleExercisesSection } from '@/components/muscles/MuscleExercisesSection';
import { cardSurfaceStyle, primaryBtnStyle, primaryBtnSmall, overlayStyle, modalStyle } from '@/components/ui';
import { formControlStyle, formFieldLabelStyle, inlineActionsRowStyle, secondaryBtnSmall, formErrorStyle, secondaryBtnStyle } from '@/components/formChrome';
import { formatExerciseTimestamp, exerciseDisplayValue } from '@/components/exercises/exerciseForm';
import { SAFE_IMAGE_SRC } from '@/lib/exerciseImageUpload';
import { useGymFormatSettings } from '@/lib/useGymFormatSettings';
import { FieldTranslationsModal, GlobeButton } from '@/components/exercises/FieldTranslationsModal';
import { localeLabel } from '@/lib/localeLabels';

/**
 * #1368 stage 3 — Cordel → Muscles: the global muscle catalogue and its image
 * pair. Every route is `/platform/muscles` (superadmin); the image control is
 * the Base Exercise one, pointed at that route (`basePath`) and told no gym
 * bucket is involved (`requiresGymStorage={false}`), so there is one upload UI.
 */
const API_BASE = '/platform/muscles';

interface Muscle {
  id: number;
  slug: string;
  name: string;
  /** #4040: the name in the signed-in person's language (falls back to the base name). */
  display_name?: string | null;
  image_male_url: string | null;
  image_male_url_thumbnail: string | null;
  image_female_url: string | null;
  image_female_url_thumbnail: string | null;
  exercise_count: number;
  translations?: Record<string, string>;
  created_by: string | null;
  modified_by: string | null;
  created_at?: string | null;
  modified_at?: string | null;
}

/** #4040: the columns `GET /platform/muscles` sorts by (`domain/muscleSort.ts`). */
type MuscleSortKey = 'name' | 'exercises' | 'created_at' | 'created_by';

/** The name a muscle is shown under: the request locale's, else the stored base name. */
function shownName(row: Muscle): string {
  return row.display_name?.trim() ? row.display_name : row.name;
}

export default function CordelMusclesPage() {
  const gymFmt = useGymFormatSettings();
  const t = useTranslations('muscles_page');
  const tAll = useTranslations();
  const { apiFetch } = useApiClient();
  const { toast } = useToast();

  const [rows, setRows] = useState<Muscle[]>([]);
  const [loading, setLoading] = useState(true);
  const [q, setQ] = useState('');
  const [sort, setSort] = useState<ListSort<MuscleSortKey>>({ key: 'name', direction: 'asc' });
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState('');
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editName, setEditName] = useState('');
  const [expandedId, setExpandedId] = useState<number | null>(null);
  // #3173 — the image open in the viewer; the list, its search and scroll stay as they were.
  const [viewing, setViewing] = useState<{ name: string; imageUrl: string | null; version: string | null } | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<Muscle | null>(null);
  const [details, setDetails] = useState<Muscle | null>(null);
  // #2402: the platform's language list is the API's; the base locale is the muscle's own name.
  const [locales, setLocales] = useState<string[]>([]);
  const [baseLocale, setBaseLocale] = useState('en');
  const [editTranslations, setEditTranslations] = useState<Record<string, string>>({});
  const [newTranslations, setNewTranslations] = useState<Record<string, string>>({});
  const [langModal, setLangModal] = useState<{ kind: 'view' | 'edit' | 'create'; row?: Muscle } | null>(null);

  useEffect(() => {
    apiFetch<{ locales?: string[]; base_locale?: string }>('/platform/exercises/lookups')
      .then((d) => { setLocales(d.locales ?? []); if (d.base_locale) setBaseLocale(d.base_locale); })
      .catch(() => { /* the globe stays hidden when the list cannot be read */ });
  }, [apiFetch]);

  const load = useCallback(async () => {
    try {
      const params = new URLSearchParams();
      if (q.trim()) params.set('q', q.trim());
      appendListSortParams(params, sort);
      const data = await apiFetch(`${API_BASE}?${params.toString()}`);
      setRows(Array.isArray(data) ? data : []);
    } catch (err: any) {
      toast(err.message ?? t('load_failed'), 'error');
    } finally {
      setLoading(false);
    }
  }, [apiFetch, q, sort, toast, t]);

  useEffect(() => { void load(); }, [load]);

  function replaceRow(updated: Muscle) {
    setRows((prev) => prev.map((r) => (r.id === updated.id ? updated : r)));
  }

  async function create() {
    if (!newName.trim()) { setError(t('name_required')); return; }
    setSaving(true); setError(null);
    try {
      await apiFetch(API_BASE, { method: 'POST', body: JSON.stringify({ name: newName.trim(), translations: newTranslations }) });
      setCreating(false); setNewName(''); setNewTranslations({});
      toast(t('saved'), 'success');
      await load();
    } catch (err: any) {
      setError(err.message ?? t('save_failed'));
    } finally { setSaving(false); }
  }

  async function saveEdit(row: Muscle) {
    if (!editName.trim()) { setError(t('name_required')); return; }
    setSaving(true); setError(null);
    try {
      const updated = await apiFetch<Muscle>(`${API_BASE}/${row.id}`, {
        method: 'PUT', body: JSON.stringify({ name: editName.trim(), translations: editTranslations }),
      });
      replaceRow(updated);
      setEditingId(null);
      toast(t('saved'), 'success');
    } catch (err: any) {
      setError(err.message ?? t('save_failed'));
    } finally { setSaving(false); }
  }

  async function confirmDelete() {
    if (!deleting) return;
    const row = deleting;
    try {
      await apiFetch(`${API_BASE}/${row.id}`, { method: 'DELETE' });
      setDeleting(null);
      toast(t('deleted'), 'success');
      await load();
    } catch (err: any) {
      setDeleting(null);
      toast(err.message ?? t('save_failed'), 'error');
    }
  }

  function globe(kind: 'view' | 'edit' | 'create', row?: Muscle) {
    if (locales.length === 0) return null;
    return <GlobeButton label={t('translations_open', { field: t('name') })} onClick={() => setLangModal({ kind, row })} />;
  }

  const langValues: Record<string, string> = (() => {
    if (!langModal) return {};
    if (langModal.kind === 'create') return { ...newTranslations, [baseLocale]: newName };
    if (langModal.kind === 'edit') return { ...editTranslations, [baseLocale]: editName };
    return { ...(langModal.row?.translations ?? {}), [baseLocale]: langModal.row?.name ?? '' };
  })();

  function applyLangValues(vals: Record<string, string>) {
    const { [baseLocale]: base, ...rest } = vals;
    if (langModal?.kind === 'create') { setNewName(base ?? newName); setNewTranslations(rest); }
    else if (langModal?.kind === 'edit') { setEditName(base ?? editName); setEditTranslations(rest); }
    setLangModal(null);
  }

  return (
    <div>
      <ProfessionalServiceImageModal
        target={viewing ? { name: viewing.name, imageUrl: viewing.imageUrl, description: null, version: viewing.version } : null}
        onClose={() => setViewing(null)}
        closeLabel={t('close')}
        noImageLabel={t('image_none')}
        noDescriptionLabel=""
      />
      <FieldTranslationsModal
        open={langModal !== null}
        title={t('translations_title', { field: t('name') })}
        locales={locales.map((c) => ({ code: c, label: localeLabel(c, (key) => tAll(key as any)) }))}
        values={langValues}
        readOnly={langModal?.kind === 'view'}
        saveLabel={t('save')}
        cancelLabel={t('cancel')}
        closeLabel={t('close')}
        emptyLabel="—"
        onClose={() => setLangModal(null)}
        onSave={applyLangValues}
      />
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 20, flexWrap: 'wrap', gap: 12 }}>
        <h1 style={{ margin: 0 }}>{t('title')}</h1>
        <button type="button" style={primaryBtnStyle()} onClick={() => { setCreating(true); setError(null); }}>{t('add')}</button>
      </div>

      {/* #3932: the Nutrition Plan Templates filter bar — the existing search as a
          labelled FilterField; the API matches the name in any language. */}
      <FilterBar>
        <FilterField label={t('filter_search')} htmlFor="muscles-search">
          <input
            id="muscles-search"
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder={t('search')}
            style={{ ...filterControlStyle, minWidth: 220 }}
          />
        </FilterField>
      </FilterBar>

      {creating && (
        <div style={{ ...cardSurfaceStyle, padding: 16, marginBottom: 12 }}>
          <label style={formFieldLabelStyle}>{t('name')}</label>
          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            <input autoFocus value={newName} onChange={(e) => setNewName(e.target.value)} style={{ ...formControlStyle, flex: 1 }} aria-label={t('name')} />
            {globe('create')}
          </div>
          <p style={{ fontSize: 12, color: '#888', margin: '8px 0' }}>{t('image_after_create')}</p>
          {error && <p style={formErrorStyle}>{error}</p>}
          <div style={inlineActionsRowStyle}>
            <button type="button" style={primaryBtnSmall()} disabled={saving} onClick={create}>{saving ? t('saving') : t('save')}</button>
            <button type="button" style={secondaryBtnSmall} disabled={saving} onClick={() => { setCreating(false); setNewName(''); setError(null); }}>{t('cancel')}</button>
          </div>
        </div>
      )}

      {loading ? null : rows.length === 0 ? (
        <p style={{ color: '#888' }}>{t('empty')}</p>
      ) : (
      <>
      {/* #3932: the list had no header; it takes the Nutrition Plan Templates
          band over the row's own columns (images · name · exercises · actions). */}
      {/* #4040: Name, Exercises, Created At and Created By sort on the server. */}
      <div style={colHeaderStyle} role="row">
        <div style={{ width: THUMBS_WIDTH, flex: '0 0 auto' }}>{t('col_images')}</div>
        {([
          ['name', t('name'), { flex: 1, minWidth: 0 }],
          ['exercises', t('exercises'), { width: EXERCISES_WIDTH, flex: '0 0 auto' }],
          ['created_at', t('col_created_at'), { width: CREATED_AT_WIDTH, flex: '0 0 auto' }],
          ['created_by', t('created_by'), { width: CREATED_BY_WIDTH, flex: '0 0 auto' }],
        ] as [MuscleSortKey, string, React.CSSProperties][]).map(([key, label, style]) => (
          <div key={key} style={style} role="columnheader" aria-sort={headerAriaSort(sort, key)}>
            <SortableHeaderLabel label={label} sortKey={key} sort={sort} onSort={(k) => setSort((cur) => nextSort(cur, k))} />
          </div>
        ))}
        <div style={{ width: ACTIONS_WIDTH, flex: '0 0 auto' }} aria-hidden />
      </div>
      {rows.map((row) => {
        // #3173 — each thumbnail opens its own full image (the 1080 × 1080 master) in the viewer.
        const thumbs = [
          { sex: 'male' as const, src: row.image_male_url_thumbnail ?? row.image_male_url, full: row.image_male_url },
          { sex: 'female' as const, src: row.image_female_url_thumbnail ?? row.image_female_url, full: row.image_female_url },
        ];
        const editing = editingId === row.id;
        const label = shownName(row);
        const expanded = expandedId === row.id || editing;
        return (
          <div key={row.id} style={{ ...cardSurfaceStyle, padding: 12, marginBottom: 8 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
              <div
                role="button"
                tabIndex={0}
                aria-expanded={expanded}
                aria-label={label}
                onClick={() => setExpandedId(expanded ? null : row.id)}
                onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setExpandedId(expanded ? null : row.id); } }}
                style={{ display: 'flex', alignItems: 'center', gap: 12, flex: 1, minWidth: 0, cursor: 'pointer' }}
              >
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flex: '0 0 auto', width: THUMBS_WIDTH }}>
                {thumbs.map(({ sex, src, full }) => {
                  const label = t(sex === 'male' ? 'image_male' : 'image_female');
                  const shown = !!src && SAFE_IMAGE_SRC.test(src);
                  const circle = { width: 40, height: 40, borderRadius: '50%', overflow: 'hidden', flex: '0 0 auto', background: '#f3f4f6' } as const;
                  const img = shown ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={src!} alt={label} loading="lazy" style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }} />
                  ) : null;
                  return shown ? (
                    <button
                      key={sex}
                      type="button"
                      data-muscle-thumbnail={sex}
                      title={label}
                      aria-label={t('image_open', { image: label.toLowerCase(), muscle: shownName(row) })}
                      // The row header expands on click; opening the image must not.
                      onClick={(e) => { e.stopPropagation(); setViewing({ name: `${shownName(row)} — ${label}`, imageUrl: full ?? src, version: row.modified_at ?? null }); }}
                      onKeyDown={(e) => e.stopPropagation()}
                      style={{ ...circle, border: 'none', padding: 0, cursor: 'zoom-in' }}
                    >
                      {img}
                    </button>
                  ) : (
                    <div key={sex} title={label} style={circle} />
                  );
                })}
              </div>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={label}>{label}</div>
              </div>
              <div style={{ width: EXERCISES_WIDTH, flex: '0 0 auto', fontSize: 13, color: '#888' }}>{row.exercise_count}</div>
              <div style={{ width: CREATED_AT_WIDTH, flex: '0 0 auto', fontSize: 13, color: '#888' }}>{formatExerciseTimestamp(row.created_at, gymFmt)}</div>
              <div style={{ width: CREATED_BY_WIDTH, flex: '0 0 auto', fontSize: 13, color: '#888', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={exerciseDisplayValue(row.created_by)}>{exerciseDisplayValue(row.created_by)}</div>
              </div>
              <div style={{ width: ACTIONS_WIDTH, flex: '0 0 auto', display: 'flex', justifyContent: 'flex-end' }}>
              <ContextMenu
                ariaLabel={label}
                items={[
                  { kind: 'edit' as const, label: t('edit'), onClick: () => { setEditingId(row.id); setExpandedId(row.id); setEditName(row.name); setEditTranslations(row.translations ?? {}); setError(null); } },
                  { kind: 'details' as const, label: t('details'), onClick: () => setDetails(row) },
                  {
                    kind: 'delete' as const, label: t('delete'), danger: true,
                    disabled: row.exercise_count > 0,
                    title: row.exercise_count > 0 ? t('in_use', { count: row.exercise_count }) : undefined,
                    onClick: () => setDeleting(row),
                  },
                ]}
              />
              </div>
            </div>

            {expanded && !editing && (
              <div style={{ marginTop: 12 }}>
                <label style={formFieldLabelStyle}>{t('name')}</label>
                <div style={{ fontSize: 14, display: 'flex', alignItems: 'center', gap: 4 }}>{label}{globe('view', row)}</div>
                <div style={{ display: 'flex', gap: 24, flexWrap: 'wrap', marginTop: 12 }}>
                  {(['male', 'female'] as const).map((sex) => {
                    const src = sex === 'male'
                      ? (row.image_male_url_thumbnail ?? row.image_male_url)
                      : (row.image_female_url_thumbnail ?? row.image_female_url);
                    return (
                      <div key={sex} style={{ width: 240 }}>
                        <label style={formFieldLabelStyle}>{t(sex === 'male' ? 'image_male' : 'image_female')}</label>
                        {src && SAFE_IMAGE_SRC.test(src) ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img src={src} alt={t(sex === 'male' ? 'image_male' : 'image_female')} loading="lazy" style={{ width: 160, height: 160, objectFit: 'cover', borderRadius: 6 }} />
                        ) : (
                          <div style={{ fontSize: 14, color: '#888' }}>—</div>
                        )}
                      </div>
                    );
                  })}
                </div>
                <MuscleExercisesSection
                  muscleId={row.id}
                  count={row.exercise_count}
                  labels={{
                    title: t('exercises'),
                    loading: t('exercises_loading'),
                    empty: t('exercises_empty'),
                    loadFailed: t('exercises_load_failed'),
                    primary: t('exercises_role_primary'),
                    secondary: t('exercises_role_secondary'),
                    system: t('exercises_source_system'),
                    deleted: t('exercises_deleted'),
                  }}
                />
              </div>
            )}

            {editing && (
              <div style={{ marginTop: 12 }}>
                <label style={formFieldLabelStyle}>{t('name')}</label>
                <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                  <input value={editName} onChange={(e) => setEditName(e.target.value)} style={{ ...formControlStyle, flex: 1 }} aria-label={t('name')} />
                  {globe('edit', row)}
                </div>
                <p style={{ margin: '12px 0 0', fontSize: 12, color: '#888' }}>{t('image_requirements')}</p>
                <div style={{ display: 'flex', gap: 24, flexWrap: 'wrap', marginTop: 8 }}>
                  {(['male', 'female'] as const).map((sex) => (
                    <div key={sex} style={{ width: 240 }}>
                      <label style={formFieldLabelStyle}>{t(sex === 'male' ? 'image_male' : 'image_female')}</label>
                      <MuscleImageField
                        muscleId={row.id}
                        sex={sex}
                        imageUrl={row[sex === 'male' ? 'image_male_url' : 'image_female_url']}
                        thumbnailUrl={row[sex === 'male' ? 'image_male_url_thumbnail' : 'image_female_url_thumbnail']}
                        basePath={API_BASE}
                        onChanged={(updated) => replaceRow(updated as Muscle)}
                      />
                    </div>
                  ))}
                </div>
                {error && <p style={formErrorStyle}>{error}</p>}
                <div style={{ ...inlineActionsRowStyle, marginTop: 12 }}>
                  <button type="button" style={primaryBtnSmall()} disabled={saving} onClick={() => saveEdit(row)}>{saving ? t('saving') : t('save')}</button>
                  <button type="button" style={secondaryBtnSmall} disabled={saving} onClick={() => { setEditingId(null); setError(null); }}>{t('cancel')}</button>
                </div>
              </div>
            )}
          </div>
        );
      })}
      </>
      )}

      {details && (
        <div style={overlayStyle} onClick={() => setDetails(null)}>
          <div style={{ ...modalStyle, width: 520, maxHeight: '90vh', overflowY: 'auto' }} onClick={(e) => e.stopPropagation()}>
            <h2 style={{ margin: '0 0 4px' }}>{t('detail_title')}</h2>
            <p style={{ margin: '0 0 20px', color: '#666', fontSize: 14 }}>{shownName(details)}</p>
            {([
              [t('name'), shownName(details)],
              // #3348: the slug is an internal identifier and is shown here only — never on the row or in Edit.
              [t('slug'), details.slug],
              [t('exercises'), String(details.exercise_count)],
              [t('col_created_at'), formatExerciseTimestamp(details.created_at, gymFmt)],
              [t('created_by'), exerciseDisplayValue(details.created_by)],
              [t('col_modified_at'), formatExerciseTimestamp(details.modified_at, gymFmt)],
              [t('modified_by'), exerciseDisplayValue(details.modified_by)],
            ] as [string, string][]).map(([label, value]) => (
              <div key={label} style={{ display: 'flex', gap: 12, padding: '10px 0', borderBottom: '1px solid var(--gd-card-border, #f5f5f5)' }}>
                <span style={{ width: 160, flexShrink: 0, fontSize: 13, color: '#888', fontWeight: 500 }}>{label}</span>
                <span style={{ fontSize: 13, color: '#333' }}>{value}</span>
              </div>
            ))}
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 20 }}>
              <ViewAuditLogButton entityType="muscle" entityId={details.id} scope="platform" onNavigate={() => setDetails(null)} />
              <button type="button" onClick={() => setDetails(null)} style={secondaryBtnStyle}>{t('close')}</button>
            </div>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={deleting != null}
        message={deleting ? t('confirm_delete', { name: shownName(deleting) }) : ''}
        confirmLabel={t('delete')}
        cancelLabel={t('cancel')}
        onConfirm={confirmDelete}
        onCancel={() => setDeleting(null)}
      />
    </div>
  );
}

// #3932: the row's column widths, shared by the header band so the titles sit
// over their values. Two 40px thumbnails and their 6px gap make the images column.
const THUMBS_WIDTH = 86;
const EXERCISES_WIDTH = 96;
const CREATED_AT_WIDTH = 150;
const CREATED_BY_WIDTH = 140;
const ACTIONS_WIDTH = 36;

// The Nutrition Plan Templates header band (`sortableHeaderBandStyle`) over this
// list's own flex row; the inset is the card's padding plus its 1px border.
const colHeaderStyle: React.CSSProperties = {
  display: 'flex', alignItems: 'center', gap: 12, padding: '8px 13px',
  ...sortableHeaderBandStyle,
};
