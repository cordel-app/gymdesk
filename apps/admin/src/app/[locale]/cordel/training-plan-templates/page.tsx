'use client';

import React, { useEffect, useRef, useState, useCallback } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { useApiClient } from '@/lib/apiClient';
import { useWorkoutTemplateLocales } from '../../workout-templates/WorkoutTemplateTextFields';
import { formatGymDate } from '@/lib/gymFormat';
import { useGymFormatSettings } from '@/lib/useGymFormatSettings';
import { useToast } from '@/components/Toast';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { type ContextMenuItem } from '@/components/ContextMenu';
import { FilterBar, FilterField, filterControlStyle } from '@/components/FilterBar';
import { CardGrid } from '@/components/CardGrid';
import { ExerciseViewToggle, useExerciseViewMode } from '@/components/exercises/ExerciseViewToggle';
import { primaryBtnStyle } from '@/components/ui';
import {
  LIST_GRID_ROW_CLASS, LIST_MIN_WIDTH_CLASS,
  listScrollerClass,
} from '@/components/listChrome';
import { TrainingPlanTemplateCard } from '../../training-plan-templates/TrainingPlanTemplateCard';
import {
  CELL_CLASS, LIST_COLUMNS, LIST_COLUMN_GAP, LIST_GRID_COLUMNS, LIST_MIN_WIDTH, ROW_PADDING_X,
} from '../../training-plan-templates/TemplateRowCells';
import { InlineNewTemplateCard, TemplateCard } from '../../training-plan-templates/TemplateEditorRow';
import { BASE_TREE_ENDPOINTS, type Hierarchy } from '../../training-plan-templates/TrainingPlanTree';
import {
  EMPTY_TEMPLATE_FORM, templateFormFromRow, templatePayload,
  type TemplateForm,
  DEFAULT_TEMPLATE_SORT, templateColumnSortKey, type TrainingPlanTemplateSortKey,
} from '../../training-plan-templates/trainingPlanTemplateList';
import { appendListSortParams, nextSort, type ListSort } from '@/lib/listSort';
import { SortableHeaderLabel, headerAriaSort, sortableHeaderBandStyle } from '@/components/SortableHeader';

const API_BASE = '/platform/training-plan-templates';

interface BaseTemplate {
  id: number;
  gym_id: null;
  name: string;
  description: string | null;
  num_days: number;
  status: 'active' | 'inactive' | 'draft' | 'deleted';
  workout_count: number;
  created_at: string;
  created_by: string | null;
}

interface PaginatedResponse {
  items: BaseTemplate[];
  total: number;
}

/**
 * #3334 stage 2: the Base list wears the Exercises listing — title + action, a
 * search bar, the Cards/List toggle and the gym list's own column declaration
 * (Days in place of Primary Muscles). Every row here is a System template, so
 * the Source column always reads System sourced.
 *
 * #3933: creation, editing and the workout tree are the gym page's own
 * components (`TemplateEditorRow`, `TrainingPlanTree`): `+ New Template` opens
 * the inline card, `⋮ → Edit` the inline form, and an expanded row manages its
 * workouts against the platform routes (`BASE_TREE_ENDPOINTS`).
 */
export default function CordelTrainingPlanTemplatesPage() {
  const t = useTranslations('training_plan_templates');
  const tStatus = useTranslations('status');
  const locale = useLocale();
  const gymFmt = useGymFormatSettings();
  const { apiFetch } = useApiClient();
  // #4011: the languages the Name and Description globes offer.
  const textLocales = useWorkoutTemplateLocales('/platform/training-plan-templates/locales');
  const { toast } = useToast();

  const [data, setData] = useState<PaginatedResponse>({ items: [], total: 0 });
  const [loading, setLoading] = useState(true);
  const [nameInput, setNameInput] = useState('');
  const [nameQuery, setNameQuery] = useState('');
  const [viewMode, setViewMode] = useExerciseViewMode();
  // #3697: the clicked header's column, sorted by the API.
  const [sort, setSort] = useState<ListSort<TrainingPlanTemplateSortKey>>(DEFAULT_TEMPLATE_SORT);
  const toggleSort = (key: TrainingPlanTemplateSortKey) => setSort((current) => nextSort(current, key));

  type InlineNew = { form: TemplateForm; saving: boolean; error: string | null };
  const [inlineNew, setInlineNew] = useState<InlineNew | null>(null);
  const newNameRef = useRef<HTMLInputElement>(null);

  const [editingId, setEditingId] = useState<number | null>(null);
  const [editForm, setEditForm] = useState<TemplateForm>(EMPTY_TEMPLATE_FORM);
  const [editError, setEditError] = useState<string | null>(null);
  const [editSaving, setEditSaving] = useState(false);
  const [statusSavingId, setStatusSavingId] = useState<number | null>(null);

  // Row expansion + per-template lazy-loaded workout tree (the gym page's).
  const [expanded, setExpanded] = useState<Set<number>>(new Set());
  const [hierarchies, setHierarchies] = useState<Record<number, Hierarchy>>({});
  const [hierLoading, setHierLoading] = useState<Set<number>>(new Set());
  const [hierError, setHierError] = useState<Record<number, string>>({});

  const [deleting, setDeleting] = useState<BaseTemplate | null>(null);

  useEffect(() => {
    const id = setTimeout(() => setNameQuery(nameInput.trim()), 300);
    return () => clearTimeout(id);
  }, [nameInput]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (nameQuery) params.set('name', nameQuery);
      appendListSortParams(params, sort);
      setData(await apiFetch<PaginatedResponse>(`${API_BASE}?${params.toString()}`));
    } catch { /* ignore */ } finally { setLoading(false); }
  }, [apiFetch, nameQuery, sort]);

  useEffect(() => { load(); }, [load]);

  function openInlineNew() {
    if (viewMode !== 'list') setViewMode('list');
    setInlineNew({ form: EMPTY_TEMPLATE_FORM, saving: false, error: null });
    setTimeout(() => newNameRef.current?.focus(), 50);
  }

  async function saveInlineNew() {
    if (!inlineNew) return;
    const payload = templatePayload(inlineNew.form);
    if (!payload.ok) { setInlineNew({ ...inlineNew, error: t(payload.errorKey) }); return; }
    setInlineNew({ ...inlineNew, saving: true, error: null });
    try {
      await apiFetch(API_BASE, { method: 'POST', body: JSON.stringify(payload.body) });
      setInlineNew(null);
      toast(t('created'), 'success');
      load();
    } catch (e: any) {
      setInlineNew({ ...inlineNew, saving: false, error: e.message ?? t('error_generic') });
    }
  }

  function startEdit(tpl: BaseTemplate) {
    // The editor and the workout tree live in the List view.
    if (viewMode !== 'list') setViewMode('list');
    setEditingId(tpl.id);
    setEditForm(templateFormFromRow(tpl));
    setEditError(null);
    setExpanded((prev) => new Set([...prev, tpl.id]));
    loadHierarchy(tpl.id);
  }

  // #4257 stage 3: a status chosen on the read-only card, persisted at once
  // through the existing PUT with a status-only body (every rule it applies holds).
  async function persistStatus(id: number, next: string) {
    setStatusSavingId(id);
    try {
      await apiFetch(`${API_BASE}/${id}`, { method: 'PUT', body: JSON.stringify({ status: next }) });
      load();
    } catch (err: any) {
      toast(err.message ?? t('error_generic'));
    } finally {
      setStatusSavingId(null);
    }
  }

  async function saveEdit() {
    const payload = templatePayload(editForm);
    if (!payload.ok) { setEditError(t(payload.errorKey)); return; }
    setEditSaving(true); setEditError(null);
    try {
      await apiFetch(`${API_BASE}/${editingId}`, { method: 'PUT', body: JSON.stringify(payload.body) });
      setEditingId(null);
      toast(t('updated'), 'success');
      load();
    } catch (e: any) {
      setEditError(e.message ?? t('error_generic'));
    } finally { setEditSaving(false); }
  }

  async function loadHierarchy(id: number, opts: { retry?: boolean } = {}) {
    if (hierLoading.has(id)) return;
    if (hierarchies[id] && !opts.retry) return;
    setHierError((prev) => {
      if (!(id in prev)) return prev;
      const next = { ...prev }; delete next[id]; return next;
    });
    setHierLoading((prev) => new Set(prev).add(id));
    try {
      const h = await apiFetch<Hierarchy>(`${API_BASE}/${id}/hierarchy`);
      setHierarchies((prev) => ({ ...prev, [id]: h }));
    } catch (e: any) {
      setHierError((prev) => ({ ...prev, [id]: e.message ?? t('hierarchy_error') }));
      toast(e.message ?? t('hierarchy_error'));
    } finally {
      setHierLoading((prev) => { const next = new Set(prev); next.delete(id); return next; });
    }
  }

  async function refetchBranch(id: number) {
    try {
      const h = await apiFetch<Hierarchy>(`${API_BASE}/${id}/hierarchy`);
      setHierarchies((prev) => ({ ...prev, [id]: h }));
      load();
    } catch (e: any) {
      toast(e.message ?? t('error_generic'));
    }
  }

  function toggleExpand(tpl: BaseTemplate) {
    if (editingId === tpl.id) return;
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(tpl.id)) next.delete(tpl.id); else next.add(tpl.id);
      return next;
    });
    if (!expanded.has(tpl.id)) loadHierarchy(tpl.id);
  }

  async function handleDelete() {
    if (!deleting) return;
    try {
      await apiFetch(`${API_BASE}/${deleting.id}`, { method: 'DELETE' });
      if (editingId === deleting.id) setEditingId(null);
      setExpanded((prev) => { const next = new Set(prev); next.delete(deleting.id); return next; });
      setDeleting(null);
      toast(t('deleted'), 'success');
      load();
    } catch (e: any) {
      toast(e.message ?? t('error_generic'));
    }
  }

  function menuItems(tpl: BaseTemplate): ContextMenuItem[] {
    return [
      {
        kind: 'edit' as const,
        label: t('edit'),
        onClick: () => startEdit(tpl),
      },
      { kind: 'delete' as const, label: t('delete'), danger: true, onClick: () => setDeleting(tpl) },
    ];
  }

  function renderRow(tpl: BaseTemplate) {
    return (
      <TemplateCard
        textLocales={textLocales}
        key={tpl.id}
        template={tpl}
        expanded={expanded.has(tpl.id)}
        editing={editingId === tpl.id}
        editForm={editForm}
        editError={editError}
        editSaving={editSaving}
        hierarchy={hierarchies[tpl.id] ?? null}
        hierLoading={hierLoading.has(tpl.id)}
        hierError={hierError[tpl.id] ?? null}
        onRetryHierarchy={() => loadHierarchy(tpl.id, { retry: true })}
        canWrite
        locale={locale}
        t={t}
        tStatus={tStatus}
        fmtDate={(iso) => formatGymDate(iso, gymFmt)}
        onToggleExpand={() => toggleExpand(tpl)}
        menuItems={menuItems(tpl)}
        onEditFormChange={setEditForm}
        onSave={saveEdit}
        onCancel={() => { setEditingId(null); setEditError(null); }}
        onChanged={() => refetchBranch(tpl.id)}
        onStatusChange={(next) => persistStatus(tpl.id, next)}
        statusSaving={statusSavingId === tpl.id}
        treeEndpoints={BASE_TREE_ENDPOINTS}
      />
    );
  }

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 20, gap: 12, flexWrap: 'wrap' }}>
        <h1 style={{ margin: 0 }}>{t('base_title')}</h1>
        <button style={primaryBtnStyle()} onClick={openInlineNew} disabled={inlineNew !== null}>{t('base_add')}</button>
      </div>

      <FilterBar>
        <FilterField label={t('filter_search')} htmlFor="base-tpt-search">
          <input
            id="base-tpt-search"
            type="search"
            value={nameInput}
            onChange={(e) => setNameInput(e.target.value)}
            placeholder={t('filter_name')}
            style={filterControlStyle}
          />
        </FilterField>
        <div style={{ marginLeft: 'auto' }}>
          <ExerciseViewToggle value={viewMode} onChange={setViewMode} />
        </div>
      </FilterBar>

      {loading ? (
        <p style={{ color: '#888' }}>{t('loading')}</p>
      ) : data.items.length === 0 && inlineNew === null ? (
        <p style={{ color: '#9ca3af' }}>{t('base_empty')}</p>
      ) : viewMode === 'cards' && inlineNew === null ? (
        <CardGrid>
          {data.items.map((tpl) => (
            <TrainingPlanTemplateCard key={tpl.id} template={tpl} menuItems={menuItems(tpl)} />
          ))}
        </CardGrid>
      ) : (
        <div className={listScrollerClass('collapse')} style={{ overflowX: 'auto' }}>
          <div className={LIST_MIN_WIDTH_CLASS} style={{ minWidth: LIST_MIN_WIDTH }}>
            <div className={LIST_GRID_ROW_CLASS} style={headerBandStyle}>
              {LIST_COLUMNS.map((col) => {
                const sortKey = templateColumnSortKey(col.key, 'base');
                return (
                  <span key={col.key} className={CELL_CLASS[col.key]} role="columnheader" aria-sort={headerAriaSort(sort, sortKey)}>
                    {col.labelKey
                      ? <SortableHeaderLabel label={t(col.labelKey)} sortKey={sortKey} sort={sort} onSort={toggleSort} />
                      : null}
                  </span>
                );
              })}
            </div>
            {inlineNew !== null && (
              <InlineNewTemplateCard
                textLocales={textLocales}
                form={inlineNew.form}
                saving={inlineNew.saving}
                error={inlineNew.error}
                nameRef={newNameRef}
                t={t}
                onChange={(form) => setInlineNew({ ...inlineNew, form })}
                onSave={saveInlineNew}
                onCancel={() => setInlineNew(null)}
              />
            )}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {data.items.map(renderRow)}
            </div>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={deleting !== null}
        message={t('base_confirm_delete', { name: deleting?.name ?? '' })}
        confirmLabel={t('delete')}
        cancelLabel={t('cancel')}
        onConfirm={handleDelete}
        onCancel={() => setDeleting(null)}
      />
    </div>
  );
}

const headerBandStyle: React.CSSProperties = {
  display: 'grid', gridTemplateColumns: LIST_GRID_COLUMNS, alignItems: 'center',
  padding: `8px ${ROW_PADDING_X}px`, gap: LIST_COLUMN_GAP,
  // #3697: the Billing Events header's type and hairline.
  ...sortableHeaderBandStyle,
};
