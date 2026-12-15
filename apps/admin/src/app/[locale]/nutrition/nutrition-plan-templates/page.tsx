'use client';

import React, { useEffect, useRef, useState, useCallback } from 'react';
import { useTranslations, useLocale } from 'next-intl';
import { useRouter, useSearchParams } from 'next/navigation';
import { useApiClient } from '@/lib/apiClient';
import { formatGymDate, type GymFormatSettings } from '@/lib/gymFormat';
import { useGymFormatSettings } from '@/lib/useGymFormatSettings';
import { useGym } from '@/context/GymContext';
import { useModuleAccess } from '@/lib/useModuleAccess';
import { useToast } from '@/components/Toast';
import { CrudModal } from '@/components/CrudModal';
import { ViewAuditLogButton } from '@/components/ViewAuditLogButton';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { StatusBadge } from '@/components/StatusBadge';
import { StatusFilter } from '@/components/StatusFilter';
import { ContextMenu, type ContextMenuItem } from '@/components/ContextMenu';
import { FilterBar, FilterField, filterControlStyle } from '@/components/FilterBar';
import { CardGrid } from '@/components/CardGrid';
import { ExerciseViewToggle, useExerciseViewMode } from '@/components/exercises/ExerciseViewToggle';
import { primaryBtnStyle, readOnlyStyle } from '@/components/ui';
import type { Hierarchy } from './NutritionPlanTree';
import { useWorkoutTemplateLocales } from '../../workout-templates/WorkoutTemplateTextFields';
import {
  NutritionPlanTemplateListFrame, NutritionPlanTemplateNewCard, NutritionPlanTemplateRow,
} from './NutritionPlanTemplateRows';
import { AssignNutritionPlanDialog, AssignedNutritionPlan } from '../AssignNutritionPlanDialog';
import { ImportNutritionPlanTemplatesModal, type ImportTemplatesResult } from './ImportNutritionPlanTemplatesModal';
import { NutritionPlanTemplateCard } from './NutritionPlanTemplateCard';
import {
  EMPTY_TEMPLATE_FORM, canResyncWithSystem, templateFormFromRow,
  templatePayload, templateSource, toNumDays, type TemplateForm,
  DEFAULT_NUTRITION_PLAN_TEMPLATE_SORT, type NutritionPlanTemplateSortKey,
} from './nutritionPlanTemplateList';
import { appendListSortParams, nextSort, type ListSort } from '@/lib/listSort';
import { SortableHeaderLabel } from '@/components/SortableHeader';

export interface NutritionPlanTemplate {
  id: number;
  name: string;
  description: string | null;
  member_notes?: string | null;
  /** #4014: the name, description and member notes in the caller's language, and every language's. */
  display_name?: string | null;
  display_description?: string | null;
  display_member_notes?: string | null;
  translations?: Record<string, string> | null;
  description_translations?: Record<string, { description?: string | null }> | null;
  member_notes_translations?: Record<string, { member_notes?: string | null }> | null;
  status: 'active' | 'inactive' | 'draft';
  day_count: number;
  /** #3333: the number of days the plan covers, 0..7. */
  num_days: number;
  /** #3333: derived by the API — 'system' for a copy of a System template, else 'custom'. */
  source?: 'system' | 'custom';
  cloned_from_id?: number | null;
  gym_id?: string | null;
  created_by: string | null;
  created_at: string;
  modified_at: string | null;
  modified_by: string | null;
  deleted_at: string | null;
  deleted_by: string | null;
  /** #3484: set while the row is the working copy of a Convert to Template, until Save. */
  conversion_pending_at?: string | null;
}

interface ListResponse {
  items: NutritionPlanTemplate[];
  total: number;
  limit: number;
  offset: number;
}

interface CreatedByOption { name: string }

const STATUSES = ['active', 'inactive', 'draft'] as const;
const LIMIT = 20;
const emptyForm: TemplateForm = EMPTY_TEMPLATE_FORM;

export default function NutritionPlanTemplatesPage() {
  const t = useTranslations();
  const locale = useLocale();
  const router = useRouter();
  const searchParams = useSearchParams();
  const { apiFetch } = useApiClient();
  const { activeGymId, activeGym, loading: gymLoading } = useGym();
  const { toast } = useToast();
  // #4014: the languages the Name, Description and Member Notes globes offer.
  const textLocales = useWorkoutTemplateLocales('/nutrition-plan-templates/locales');

  const [rows, setRows] = useState<NutritionPlanTemplate[]>([]);
  const [total, setTotal] = useState(0);
  const [offset, setOffset] = useState(0);
  const [loading, setLoading] = useState(true);

  const [statusFilter, setStatusFilter] = useState('');
  const [nameInput, setNameInput] = useState('');
  const [nameQuery, setNameQuery] = useState('');
  const [createdByFilter, setCreatedByFilter] = useState('');
  const [createdByOptions, setCreatedByOptions] = useState<CreatedByOption[]>([]);
  // #3697: the clicked header's column, sorted by the API.
  const [sort, setSort] = useState<ListSort<NutritionPlanTemplateSortKey>>(DEFAULT_NUTRITION_PLAN_TEMPLATE_SORT);

  // Pending new (inline temp row)
  const [pendingNew, setPendingNew] = useState(false);
  const [pendingNewForm, setPendingNewForm] = useState(emptyForm);
  const [pendingNewSaving, setPendingNewSaving] = useState(false);
  const [pendingNewError, setPendingNewError] = useState<string | null>(null);

  // Inline editing
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editForm, setEditForm] = useState(emptyForm);
  const [editError, setEditError] = useState<string | null>(null);
  const [editSaving, setEditSaving] = useState(false);
  const [statusSavingId, setStatusSavingId] = useState<number | null>(null);

  // Unsaved-changes guard
  const [pendingAction, setPendingAction] = useState<(() => void) | null>(null);

  // Details dialog
  const [detailsTemplate, setDetailsTemplate] = useState<NutritionPlanTemplate | null>(null);

  // Delete confirm
  const [deleting, setDeleting] = useState<NutritionPlanTemplate | null>(null);

  // Assign to member
  const [assigning, setAssigning] = useState<NutritionPlanTemplate | null>(null);

  // #3333 stage 2: Cards by default, the saved choice afterwards (the Exercises toggle).
  const [viewMode, setViewMode] = useExerciseViewMode();
  const [importOpen, setImportOpen] = useState(false);

  // Row expansion + lazy hierarchy cache
  const [expanded, setExpanded] = useState<Set<number>>(new Set());
  const [hierarchies, setHierarchies] = useState<Record<number, Hierarchy>>({});
  const [hierLoading, setHierLoading] = useState<Set<number>>(new Set());

  // #613: impersonation-aware; read-only roles see controls disabled.
  const { canRead, canWrite, readOnlyTitle } = useModuleAccess('NUTRITION');
  useEffect(() => { if (!gymLoading && !canRead) router.replace(`/${locale}`); }, [gymLoading, canRead]);

  useEffect(() => {
    if (editingId === null) return;
    const handler = (e: BeforeUnloadEvent) => { e.preventDefault(); };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [editingId]);

  useEffect(() => {
    const id = setTimeout(() => setNameQuery(nameInput.trim()), 300);
    return () => clearTimeout(id);
  }, [nameInput]);

  const load = useCallback(async () => {
    if (!activeGymId) { setLoading(false); return; }
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (statusFilter) params.set('status', statusFilter);
      if (nameQuery) params.set('name', nameQuery);
      if (createdByFilter) params.set('created_by', createdByFilter);
      appendListSortParams(params, sort);
      params.set('limit', String(LIMIT));
      params.set('offset', String(offset));
      const res = await apiFetch<ListResponse>(`/nutrition-plan-templates?${params.toString()}`);
      setRows(res.items);
      setTotal(res.total);
    } catch (err: any) {
      toast(err.message ?? t('nutrition_plan_templates.error_generic'));
    } finally {
      setLoading(false);
    }
  }, [activeGymId, statusFilter, nameQuery, createdByFilter, sort, offset]);

  useEffect(() => { if (!gymLoading) load(); }, [gymLoading, load]);
  useEffect(() => { setOffset(0); }, [statusFilter, nameQuery, createdByFilter, sort]);

  useEffect(() => {
    if (!activeGymId || gymLoading) return;
    apiFetch<CreatedByOption[]>('/nutrition-plan-templates/created-by-options')
      .then(setCreatedByOptions)
      .catch(() => {});
  }, [activeGymId, gymLoading]);

  function guardUnsaved(action: () => void) {
    if (editingId !== null || pendingNew) setPendingAction(() => action);
    else action();
  }

  function cancelPendingNew() {
    setPendingNew(false);
    setPendingNewForm(emptyForm);
    setPendingNewError(null);
  }

  // #3482: entering Edit mode stores a server-side checkpoint of the plan's
  // content; Cancel restores it and Save drops it. The template's own fields
  // are buffered in `editForm` and only Save writes them.
  async function startEdit(tpl: NutritionPlanTemplate) {
    try {
      await apiFetch(`/nutrition-plan-templates/${tpl.id}/edit-session`, { method: 'POST' });
    } catch (err: any) {
      toast(err.message ?? t('nutrition_plan_templates.error_generic'));
      return;
    }
    // The editor and the plan tree live in the List view.
    if (viewMode !== 'list') setViewMode('list');
    setEditingId(tpl.id);
    setEditForm(templateFormFromRow(tpl));
    setEditError(null);
    if (!expanded.has(tpl.id)) {
      setExpanded((prev) => { const next = new Set(prev); next.add(tpl.id); return next; });
    }
    // Reload the tree either way: the edit session starts from the content the
    // checkpoint holds.
    refetchBranch(tpl.id);
  }

  // #3484: ?convert=<id> (from Assigned Nutrition Plans → Convert to Template) opens the
  // working copy in Edit mode, once; it is shown first even when the page would sort it later.
  const convertHandled = useRef(false);
  useEffect(() => {
    const convertId = Number(searchParams.get('convert'));
    if (convertHandled.current || !convertId || loading || gymLoading || !canWrite) return;
    convertHandled.current = true;
    (async () => {
      try {
        const tpl = await apiFetch<NutritionPlanTemplate>(`/nutrition-plan-templates/${convertId}`);
        if (!tpl.conversion_pending_at) return;
        setRows((prev) => [tpl, ...prev.filter((r) => r.id !== tpl.id)]);
        await startEdit(tpl);
      } catch (err: any) {
        toast(err.message ?? t('nutrition_plan_templates.error_generic'));
      } finally {
        router.replace(`/${locale}/nutrition/nutrition-plan-templates`);
      }
    })();
  }, [loading, gymLoading, canWrite]);

  const isPendingConversion = (id: number | null) =>
    id !== null && !!rows.find((r) => r.id === id)?.conversion_pending_at;

  function leaveEdit() {
    setEditingId(null);
    setEditForm(emptyForm);
    setEditError(null);
  }

  /** Cancel: every change since Edit was entered is discarded (#3482). */
  async function cancelEdit(): Promise<boolean> {
    const id = editingId;
    if (id === null) { leaveEdit(); return true; }
    // #3484: cancelling a conversion discards the working copy; no template is left behind.
    if (isPendingConversion(id)) {
      try {
        await apiFetch(`/nutrition-plan-templates/${id}/conversion`, { method: 'DELETE' });
      } catch (err: any) {
        toast(err.message ?? t('nutrition_plan_templates.error_generic'));
        return false;
      }
      leaveEdit();
      setRows((prev) => prev.filter((r) => r.id !== id));
      setExpanded((prev) => { const next = new Set(prev); next.delete(id); return next; });
      load();
      return true;
    }
    try {
      await apiFetch(`/nutrition-plan-templates/${id}/edit-session/cancel`, { method: 'POST' });
    } catch (err: any) {
      // A session that no longer exists (already restored or saved) has nothing to undo.
      if (err?.body?.code !== 'no_edit_session') {
        toast(err.message ?? t('nutrition_plan_templates.error_generic'));
        return false;
      }
    }
    leaveEdit();
    await refetchBranch(id);
    return true;
  }

  async function saveEdit() {
    const payload = templatePayload(editForm);
    if (!payload.ok) { setEditError(t(`nutrition_plan_templates.${payload.errorKey}`)); return; }
    setEditSaving(true); setEditError(null);
    const body = payload.body;
    try {
      await apiFetch(`/nutrition-plan-templates/${editingId}`, { method: 'PUT', body: JSON.stringify(body) });
      // The checkpoint is only Cancel's; a failure to drop it changes nothing.
      await apiFetch(`/nutrition-plan-templates/${editingId}/edit-session`, { method: 'DELETE' }).catch(() => {});
      // #3484: Save is what creates a converted template.
      if (isPendingConversion(editingId)) {
        await apiFetch(`/nutrition-plan-templates/${editingId}/conversion/complete`, { method: 'POST' });
        toast(t('nutrition_plan_templates.converted'), 'success');
      }
      leaveEdit(); load();
    } catch (err: any) {
      setEditError(err.message ?? t('nutrition_plan_templates.error_generic'));
    } finally { setEditSaving(false); }
  }

  // #4257 stage 4: a status chosen on the read-only card, persisted at once
  // through the existing PUT with a status-only body (every rule it applies holds;
  // outside Edit mode there is no edit session to checkpoint).
  async function persistStatus(id: number, next: string) {
    setStatusSavingId(id);
    try {
      await apiFetch(`/nutrition-plan-templates/${id}`, { method: 'PUT', body: JSON.stringify({ status: next }) });
      load();
    } catch (err: any) {
      toast(err.message ?? t('nutrition_plan_templates.error_generic'));
    } finally {
      setStatusSavingId(null);
    }
  }

  async function savePendingNew() {
    const payload = templatePayload(pendingNewForm);
    if (!payload.ok) { setPendingNewError(t(`nutrition_plan_templates.${payload.errorKey}`)); return; }
    setPendingNewSaving(true); setPendingNewError(null);
    const body = payload.body;
    try {
      await apiFetch('/nutrition-plan-templates', { method: 'POST', body: JSON.stringify(body) });
      setPendingNew(false); setPendingNewForm(emptyForm); load();
    } catch (err: any) { setPendingNewError(err.message ?? t('nutrition_plan_templates.error_generic')); }
    finally { setPendingNewSaving(false); }
  }

  async function handleDuplicate(tpl: NutritionPlanTemplate) {
    try {
      await apiFetch(`/nutrition-plan-templates/${tpl.id}/duplicate`, { method: 'POST' });
      toast(t('nutrition_plan_templates.duplicated'), 'success');
      load();
    } catch (err: any) {
      toast(err.message ?? t('nutrition_plan_templates.error_generic'));
    }
  }

  // ─── Resync with System (#3333, the Exercises' #2302) ─────────────────────
  async function handleResync(tpl: NutritionPlanTemplate) {
    try {
      const res = await apiFetch<{ updated: string[] }>(`/nutrition-plan-templates/${tpl.id}/resync-with-system`, { method: 'POST' });
      toast(res.updated.length > 0 ? t('nutrition_plan_templates.resync_done') : t('nutrition_plan_templates.resync_up_to_date'),
        res.updated.length > 0 ? 'success' : 'info');
      load();
    } catch (err: any) {
      const code = err?.body?.code;
      toast(code === 'base_unavailable' ? t('nutrition_plan_templates.resync_base_gone')
        : code === 'name_taken' ? t('nutrition_plan_templates.resync_name_taken')
        : (err.message ?? t('nutrition_plan_templates.error_generic')));
    }
  }

  function handleImported(result: ImportTemplatesResult) {
    setImportOpen(false);
    const parts = [t('nutrition_plan_templates.imported', { n: result.imported.length })];
    if (result.skipped.length > 0) parts.push(t('nutrition_plan_templates.imported_skipped', { n: result.skipped.length }));
    toast(parts.join(' '), 'success');
    load();
  }

  /** The `⋮` actions of one template — shared by the list row and the card. */
  function templateMenuItems(row: NutritionPlanTemplate): ContextMenuItem[] {
    const roTitle = canWrite ? undefined : readOnlyTitle;
    return [
      { kind: 'edit' as const, label: t('nutrition_plan_templates.edit'), onClick: () => guardUnsaved(() => startEdit(row)), disabled: !canWrite, title: roTitle },
      { kind: 'details' as const, label: t('nutrition_plan_templates.details'), onClick: () => guardUnsaved(() => setDetailsTemplate(row)) },
      { label: t('nutrition_plan_templates.duplicate'), onClick: () => guardUnsaved(() => handleDuplicate(row)), disabled: !canWrite, title: roTitle },
      ...(canResyncWithSystem(row)
        ? [{ label: t('nutrition_plan_templates.resync_with_system'), onClick: () => guardUnsaved(() => handleResync(row)), disabled: !canWrite, title: roTitle }]
        : []),
      ...(row.status === 'active' ? [{ label: t('nutrition_plan_templates.assign_to_member'), onClick: () => guardUnsaved(() => setAssigning(row)), disabled: !canWrite, title: roTitle }] : []),
      { kind: 'delete' as const, label: t('nutrition_plan_templates.delete'), onClick: () => guardUnsaved(() => setDeleting(row)), danger: true, disabled: !canWrite, title: roTitle },
    ];
  }

  async function del() {
    if (!deleting) return;
    try {
      await apiFetch(`/nutrition-plan-templates/${deleting.id}`, { method: 'DELETE' });
      setDeleting(null); load();
    } catch (err: any) {
      setDeleting(null);
      toast(err.message ?? t('nutrition_plan_templates.error_generic'));
    }
  }

  function handleAssigned(_plan: AssignedNutritionPlan) {
    setAssigning(null);
    toast(t('nutrition_plans.assigned'), 'success');
    router.push(`/${locale}/nutrition/nutrition-plans`);
  }

  async function loadHierarchy(id: number) {
    if (hierarchies[id] || hierLoading.has(id)) return;
    setHierLoading((prev) => new Set(prev).add(id));
    try {
      const h = await apiFetch<Hierarchy>(`/nutrition-plan-templates/${id}/hierarchy`);
      setHierarchies((prev) => ({ ...prev, [id]: h }));
    } catch (err: any) {
      toast(err.message ?? t('nutrition_plan_templates.error_generic'));
    } finally {
      setHierLoading((prev) => { const next = new Set(prev); next.delete(id); return next; });
    }
  }

  const refetchBranch = useCallback(async (id: number) => {
    try {
      const h = await apiFetch<Hierarchy>(`/nutrition-plan-templates/${id}/hierarchy`);
      setHierarchies((prev) => ({ ...prev, [id]: h }));
    } catch (err: any) {
      toast(err.message ?? t('nutrition_plan_templates.error_generic'));
    }
  }, [apiFetch]);

  function toggleExpand(row: NutritionPlanTemplate) {
    const isExpanded = expanded.has(row.id);
    if (isExpanded && editingId === row.id) {
      guardUnsaved(async () => {
        if (!(await cancelEdit())) return;
        setExpanded((prev) => { const next = new Set(prev); next.delete(row.id); return next; });
      });
      return;
    }
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(row.id)) next.delete(row.id); else next.add(row.id);
      return next;
    });
    if (!isExpanded) loadHierarchy(row.id);
  }

  function toggleSort(key: NutritionPlanTemplateSortKey) {
    setSort((current) => nextSort(current, key));
  }

  if (gymLoading || !canRead) return null;

  const pageStart = total === 0 ? 0 : offset + 1;
  const pageEnd = Math.min(offset + LIMIT, total);

  return (
    <div>
      {/* Header (#3333 stage 2: the Exercises page's title + actions) */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 20, gap: 12, flexWrap: 'wrap' }}>
        <h1 style={{ margin: 0 }}>{t('nutrition_plan_templates.title')}</h1>
        <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
          <button
            onClick={() => guardUnsaved(() => setImportOpen(true))}
            disabled={!canWrite}
            title={readOnlyTitle}
            style={readOnlyStyle(primaryBtnStyle(), !canWrite)}
          >
            {t('nutrition_plan_templates.import_system_templates')}
          </button>
          <button
            onClick={() => guardUnsaved(() => {
              if (viewMode !== 'list') setViewMode('list');
              setPendingNewForm(emptyForm); setPendingNewError(null); setPendingNew(true);
            })}
            disabled={!canWrite}
            title={readOnlyTitle}
            style={readOnlyStyle(primaryBtnStyle(), !canWrite)}
          >
            {t('nutrition_plan_templates.add_new')}
          </button>
        </div>
      </div>

      <FilterBar>
        <FilterField label={t('nutrition_plan_templates.filter_search')} htmlFor="npt-search">
          <input
            id="npt-search"
            type="search"
            value={nameInput}
            onChange={(e) => setNameInput(e.target.value)}
            placeholder={t('nutrition_plan_templates.filter_name')}
            style={filterControlStyle}
          />
        </FilterField>
        <FilterField label={t('nutrition_plan_templates.label_created_by')} htmlFor="npt-created-by">
          <select id="npt-created-by" value={createdByFilter} onChange={(e) => setCreatedByFilter(e.target.value)} style={filterControlStyle}>
            <option value="">{t('nutrition_plan_templates.filter_created_by_all')}</option>
            {createdByOptions.map((o) => <option key={o.name} value={o.name}>{o.name}</option>)}
          </select>
        </FilterField>
        <FilterField label={t('nutrition_plan_templates.label_status')} htmlFor="npt-status">
          <StatusFilter
            id="npt-status"
            value={statusFilter}
            onChange={setStatusFilter}
            options={STATUSES.map((s) => ({ value: s, label: t(`status.${s}`) }))}
            allLabel={t('status.all')}
            style={filterControlStyle}
          />
        </FilterField>
        <div style={{ marginLeft: 'auto' }}>
          <ExerciseViewToggle value={viewMode} onChange={setViewMode} />
        </div>
      </FilterBar>

      {/* #3697: the list view sorts from its headers; the card view has no
          header row, so it keeps the same choice as a row of the same labels. */}
      {viewMode === 'cards' && (
        <div style={{ display: 'flex', gap: 16, alignItems: 'center', marginBottom: 12, fontSize: 13, color: 'var(--gd-text-secondary, #666)' }}>
          {(['name', 'status', 'created_at'] as const).map((key) => (
            <SortableHeaderLabel key={key} label={t(`nutrition_plan_templates.col_${key}`)} sortKey={key} sort={sort} onSort={toggleSort} />
          ))}
        </div>
      )}

      {/* Template list */}
      {loading ? (
        <p style={{ color: 'var(--gd-text-muted, #888)' }}>{t('nutrition_plan_templates.loading')}</p>
      ) : rows.length === 0 && !pendingNew ? (
        <p style={{ color: 'var(--gd-text-muted, #888)' }}>{t('nutrition_plan_templates.empty')}</p>
      ) : viewMode === 'cards' ? (
        <CardGrid>
          {rows.map((row) => (
            <NutritionPlanTemplateCard key={row.id} template={row} menuItems={templateMenuItems(row)} />
          ))}
        </CardGrid>
      ) : (
        <NutritionPlanTemplateListFrame scope="gym" sort={sort} onSort={toggleSort}>
          {pendingNew && (
            <NutritionPlanTemplateNewCard
              form={pendingNewForm}
              statuses={STATUSES}
              textLocales={textLocales}
              error={pendingNewError}
              saving={pendingNewSaving}
              onFormChange={setPendingNewForm}
              onSave={savePendingNew}
              onCancel={cancelPendingNew}
            />
          )}
          {rows.map((row) => (
            <NutritionPlanTemplateRow
              key={row.id}
              template={row}
              statuses={STATUSES}
              expanded={expanded.has(row.id)}
              editing={editingId === row.id}
              editForm={editForm}
              textLocales={textLocales}
              editError={editError}
              editSaving={editSaving}
              hierarchy={hierarchies[row.id] ?? null}
              hierLoading={hierLoading.has(row.id)}
              canWrite={!!canWrite}
              menuItems={templateMenuItems(row)}
              onToggleExpand={() => toggleExpand(row)}
              onEditFormChange={(f) => setEditForm(f)}
              onSave={saveEdit}
              onCancel={cancelEdit}
              onChanged={() => refetchBranch(row.id)}
              onStatusChange={(next) => persistStatus(row.id, next)}
              statusSaving={statusSavingId === row.id}
              readOnlyTitle={readOnlyTitle}
            />
          ))}
        </NutritionPlanTemplateListFrame>
      )}

      {/* Pagination */}
      {total > 0 && (
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 12, marginTop: 16 }}>
          <span style={{ color: 'var(--gd-text-secondary, #666)', fontSize: 14 }}>{pageStart}–{pageEnd} / {total}</span>
          <button onClick={() => setOffset(Math.max(0, offset - LIMIT))} disabled={offset === 0} style={pagerStyle(offset === 0)}>‹</button>
          <button onClick={() => setOffset(offset + LIMIT)} disabled={pageEnd >= total} style={pagerStyle(pageEnd >= total)}>›</button>
        </div>
      )}

      <ImportNutritionPlanTemplatesModal
        open={importOpen}
        onCancel={() => setImportOpen(false)}
        onImported={handleImported}
      />

      {/* Assign to member dialog */}
      <AssignNutritionPlanDialog
        open={assigning !== null}
        template={assigning}
        onClose={() => setAssigning(null)}
        onAssigned={handleAssigned}
      />

      {/* Details dialog */}
      <DetailsDialog template={detailsTemplate} locale={locale} t={t} onClose={() => setDetailsTemplate(null)} />

      {/* Delete confirm */}
      <ConfirmDialog
        open={deleting !== null}
        message={t('nutrition_plan_templates.confirm_delete')}
        confirmLabel={t('nutrition_plan_templates.delete')}
        cancelLabel={t('nutrition_plan_templates.cancel')}
        onConfirm={del}
        onCancel={() => setDeleting(null)}
      />

      {/* Unsaved changes guard */}
      <ConfirmDialog
        open={pendingAction !== null}
        message={t('nutrition_plan_templates.unsaved_changes')}
        confirmLabel={t('nutrition_plan_templates.unsaved_discard')}
        cancelLabel={t('nutrition_plan_templates.cancel')}
        onConfirm={async () => {
          const action = pendingAction!;
          setPendingAction(null);
          if (!(await cancelEdit())) return;
          cancelPendingNew();
          action();
        }}
        onCancel={() => setPendingAction(null)}
      />
    </div>
  );
}

/* ---- DetailsDialog ---- */

function DetailsDialog({
  template, locale, t, onClose,
}: {
  template: NutritionPlanTemplate | null;
  locale: string;
  t: ReturnType<typeof useTranslations>;
  onClose: () => void;
}) {
  const gymFmt = useGymFormatSettings();
  if (!template) return null;
  return (
    <CrudModal
      open
      title={t('nutrition_plan_templates.details_dialog_title')}
      error={null}
      saving={false}
      cancelLabel={t('nutrition_plan_templates.cancel')}
      saveLabel=""
      extraFooter={<ViewAuditLogButton entityType="nutrition_plan_template" entityId={template.id} onNavigate={onClose} />}
      onCancel={onClose}
      onSave={onClose}
      hideSave
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <DetailRow label={t('nutrition_plan_templates.label_name')} value={template.display_name ?? template.name} />
        <DetailRow label={t('nutrition_plan_templates.label_description')} value={(template.display_description ?? template.description) || '—'} />
        <DetailRow label={t('nutrition_plan_templates.label_member_notes')} value={(template.display_member_notes ?? template.member_notes) || '—'} />
        <DetailRow label={t('nutrition_plan_templates.label_status')} value={<StatusBadge status={template.status} label={t(`status.${template.status}`)} />} />
        <DetailRow label={t('nutrition_plan_templates.label_num_days')} value={toNumDays(template.num_days)} />
        <DetailRow label={t('nutrition_plan_templates.col_source')} value={templateSource(template) === 'system' ? t('nutrition_plan_templates.source_system') : t('nutrition_plan_templates.source_custom')} />
        <hr style={{ border: 'none', borderTop: '1px solid var(--gd-card-border, #eee)', margin: '4px 0' }} />
        <DetailRow label={t('nutrition_plan_templates.label_created_at')} value={formatDate(template.created_at, gymFmt)} />
        <DetailRow label={t('nutrition_plan_templates.label_created_by')} value={template.created_by ?? '—'} />
        {template.modified_at && (
          <>
            <DetailRow label={t('nutrition_plan_templates.label_modified_at')} value={formatDate(template.modified_at, gymFmt)} />
            <DetailRow label={t('nutrition_plan_templates.label_modified_by')} value={template.modified_by ?? '—'} />
          </>
        )}
      </div>
    </CrudModal>
  );
}


function DetailRow({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div style={{ display: 'flex', gap: 12 }}>
      <span style={{ color: 'var(--gd-text-muted, #888)', fontSize: 13.5, width: 140, flexShrink: 0 }}>{label}</span>
      <span style={{ fontSize: 13.5 }}>{value}</span>
    </div>
  );
}

function formatDate(value: string, settings: GymFormatSettings): string {
  return formatGymDate(value, settings);
}

const pagerStyle = (disabled: boolean): React.CSSProperties => ({
  background: 'var(--gd-card-bg, #fff)', border: '1px solid var(--gd-input-border, #ccc)', borderRadius: 6, padding: '4px 12px',
  cursor: disabled ? 'default' : 'pointer', color: disabled ? 'var(--gd-text-muted, #bbb)' : 'var(--gd-text-secondary, #333)', fontSize: 16,
});
