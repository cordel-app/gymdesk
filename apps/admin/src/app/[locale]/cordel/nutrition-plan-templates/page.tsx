'use client';

import React, { useEffect, useState, useCallback } from 'react';
import { useTranslations } from 'next-intl';
import { useApiClient } from '@/lib/apiClient';
import { useToast } from '@/components/Toast';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { type ContextMenuItem } from '@/components/ContextMenu';
import { FilterBar, FilterField, filterControlStyle } from '@/components/FilterBar';
import { CardGrid } from '@/components/CardGrid';
import { ExerciseViewToggle, useExerciseViewMode } from '@/components/exercises/ExerciseViewToggle';
import { primaryBtnStyle } from '@/components/ui';
import type { Hierarchy } from '../../nutrition/nutrition-plan-templates/NutritionPlanTree';
import { NutritionPlanTemplateCard } from '../../nutrition/nutrition-plan-templates/NutritionPlanTemplateCard';
import {
  NutritionPlanTemplateListFrame, NutritionPlanTemplateNewCard, NutritionPlanTemplateRow,
  type NutritionPlanTemplateRowData,
} from '../../nutrition/nutrition-plan-templates/NutritionPlanTemplateRows';
import {
  EMPTY_TEMPLATE_FORM, templateFormFromRow, templatePayload,
  type TemplateForm,
  DEFAULT_NUTRITION_PLAN_TEMPLATE_SORT, type NutritionPlanTemplateSortKey,
} from '../../nutrition/nutrition-plan-templates/nutritionPlanTemplateList';
import { appendListSortParams, nextSort, type ListSort } from '@/lib/listSort';
import { useWorkoutTemplateLocales } from '../../workout-templates/WorkoutTemplateTextFields';

const API_BASE = '/platform/nutrition-plan-templates';

interface BaseTemplate extends NutritionPlanTemplateRowData {
  gym_id: null;
  status: 'active' | 'inactive' | 'draft' | 'deleted';
  day_count: number;
  modified_at: string | null;
}

/** The statuses a Base template offers, in the order its dropdown listed them. */
const BASE_STATUSES = ['draft', 'active', 'inactive'] as const;

const BASE_EMPTY_FORM: TemplateForm = { ...EMPTY_TEMPLATE_FORM, status: 'draft' };

/**
 * #4433: Cordel's Base Nutrition Plan Templates render the gym list's own rows
 * (`NutritionPlanTemplateRows.tsx`): the same header band, expanded card,
 * Status toggle and plan tree, and the same inline create card and inline Edit
 * form (no modal). What stays the Base list's own is its endpoint, its status
 * order and its actions (Edit and Delete). The plan tree is editable in Edit
 * mode only, as on the gym list; a Base template has no edit session, so a
 * change to its plan is saved as it is made and Cancel discards the form's
 * fields only.
 */
export default function CordelNutritionPlanTemplatesPage() {
  const t = useTranslations('nutrition_plan_templates');
  const { apiFetch } = useApiClient();
  // #4014: the languages the Name, Description and Member Notes globes offer.
  const textLocales = useWorkoutTemplateLocales('/platform/nutrition-plan-templates/locales');
  const { toast } = useToast();

  const [templates, setTemplates] = useState<BaseTemplate[]>([]);
  const [loading, setLoading] = useState(true);
  const [nameInput, setNameInput] = useState('');
  const [nameQuery, setNameQuery] = useState('');
  // #3697: the clicked header's column, sorted by the API.
  const [sort, setSort] = useState<ListSort<NutritionPlanTemplateSortKey>>(DEFAULT_NUTRITION_PLAN_TEMPLATE_SORT);
  const toggleSort = (key: NutritionPlanTemplateSortKey) => setSort((current) => nextSort(current, key));
  const [viewMode, setViewMode] = useExerciseViewMode();

  // Row expansion + lazy hierarchy cache (the gym list's shape).
  const [expanded, setExpanded] = useState<Set<number>>(new Set());
  const [hierarchies, setHierarchies] = useState<Record<number, Hierarchy>>({});
  const [hierLoading, setHierLoading] = useState<Set<number>>(new Set());

  // Inline create card
  const [pendingNew, setPendingNew] = useState(false);
  const [pendingNewForm, setPendingNewForm] = useState<TemplateForm>(BASE_EMPTY_FORM);
  const [pendingNewSaving, setPendingNewSaving] = useState(false);
  const [pendingNewError, setPendingNewError] = useState<string | null>(null);

  // Inline editing
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editForm, setEditForm] = useState<TemplateForm>(BASE_EMPTY_FORM);
  const [editError, setEditError] = useState<string | null>(null);
  const [editSaving, setEditSaving] = useState(false);
  const [statusSavingId, setStatusSavingId] = useState<number | null>(null);

  // Unsaved-changes guard
  const [pendingAction, setPendingAction] = useState<(() => void) | null>(null);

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
      setTemplates(await apiFetch<BaseTemplate[]>(`${API_BASE}?${params.toString()}`));
    } catch { /* ignore */ } finally { setLoading(false); }
  }, [apiFetch, nameQuery, sort]);

  useEffect(() => { load(); }, [load]);

  function guardUnsaved(action: () => void) {
    if (editingId !== null || pendingNew) setPendingAction(() => action);
    else action();
  }

  function cancelPendingNew() {
    setPendingNew(false);
    setPendingNewForm(BASE_EMPTY_FORM);
    setPendingNewError(null);
  }

  async function loadHierarchy(id: number) {
    if (hierarchies[id] || hierLoading.has(id)) return;
    setHierLoading((prev) => new Set(prev).add(id));
    try {
      const h = await apiFetch<Hierarchy>(`${API_BASE}/${id}/hierarchy`);
      setHierarchies((prev) => ({ ...prev, [id]: h }));
    } catch (e: any) {
      toast(e.message ?? t('hierarchy_failed'));
    } finally {
      setHierLoading((prev) => { const next = new Set(prev); next.delete(id); return next; });
    }
  }

  const refetchBranch = useCallback(async (id: number) => {
    try {
      const h = await apiFetch<Hierarchy>(`${API_BASE}/${id}/hierarchy`);
      setHierarchies((prev) => ({ ...prev, [id]: h }));
    } catch (e: any) {
      toast(e.message ?? t('error_generic'));
    }
  }, [apiFetch]);

  function toggleExpand(tpl: BaseTemplate) {
    const isExpanded = expanded.has(tpl.id);
    if (isExpanded && editingId === tpl.id) {
      guardUnsaved(() => {
        leaveEdit();
        setExpanded((prev) => { const next = new Set(prev); next.delete(tpl.id); return next; });
      });
      return;
    }
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(tpl.id)) next.delete(tpl.id); else next.add(tpl.id);
      return next;
    });
    if (!isExpanded) loadHierarchy(tpl.id);
  }

  function startEdit(tpl: BaseTemplate) {
    // The editor and the plan tree live in the List view.
    if (viewMode !== 'list') setViewMode('list');
    setEditingId(tpl.id);
    setEditForm(templateFormFromRow(tpl));
    setEditError(null);
    if (!expanded.has(tpl.id)) {
      setExpanded((prev) => { const next = new Set(prev); next.add(tpl.id); return next; });
    }
    refetchBranch(tpl.id);
  }

  function leaveEdit() {
    setEditingId(null);
    setEditForm(BASE_EMPTY_FORM);
    setEditError(null);
  }

  async function saveEdit() {
    if (editingId === null) return;
    const payload = templatePayload(editForm);
    if (!payload.ok) { setEditError(t(payload.errorKey)); return; }
    setEditSaving(true); setEditError(null);
    try {
      await apiFetch(`${API_BASE}/${editingId}`, { method: 'PUT', body: JSON.stringify(payload.body) });
      toast(t('updated'), 'success');
      leaveEdit();
      load();
    } catch (e: any) {
      setEditError(e.message ?? t('error_generic'));
    } finally { setEditSaving(false); }
  }

  async function savePendingNew() {
    const payload = templatePayload(pendingNewForm);
    if (!payload.ok) { setPendingNewError(t(payload.errorKey)); return; }
    setPendingNewSaving(true); setPendingNewError(null);
    try {
      await apiFetch(API_BASE, { method: 'POST', body: JSON.stringify(payload.body) });
      cancelPendingNew();
      toast(t('created'), 'success');
      load();
    } catch (e: any) {
      setPendingNewError(e.message ?? t('error_generic'));
    } finally { setPendingNewSaving(false); }
  }

  // #4257 stage 4: the expanded card's Status toggle persists at once through the
  // existing PUT with a status-only body (every rule it applies holds).
  async function persistStatus(id: number, next: string) {
    setStatusSavingId(id);
    try {
      await apiFetch(`${API_BASE}/${id}`, { method: 'PUT', body: JSON.stringify({ status: next }) });
      load();
    } catch (e: any) {
      toast(e.message ?? t('error_generic'));
    } finally {
      setStatusSavingId(null);
    }
  }

  async function handleDelete() {
    if (!deleting) return;
    try {
      await apiFetch(`${API_BASE}/${deleting.id}`, { method: 'DELETE' });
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
      { kind: 'edit' as const, label: t('edit'), onClick: () => guardUnsaved(() => startEdit(tpl)) },
      { kind: 'delete' as const, label: t('delete'), danger: true, onClick: () => guardUnsaved(() => setDeleting(tpl)) },
    ];
  }

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 20, gap: 12, flexWrap: 'wrap' }}>
        <h1 style={{ margin: 0 }}>{t('base_title')}</h1>
        <button
          style={primaryBtnStyle()}
          onClick={() => guardUnsaved(() => {
            if (viewMode !== 'list') setViewMode('list');
            setPendingNewForm(BASE_EMPTY_FORM); setPendingNewError(null); setPendingNew(true);
          })}
        >
          {t('add_new')}
        </button>
      </div>

      <FilterBar>
        <FilterField label={t('filter_search')} htmlFor="base-npt-search">
          <input
            id="base-npt-search"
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
        <p style={{ color: 'var(--gd-text-muted, #888)' }}>{t('loading')}</p>
      ) : templates.length === 0 && !pendingNew ? (
        <p style={{ color: 'var(--gd-text-muted, #9ca3af)' }}>{t('base_empty')}</p>
      ) : viewMode === 'cards' ? (
        <CardGrid>
          {templates.map((tpl) => (
            <NutritionPlanTemplateCard key={tpl.id} template={tpl} menuItems={menuItems(tpl)} />
          ))}
        </CardGrid>
      ) : (
        <NutritionPlanTemplateListFrame scope="base" sort={sort} onSort={toggleSort}>
          {pendingNew && (
            <NutritionPlanTemplateNewCard
              form={pendingNewForm}
              statuses={BASE_STATUSES}
              textLocales={textLocales}
              error={pendingNewError}
              saving={pendingNewSaving}
              onFormChange={setPendingNewForm}
              onSave={savePendingNew}
              onCancel={cancelPendingNew}
            />
          )}
          {templates.map((tpl) => (
            <NutritionPlanTemplateRow
              key={tpl.id}
              template={tpl}
              statuses={BASE_STATUSES}
              expanded={expanded.has(tpl.id)}
              editing={editingId === tpl.id}
              editForm={editForm}
              textLocales={textLocales}
              editError={editError}
              editSaving={editSaving}
              hierarchy={hierarchies[tpl.id] ?? null}
              hierLoading={hierLoading.has(tpl.id)}
              canWrite
              menuItems={menuItems(tpl)}
              treeApiBase={API_BASE}
              onToggleExpand={() => toggleExpand(tpl)}
              onEditFormChange={setEditForm}
              onSave={saveEdit}
              onCancel={leaveEdit}
              onChanged={() => refetchBranch(tpl.id)}
              onStatusChange={(next) => persistStatus(tpl.id, next)}
              statusSaving={statusSavingId === tpl.id}
            />
          ))}
        </NutritionPlanTemplateListFrame>
      )}

      <ConfirmDialog
        open={deleting !== null}
        message={t('confirm_delete')}
        confirmLabel={t('delete')}
        cancelLabel={t('cancel')}
        onConfirm={handleDelete}
        onCancel={() => setDeleting(null)}
      />

      {/* Unsaved changes guard */}
      <ConfirmDialog
        open={pendingAction !== null}
        message={t('unsaved_changes')}
        confirmLabel={t('unsaved_discard')}
        cancelLabel={t('cancel')}
        onConfirm={() => {
          const action = pendingAction!;
          setPendingAction(null);
          leaveEdit();
          cancelPendingNew();
          action();
        }}
        onCancel={() => setPendingAction(null)}
      />
    </div>
  );
}
