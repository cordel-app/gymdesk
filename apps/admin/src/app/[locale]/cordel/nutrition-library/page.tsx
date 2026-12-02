'use client';

import React, { useEffect, useRef, useState, useCallback } from 'react';
import { FoodThumbnail } from '@/components/nutritionLibrary/FoodThumbnail';
import { FoodImageModal, type FoodImageTarget } from '@/components/nutritionLibrary/FoodImageModal';
import { useTranslations } from 'next-intl';
import { useAuth } from '@clerk/nextjs';
import { useApiClient } from '@/lib/apiClient';
import { localeLabel as localeLabelFor } from '@/lib/localeLabels';
import { useToast } from '@/components/Toast';
import { ContextMenu } from '@/components/ContextMenu';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { StatusBadge } from '@/components/StatusBadge';
import { MultiSelectFilter } from '@/components/MultiSelectFilter';
import { DataTable, Column } from '@/components/DataTable';
import { appendListSortParams, nextSort, type ListSort } from '@/lib/listSort';
import {
  DEFAULT_NUTRITION_LIBRARY_SORT, type NutritionLibrarySortKey,
} from '@/components/nutritionLibrary/nutritionLibrarySort';
import { GlobeButton } from '@/components/exercises/FieldTranslationsModal';
import { NutritionFieldTranslations, type NutritionTextField } from '@/components/nutritionLibrary/NutritionFieldTranslations';
import { NutritionItemReadOnlyView } from '@/components/nutritionLibrary/NutritionItemReadOnlyView';
import { NutritionItemDetailsModal } from '@/components/nutritionLibrary/NutritionItemDetailsModal';
import {
  NutritionItemFormValues,
  NutritionLibraryItemRow,
  emptyNutritionItemForm,
  toNutritionItemFormValues,
  trimmedDescriptionTranslations,
} from '@/components/nutritionLibrary/nutritionItemProfile';
import { btnStyle, btnSmall, primaryBtnSmall, cardSurfaceStyle } from '@/components/ui';
// #947: the Base library is three tabs too, and they are the same three — the tab
// declaration and the goal sections are shared with the gym-facing library, so the
// pair cannot drift (§2). What this page supplies is the platform context: the
// `/platform` router roots and their superadmin permissions.
import { LibraryTabs } from '@/components/goalLibrary/LibraryTabs';
import { GoalLibrarySection } from '@/components/goalLibrary/GoalLibrarySection';
import { LIBRARY_TABS, LibraryTabId, isGoalTab } from '@/components/goalLibrary/goalProfile';
import { inlineActionsRowStyle } from '@/components/formChrome';

interface Category { id: number; slug: string }
interface NutritionalQuality { id: number; slug: string }

/**
 * A row as `GET /platform/nutrition-library` returns it. The field set — the
 * description and the audit snapshot included — is declared once in
 * `nutritionItemProfile.ts` and shared with the gym-facing library (#799 §26).
 *
 * `image_url` is the Cloudflare URL of this food's image, or null (#715): for a
 * base food the object behind it lives in `cordel/nutrition/`, the column is the
 * same one gym-owned items use, and the row's ownership decides the folder.
 */
type LibraryItem = NutritionLibraryItemRow;

interface ListResponse {
  items: LibraryItem[];
  total: number;
  limit: number;
  offset: number;
}

interface LocalesResponse {
  locales: string[];
  base_locale: string;
  translatable: string[];
}

/** What `⋮ → Edit` manages — the shared declaration, not a second field list. */
type EditForm = NutritionItemFormValues;

const emptyEditForm = emptyNutritionItemForm;

/**
 * #967 moved the language names into `lib/localeLabels.ts`, so the Nutrition
 * Library's translation inputs and the Exercises editor's cannot label the same
 * locale two ways — and the labels are translated now rather than English in
 * every language.
 */


export default function CordelNutritionLibraryPage() {
  // The goal tab's labels live in their own namespace, shared with the gym-facing
  // library and with both Personal Goals sections (#948). The Foods half of this
  // page is still hardcoded English (it is a superadmin screen and was written that
  // way); the goal section is not, because it is the very same component the gym's
  // library renders.
  const tGoals = useTranslations('goal_library');
  const tCommon = useTranslations();
  const t = useTranslations('nutrition_library');
  // next-intl prints a missing key verbatim, so the fallback is decided first.
  const categoryLabel = (slug: string) => (t.has(`category_${slug}`) ? t(`category_${slug}` as any) : slug);
  const qualityLabel = (slug: string) => (t.has(`quality_${slug}`) ? t(`quality_${slug}` as any) : slug);
  // #967: the language names come from `lib/localeLabels.ts`, translated, rather
  // than from a map in this file.
  const localeLabel = (loc: string) => localeLabelFor(loc, (key) => tCommon(key as any));
  const { apiFetch } = useApiClient();
  const { getToken } = useAuth();
  const { toast } = useToast();

  // Which library tab is open — page state, not a route (§6).
  const [tab, setTab] = useState<LibraryTabId>('foods');

  const [items, setItems] = useState<LibraryItem[]>([]);
  const [imageTarget, setImageTarget] = useState<FoodImageTarget | null>(null);
  const [total, setTotal] = useState(0);
  const [allCategories, setAllCategories] = useState<Category[]>([]);
  const [allQualities, setAllQualities] = useState<NutritionalQuality[]>([]);
  // Served by the API so the locale list isn't hardcoded a second time here.
  const [translatableLocales, setTranslatableLocales] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  // #3697: the clicked header's column, sorted by the API.
  const [sort, setSort] = useState<ListSort<NutritionLibrarySortKey>>(DEFAULT_NUTRITION_LIBRARY_SORT);
  const toggleSort = (key: string) => setSort((current) => nextSort(current, key as NutritionLibrarySortKey));
  const [showDeleted, setShowDeleted] = useState(false);

  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<string[]>([]);
  const [qualityFilter, setQualityFilter] = useState<string[]>([]);

  const [expanded, setExpanded] = useState<Set<number>>(new Set());
  // #2336: which field's translations modal is open — for a form being edited
  // (writable) or for a read-only row.
  const [langModal, setLangModal] = useState<
    { field: NutritionTextField; form: EditForm; setForm: (f: EditForm) => void; item?: undefined } |
    { field: NutritionTextField; item: LibraryItem; form?: undefined; setForm?: undefined } | null
  >(null);

  // `⋮ → Details` — the read-only modal (#799 §9). It renders the list row it is
  // given, so nothing is fetched and nothing can disagree with the expanded card.
  const [detailItem, setDetailItem] = useState<LibraryItem | null>(null);

  // Inline edit
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editForm, setEditForm] = useState<EditForm>(emptyEditForm());
  const [editSaving, setEditSaving] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);

  // Inline create
  const [creating, setCreating] = useState(false);
  const [newForm, setNewForm] = useState<EditForm>(emptyEditForm());
  const [newSaving, setNewSaving] = useState(false);
  const [newError, setNewError] = useState<string | null>(null);
  const newNameRef = useRef<HTMLInputElement>(null);

  const [deleting, setDeleting] = useState<LibraryItem | null>(null);

  // Image upload (#715) — one item at a time, so a single ref and a single
  // error are enough. `uploadingId` doubles as the "which card is busy" flag.
  const [uploadingId, setUploadingId] = useState<number | null>(null);
  const [imageError, setImageError] = useState<{ id: number; message: string } | null>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const imageTargetRef = useRef<LibraryItem | null>(null);

  useEffect(() => {
    const id = setTimeout(() => setSearch(searchInput.trim()), 300);
    return () => clearTimeout(id);
  }, [searchInput]);


  const load = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (search) params.set('search', search);
      for (const c of categoryFilter) params.append('category_id', c);
      for (const q of qualityFilter) params.append('quality_id', q);
      params.set('status', showDeleted ? 'deleted' : 'active');
      params.set('limit', 'all');
      appendListSortParams(params, sort);
      const [data, categoriesData, qualitiesData, localesData] = await Promise.all([
        apiFetch<ListResponse>(`/platform/nutrition-library?${params.toString()}`),
        allCategories.length ? Promise.resolve(allCategories) : apiFetch<Category[]>('/platform/nutrition-library/categories'),
        allQualities.length ? Promise.resolve(allQualities) : apiFetch<NutritionalQuality[]>('/platform/nutrition-library/nutritional-qualities'),
        translatableLocales.length
          ? Promise.resolve({ translatable: translatableLocales } as LocalesResponse)
          : apiFetch<LocalesResponse>('/platform/nutrition-library/locales'),
      ]);
      setItems(data.items);
      setTotal(data.total);
      setAllCategories(categoriesData);
      setAllQualities(qualitiesData);
      setTranslatableLocales(localesData.translatable);
    } catch { /* ignore */ } finally { setLoading(false); }
  }, [apiFetch, search, categoryFilter, qualityFilter, showDeleted, sort]);

  useEffect(() => { load(); }, [load]);

  function toggleId(ids: number[], id: number): number[] {
    return ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id];
  }

  function toggleExpand(id: number) {
    if (editingId === id) return;
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }

  function clearFilters() {
    setSearchInput('');
    setSearch('');
    setCategoryFilter([]);
    setQualityFilter([]);
  }

  // ─── Inline create ──────────────────────────────────────────────────────

  function openInlineNew() {
    setNewForm(emptyEditForm());
    setNewError(null);
    setCreating(true);
    setTimeout(() => newNameRef.current?.focus(), 50);
  }

  async function saveInlineNew() {
    if (!newForm.name.trim()) { setNewError(t('error_required')); return; }
    if (newForm.categoryIds.length === 0) { setNewError(t('error_category_required')); return; }
    setNewSaving(true); setNewError(null);
    try {
      await apiFetch('/platform/nutrition-library', {
        method: 'POST',
        body: JSON.stringify({
          name: newForm.name.trim(),
          description: newForm.description.trim(),
          category_ids: newForm.categoryIds,
          quality_ids: newForm.qualityIds,
          translations: trimmedTranslations(newForm.translations),
          description_translations: trimmedDescriptionTranslations(newForm.descriptionTranslations),
        }),
      });
      setCreating(false);
      toast(t('item_created'), 'success');
      load();
    } catch (e: any) {
      setNewError(e.message ?? t('error_generic'));
    } finally { setNewSaving(false); }
  }

  // ─── Inline edit ────────────────────────────────────────────────────────

  function openInlineEdit(item: LibraryItem) {
    setEditingId(item.id);
    // The one persisted-row → form-values mapping, shared with the read-only
    // view's field set (#799 §26). It seeds the base name, never `display_name` —
    // editing in Spanish must not overwrite the English value the translations
    // hang off (#643).
    setEditForm(toNutritionItemFormValues(item));
    setEditError(null);
  }

  function cancelEdit() {
    setEditingId(null);
    setEditError(null);
  }

  async function handleInlineSave(item: LibraryItem) {
    if (!editForm.name.trim()) { setEditError(t('error_required')); return; }
    if (editForm.categoryIds.length === 0) { setEditError(t('error_category_required')); return; }
    setEditSaving(true); setEditError(null);
    try {
      await apiFetch(`/platform/nutrition-library/${item.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          name: editForm.name.trim(),
          description: editForm.description.trim(),
          category_ids: editForm.categoryIds,
          quality_ids: editForm.qualityIds,
          translations: trimmedTranslations(editForm.translations),
          description_translations: trimmedDescriptionTranslations(editForm.descriptionTranslations),
        }),
      });
      setEditingId(null);
      toast(t('item_updated'), 'success');
      load();
    } catch (e: any) {
      setEditError(e.message ?? t('error_generic'));
    } finally { setEditSaving(false); }
  }

  // ─── Image upload (#715, #1562) ─────────────────────────────────────────
  //
  // The picker is opened from the Edit form; the file it returns is checked here
  // only for what a browser can see (an image, within the size limit) and then
  // posted as it is, as raw bytes, to `POST /platform/nutrition-library/:id/image`.
  // The server converts it to the 1080×1080 WebP master and the 256×256
  // thumbnail — the browser neither resizes nor re-encodes anything.

  function openImagePicker(item: LibraryItem) {
    imageTargetRef.current = item;
    setImageError(null);
    if (imageInputRef.current) {
      // Cleared so picking the same file twice still fires `onChange`.
      imageInputRef.current.value = '';
      imageInputRef.current.click();
    }
  }

  /** `null` when the file may be sent, otherwise the reason it may not. */
  function checkImageFile(file: File): string | null {
    if (!IMAGE_TYPES.includes(file.type)) return t('image_type_required');
    if (file.size > IMAGE_MAX_BYTES) return t('image_too_large', { mb: IMAGE_MAX_BYTES / (1024 * 1024) });
    return null;
  }

  async function handleImageSelected(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    const item = imageTargetRef.current;
    if (!file || !item) return;

    const problem = checkImageFile(file);
    if (problem) {
      // Nothing is sent, so the existing image stays exactly as it is.
      setImageError({ id: item.id, message: problem });
      return;
    }

    setUploadingId(item.id);
    setImageError(null);
    try {
      const token = await getToken();
      const res = await fetch(`/api/proxy/platform/nutrition-library/${item.id}/image`, {
        method: 'POST',
        headers: { 'Content-Type': file.type, ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: file,
      });
      if (!res.ok) {
        const json = await res.json().catch(() => ({}));
        throw new Error(json.error ?? t('image_upload_failed'));
      }
      toast(t('image_updated'), 'success');
      await load();
    } catch (err: any) {
      setImageError({ id: item.id, message: err.message ?? t('image_upload_failed') });
    } finally {
      setUploadingId(null);
    }
  }

  async function handleDelete() {
    if (!deleting) return;
    try {
      await apiFetch(`/platform/nutrition-library/${deleting.id}`, { method: 'DELETE' });
      setDeleting(null);
      toast(t('item_deleted'), 'success');
      load();
    } catch (e: any) {
      toast(e.message ?? t('error_generic'));
    }
  }

  const activeFilterCount = categoryFilter.length + qualityFilter.length + (search ? 1 : 0);

  function renderCheckboxes(all: { id: number; slug: string }[], selected: number[], onChange: (ids: number[]) => void, labelFn: (slug: string) => string) {
    return (
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
        {all.map((o) => (
          <label key={o.id} style={qualityCheckboxLabel(selected.includes(o.id))}>
            <input
              type="checkbox"
              checked={selected.includes(o.id)}
              onChange={() => onChange(toggleId(selected, o.id))}
              style={{ marginRight: 6 }}
            />
            {labelFn(o.slug)}
          </label>
        ))}
      </div>
    );
  }

  function renderInlineForm(
    form: EditForm,
    setForm: (f: EditForm) => void,
    error: string | null,
    saving: boolean,
    onCancel: () => void,
    onSave: () => void,
    saveLabel: string,
    autoFocusRef?: React.RefObject<HTMLInputElement>,
    /**
     * The food being edited, or null while creating one. The Media section needs
     * it: `POST /platform/nutrition-library/:id/image` uploads against an existing
     * row, so a food that does not exist yet has nothing to upload to.
     */
    item?: LibraryItem | null,
  ) {
    return (
      <div style={{ padding: '16px 20px' }}>
        <div style={{ marginBottom: 12 }}>
          <label style={inlineLabelStyle}>{t('label_name')} *</label>
          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
            <input
              ref={autoFocusRef}
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              placeholder={t('name_placeholder')}
              style={{ ...inlineInputStyle, flex: 1 }}
              autoFocus={!autoFocusRef}
            />
            <GlobeButton label={t('translations_open', { field: t('label_name') })} onClick={() => setLangModal({ field: 'name', form, setForm })} />
          </div>
        </div>
        <div style={{ marginBottom: 12 }}>
          <label style={inlineLabelStyle}>{t('label_description')}</label>
          <div style={{ display: 'flex', alignItems: 'flex-start', gap: 4 }}>
            <textarea
              value={form.description}
              onChange={(e) => setForm({ ...form, description: e.target.value })}
              placeholder={t('description_placeholder')}
              rows={3}
              style={{ ...inlineInputStyle, resize: 'vertical', flex: 1 }}
            />
            <GlobeButton label={t('translations_open', { field: t('label_description') })} onClick={() => setLangModal({ field: 'description', form, setForm })} />
          </div>
        </div>
        <div style={{ marginBottom: 12 }}>
          <label style={inlineLabelStyle}>{t('label_categories')} *</label>
          {renderCheckboxes(allCategories, form.categoryIds, (ids) => setForm({ ...form, categoryIds: ids }), categoryLabel)}
        </div>
        <div style={{ marginBottom: 12 }}>
          <label style={inlineLabelStyle}>{t('nutritional_qualities_label')}</label>
          {renderCheckboxes(allQualities, form.qualityIds, (ids) => setForm({ ...form, qualityIds: ids }), qualityLabel)}
        </div>
        {/* #799 §17: the image is uploaded and replaced here — the expanded card
            shows it read-only. The upload posts against an existing row, so while
            creating a food there is only the hint. */}
        <div style={{ marginBottom: 12 }}>
          <label style={inlineLabelStyle}>{t('label_media')}</label>
          {item ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, alignItems: 'flex-start' }}>
              <div style={imageFrameStyle}>
                {item.image_url ? (
                  /* eslint-disable-next-line @next/next/no-img-element */
                  <img
                    // The key is deterministic, so a replacement reuses the
                    // URL — `modified_at` busts the browser's cache.
                    src={`${item.image_url}?v=${encodeURIComponent(item.modified_at ?? item.created_at)}`}
                    alt={item.display_name ?? item.name}
                    style={{ width: '100%', height: '100%', objectFit: 'contain', display: 'block' }}
                  />
                ) : (
                  <span style={{ color: '#9ca3af', fontSize: 12, textAlign: 'center', padding: 8 }}>{t('no_image')}</span>
                )}
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxWidth: 360 }}>
                <button
                  type="button"
                  onClick={() => openImagePicker(item)}
                  disabled={uploadingId === item.id}
                  style={{ ...primaryBtnSmall(), alignSelf: 'flex-start' }}
                >
                  {uploadingId === item.id ? t('uploading') : t('upload_image')}
                </button>
                <p style={{ margin: 0, fontSize: 12, color: '#888' }}>
                  {t('image_hint')}
                </p>
                {imageError?.id === item.id && (
                  <p style={{ margin: 0, fontSize: 12.5, color: '#c0392b' }}>{imageError.message}</p>
                )}
              </div>
            </div>
          ) : (
            <p style={{ margin: 0, fontSize: 12, color: '#888' }}>
              {t('image_after_create')}
            </p>
          )}
        </div>
        {error && <p style={{ color: '#c0392b', fontSize: 13, margin: '0 0 8px' }}>{error}</p>}
        <div style={inlineActionsRowStyle}>
          <button onClick={onCancel} style={btnSmall('#888')}>{t('cancel')}</button>
          <button onClick={onSave} disabled={saving} style={btnSmall()}>{saving ? t('saving') : saveLabel}</button>
        </div>
      </div>
    );
  }

  const columns: Column<LibraryItem>[] = [
    { header: t('label_name'), sortKey: 'name', mobile: 'name', title: (item) => item.display_name ?? item.name, render: (item) => (
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
          <FoodThumbnail imageUrl={item.image_url} version={item.modified_at ?? item.created_at}
            label={item.display_name ?? item.name}
            onClick={() => setImageTarget({ name: item.display_name ?? item.name, imageUrl: item.image_url, version: item.modified_at ?? item.created_at, description: (item as { display_description?: string | null }).display_description ?? item.description })} />
          <strong>{item.display_name ?? item.name}</strong>
        </span>
      ) },
    {
      header: t('label_categories'),
      mobile: 'secondary',
      render: (item) => (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
          {item.categories.map((c) => <span key={c.id} style={categoryChipStyle}>{categoryLabel(c.slug)}</span>)}
        </div>
      ),
    },
    {
      header: t('col_qualities'),
      mobile: 'secondary',
      render: (item) => item.qualities.length > 0 ? (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
          {item.qualities.map((q) => <span key={q.id} style={qualityChipStyle}>{qualityLabel(q.slug)}</span>)}
        </div>
      ) : <span style={{ color: 'var(--text-muted, #9ca3af)', fontSize: 13 }}>—</span>,
    },
    { header: t('col_status'), width: 100, mobile: 'keep', render: (item) => <StatusBadge status={item.status} label={item.status === 'deleted' ? t('status_deleted') : t('status_active')} /> },
    {
      header: '', width: 40, mobile: 'actions',
      // #799 §8: Details is the read-only modal (audit information), Edit the form.
      // Expanding the row is a third, separate interaction.
      //
      // A deleted food keeps Details — that is where Deleted At / Deleted By are
      // shown (§13), and it is the one item whose deletion there is something to
      // read. Edit and Delete stay hidden for it, as they were.
      render: (item) => (
        <ContextMenu items={[
          { kind: 'details' as const, label: t('details'), onClick: () => setDetailItem(item) },
          ...(item.status !== 'deleted' ? [
            { kind: 'edit' as const, label: t('edit'), onClick: () => openInlineEdit(item) },
            { kind: 'delete' as const, label: t('delete'), danger: true, onClick: () => setDeleting(item) },
          ] : []),
        ]} />
      ),
    },
  ];

  return (
    <div>
      <FoodImageModal target={imageTarget} onClose={() => setImageTarget(null)} />
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 20, flexWrap: 'wrap', gap: 12 }}>
        <h1 style={{ margin: 0 }}>{tCommon('nav.base_nutrition_library')}</h1>
        {/* The Foods tab's own `+ Add`; the goals tab renders its own (§7). */}
        {tab === 'foods' && (
          <button style={btnStyle()} onClick={openInlineNew} disabled={creating}>{t('add_new')}</button>
        )}
      </div>

      {/* #3731 stage 3: a platform page for a superadmin, who sees every tab. */}
      <LibraryTabs tabs={LIBRARY_TABS} active={tab} onChange={setTab} label={(key) => tGoals(key as any)} />

      {/* The Base Nutrition Goals tab. Base Personal Goals is its own Cordel
          section since #948 (§5), rendering this same component. */}
      {isGoalTab(tab) && (
        <GoalLibrarySection
          kind={tab}
          scope="platform"
          /* Every row here is the platform's and this page is `requireSuperadmin`
             on both sides, so there is no read-only role to gate against. */
          canWrite
          label={(key) => tGoals(key as any)}
        />
      )}

      {/* The Foods tab — this page's own body, left at its original indentation so
          the diff that wrapped it stays readable. */}
      {tab === 'foods' && (
      <>
      <div style={{ display: 'flex', gap: 10, alignItems: 'center', marginBottom: 16, flexWrap: 'wrap' }}>
        <input
          value={searchInput}
          onChange={(e) => setSearchInput(e.target.value)}
          placeholder={t('search_placeholder')}
          style={searchInputStyle}
        />
        <MultiSelectFilter
          label={t('filter_category')}
          options={allCategories.map((c) => ({ value: String(c.id), label: categoryLabel(c.slug) }))}
          selected={categoryFilter}
          onChange={setCategoryFilter}
        />
        <MultiSelectFilter
          label={t('filter_qualities')}
          options={allQualities.map((q) => ({ value: String(q.id), label: qualityLabel(q.slug) }))}
          selected={qualityFilter}
          onChange={setQualityFilter}
        />
        <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 14, cursor: 'pointer' }}>
          <input type="checkbox" checked={showDeleted} onChange={(e) => setShowDeleted(e.target.checked)} />
          {t('show_deleted')}
        </label>
        {activeFilterCount > 0 && (
          <button onClick={clearFilters} style={{ ...btnStyle('#888'), padding: '8px 14px' }}>{t('clear_filters')}</button>
        )}
      </div>

      {creating && (
        <div style={cardStyle(true)}>
          {renderInlineForm(newForm, setNewForm, newError, newSaving, () => setCreating(false), saveInlineNew, t('create'), newNameRef)}
        </div>
      )}

      <DataTable
        columns={columns}
        sort={sort}
        onSort={toggleSort}
        rows={items}
        rowKey={(item) => item.id}
        loading={loading}
        loadingText={t('loading')}
        emptyText={t('empty_filtered')}
        renderExpanded={(item) => (
          editingId === item.id ? (
            renderInlineForm(editForm, setEditForm, editError, editSaving, cancelEdit, () => handleInlineSave(item), t('save'), undefined, item)
          ) : (
            /* #799 §1–§7: expanding reads. The complete food, strictly read-only,
               with no image control and no Edit affordance — `⋮ → Edit` is the only
               way in. Audit information lives in `⋮ → Details`, not here. */
            <NutritionItemReadOnlyView
              item={item}
              allCategories={allCategories}
              allQualities={allQualities}
              onOpenTranslations={(field) => setLangModal({ field, item })}
            />
          )
        )}
        expandedRowKeys={new Set([...expanded, ...(editingId !== null ? [editingId] : [])])}
        onToggleExpand={(item) => toggleExpand(item.id)}
        clickRowToExpand
      />

      <NutritionFieldTranslations
        field={langModal?.field ?? null}
        baseValue={langModal ? (langModal.item ? (langModal.field === 'name' ? langModal.item.name : langModal.item.description ?? '') : langModal.form![langModal.field]) : ''}
        translations={langModal ? (langModal.item
          ? (langModal.field === 'name' ? langModal.item.translations : langModal.item.description_translations) ?? {}
          : (langModal.field === 'name' ? langModal.form!.translations : langModal.form!.descriptionTranslations)) : {}}
        locales={translatableLocales}
        localeLabel={localeLabel}
        readOnly={langModal?.item !== undefined}
        onClose={() => setLangModal(null)}
        onSave={(base, tr) => {
          if (langModal?.form) {
            const f = langModal.form;
            langModal.setForm!(langModal.field === 'name'
              ? { ...f, name: base, translations: tr }
              : { ...f, description: base, descriptionTranslations: tr });
          }
          setLangModal(null);
        }}
      />

      {/* One picker for the page: `openImagePicker()` points it at a food. */}
      <input
        ref={imageInputRef}
        type="file"
        accept={IMAGE_TYPES.join(',')}
        onChange={handleImageSelected}
        style={{ display: 'none' }}
      />

      {detailItem && (
        <NutritionItemDetailsModal item={detailItem} scope="platform" onClose={() => setDetailItem(null)} />
      )}

      <ConfirmDialog
        open={deleting !== null}
        message={t('delete_confirm', { name: deleting?.name ?? '' })}
        confirmLabel={t('delete')}
        cancelLabel={t('cancel')}
        onConfirm={handleDelete}
        onCancel={() => setDeleting(null)}
      />
      </>
      )}
    </div>
  );
}

/**
 * Trim every locale and drop the blanks: an empty field means "no translation",
 * which the API stores as a missing row so the base name shows instead.
 */
function trimmedTranslations(translations: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [locale, name] of Object.entries(translations)) {
    const trimmed = (name ?? '').trim();
    if (trimmed) out[locale] = trimmed;
  }
  return out;
}

/**
 * What the picker offers and the browser checks before sending (#1562). The
 * server judges the bytes themselves and converts whatever it decodes to the
 * 1080×1080 WebP master and 256×256 thumbnail, so these are a courtesy, not the
 * boundary. 10 MB is the API's default `EXERCISE_IMAGE_MAX_MB`.
 */
const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
const IMAGE_MAX_BYTES = 10 * 1024 * 1024;

/**
 * A 1:1 frame for the food image. The checkerboard is what makes a transparent
 * background legible as transparency rather than as white, and `objectFit:
 * contain` keeps the square undistorted whatever the frame's size.
 */
const imageFrameStyle: React.CSSProperties = {
  width: 160,
  height: 160,
  flexShrink: 0,
  borderRadius: 8,
  border: '1px solid var(--card-border, #e5e7eb)',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  overflow: 'hidden',
  backgroundColor: '#fff',
  backgroundImage:
    'linear-gradient(45deg, #eee 25%, transparent 25%), linear-gradient(-45deg, #eee 25%, transparent 25%),'
    + ' linear-gradient(45deg, transparent 75%, #eee 75%), linear-gradient(-45deg, transparent 75%, #eee 75%)',
  backgroundSize: '16px 16px',
  backgroundPosition: '0 0, 0 8px, 8px -8px, -8px 0px',
};

const searchInputStyle: React.CSSProperties = {
  padding: '9px 12px', borderRadius: 6, border: '1px solid #ccc', fontSize: 14, minWidth: 220,
};

const qualityChipStyle: React.CSSProperties = {
  background: 'var(--badge-bg, #eff6ff)',
  border: '1px solid var(--badge-border, #bfdbfe)',
  color: 'var(--badge-text, #1d4ed8)',
  borderRadius: 12,
  padding: '2px 10px',
  fontSize: 12,
  fontWeight: 500,
};

const categoryChipStyle: React.CSSProperties = {
  background: '#f0fdf4', border: '1px solid #bbf7d0', borderRadius: 12,
  padding: '2px 10px', fontSize: 12, fontWeight: 500, color: '#15803d',
};

function qualityCheckboxLabel(checked: boolean): React.CSSProperties {
  return {
    display: 'flex',
    alignItems: 'center',
    padding: '4px 12px',
    borderRadius: 12,
    border: `1px solid ${checked ? 'var(--badge-border, #bfdbfe)' : 'var(--card-border, #e5e7eb)'}`,
    background: checked ? 'var(--badge-bg, #eff6ff)' : 'transparent',
    color: checked ? 'var(--badge-text, #1d4ed8)' : 'inherit',
    cursor: 'pointer',
    fontSize: 13,
    fontWeight: 500,
    userSelect: 'none',
  };
}

const cardStyle = (highlighted: boolean): React.CSSProperties => ({
  ...cardSurfaceStyle,
  ...(highlighted ? { border: '1.5px solid #4b45c6' } : {}),
  overflow: 'hidden',
  marginBottom: 12,
});

const inlineLabelStyle: React.CSSProperties = {
  display: 'block', fontSize: 12.5, fontWeight: 600, color: '#555', marginBottom: 4,
};

const inlineInputStyle: React.CSSProperties = {
  width: '100%', padding: '8px 10px', borderRadius: 6, border: '1px solid #ccc',
  fontSize: 14, boxSizing: 'border-box', background: '#fff',
};
