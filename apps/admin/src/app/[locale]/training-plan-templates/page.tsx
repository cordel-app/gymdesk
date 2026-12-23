'use client';

import React, { useEffect, useRef, useState, useCallback } from 'react';
import { useTranslations, useLocale } from 'next-intl';
import { useRouter } from 'next/navigation';
import { useApiClient } from '@/lib/apiClient';
import { useWorkoutTemplateLocales } from '../workout-templates/WorkoutTemplateTextFields';
import { formatGymDate } from '@/lib/gymFormat';
import { useGymFormatSettings } from '@/lib/useGymFormatSettings';
import { useGym } from '@/context/GymContext';
import { useModuleAccess } from '@/lib/useModuleAccess';
import { useToast } from '@/components/Toast';
import { CrudModal } from '@/components/CrudModal';
import { ViewAuditLogButton } from '@/components/ViewAuditLogButton';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { StatusBadge } from '@/components/StatusBadge';
import { StatusFilter } from '@/components/StatusFilter';
import { type ContextMenuItem } from '@/components/ContextMenu';
import { FilterBar, FilterField, filterControlStyle } from '@/components/FilterBar';
import { CardGrid } from '@/components/CardGrid';
import { ExerciseViewToggle, useExerciseViewMode } from '@/components/exercises/ExerciseViewToggle';
import { primaryBtnStyle, readOnlyStyle } from '@/components/ui';
import {
  LIST_GRID_ROW_CLASS, LIST_MIN_WIDTH_CLASS,
  listScrollerClass,
} from '@/components/listChrome';
import { type Hierarchy } from './TrainingPlanTree';
import { InlineNewTemplateCard, TemplateCard } from './TemplateEditorRow';
import { NewTrainingPlanDialog } from '../training-plans/NewTrainingPlanDialog';
import { ImportTrainingPlanTemplatesModal, type ImportTemplatesResult } from './ImportTrainingPlanTemplatesModal';
import { cascadeResultParts } from './cascadeImportPreview';
import { TrainingPlanTemplateCard } from './TrainingPlanTemplateCard';
import {
  EMPTY_TEMPLATE_FORM, canResyncWithSystem, templateFormFromRow, templatePayload,
  templateSource, toNumDays, type TemplateForm,
} from './trainingPlanTemplateList';
import {
  DEFAULT_TEMPLATE_SORT, templateColumnSortKey, type TrainingPlanTemplateSortKey,
} from './trainingPlanTemplateList';
import { appendListSortParams, nextSort, type ListSort } from '@/lib/listSort';
import { SortableHeaderLabel, headerAriaSort, sortableHeaderBandStyle } from '@/components/SortableHeader';
import {
  CELL_CLASS, LIST_COLUMNS, LIST_COLUMN_GAP, LIST_GRID_COLUMNS, LIST_MIN_WIDTH, ROW_PADDING_X,
} from './TemplateRowCells';

export interface TrainingPlanTemplate {
  id: number;
  name: string;
  description: string | null;
  /** #4011: the name and description in the caller's language, and every language's. */
  display_name?: string | null;
  display_description?: string | null;
  translations?: Record<string, string> | null;
  description_translations?: Record<string, { description?: string | null }> | null;
  /** #4011 stage 2: the notes for the member, in the caller's language and every language's. */
  member_notes?: string | null;
  display_member_notes?: string | null;
  member_notes_translations?: Record<string, { member_notes?: string | null }> | null;
  status: 'active' | 'inactive' | 'draft';
  workout_count: number;
  /** #4728: the days its workouts cover, 0..7, counted by the API. */
  num_days: number;
  /** #3334: derived by the API — 'system' for a copy of a System template, else 'custom'. */
  source?: 'system' | 'custom';
  cloned_from_id?: number | null;
  gym_id: string | null;
  created_by: string | null;
  created_at: string;
  modified_at: string | null;
  modified_by: string | null;
  deleted_at: string | null;
  deleted_by: string | null;
}

interface ListResponse {
  items: TrainingPlanTemplate[];
  total: number;
  limit: number;
  offset: number;
}

interface CreatedByOption { name: string }


const STATUSES = ['active', 'inactive', 'draft'] as const;
const LIMIT = 20;
const emptyEditForm: TemplateForm = EMPTY_TEMPLATE_FORM;
type EditForm = TemplateForm;

type InlineNew = { form: TemplateForm; saving: boolean; error: string | null };

export default function TrainingPlanTemplatesPage() {
  const t = useTranslations('training_plan_templates');
  const tStatus = useTranslations('status');
  const locale = useLocale();
  const gymFmt = useGymFormatSettings();
  const router = useRouter();
  const { apiFetch } = useApiClient();
  // #4011: the languages the Name and Description globes offer.
  const textLocales = useWorkoutTemplateLocales('/training-plan-templates/locales');
  const { activeGymId, activeGym, loading: gymLoading } = useGym();
  const { toast } = useToast();

  const [rows, setRows] = useState<TrainingPlanTemplate[]>([]);
  const [total, setTotal] = useState(0);
  const [offset, setOffset] = useState(0);
  const [loading, setLoading] = useState(true);

  const [statusFilter, setStatusFilter] = useState('');
  const [nameInput, setNameInput] = useState('');
  const [nameQuery, setNameQuery] = useState('');
  const [createdByFilter, setCreatedByFilter] = useState('');
  const [createdByOptions, setCreatedByOptions] = useState<CreatedByOption[]>([]);
  // #3697: the clicked header's column, sorted by the API.
  const [sort, setSort] = useState<ListSort<TrainingPlanTemplateSortKey>>(DEFAULT_TEMPLATE_SORT);

  // Inline new row
  const [inlineNew, setInlineNew] = useState<InlineNew | null>(null);
  const newNameRef = useRef<HTMLInputElement>(null);

  // Inline editing
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editForm, setEditForm] = useState<EditForm>(emptyEditForm);
  const [editError, setEditError] = useState<string | null>(null);
  const [editSaving, setEditSaving] = useState(false);
  const [statusSavingId, setStatusSavingId] = useState<number | null>(null);

  // Details dialog
  const [detailsTemplate, setDetailsTemplate] = useState<TrainingPlanTemplate | null>(null);

  // Delete confirm
  const [deleting, setDeleting] = useState<TrainingPlanTemplate | null>(null);

  // Assign to member
  const [assigning, setAssigning] = useState<TrainingPlanTemplate | null>(null);

  // #3334 stage 2: Cards by default, the saved choice afterwards (the Exercises toggle).
  const [viewMode, setViewMode] = useExerciseViewMode();
  const [importOpen, setImportOpen] = useState(false);

  // Row expansion + per-template lazy-loaded hierarchy
  const [expanded, setExpanded] = useState<Set<number>>(new Set());
  const [hierarchies, setHierarchies] = useState<Record<number, Hierarchy>>({});
  const [hierLoading, setHierLoading] = useState<Set<number>>(new Set());
  // #966: a failed expand used to leave the row on `Loading…` for ever, because
  // the body renders the tree only once `hierarchy` arrives. The failure is kept
  // per template so the row can say so and offer Retry.
  const [hierError, setHierError] = useState<Record<number, string>>({});

  // #613: impersonation-aware; read-only roles see controls disabled.
  const { canRead, canWrite, readOnlyTitle } = useModuleAccess('TRAINING');
  useEffect(() => { if (!gymLoading && !canRead) router.replace(`/${locale}`); }, [gymLoading, canRead]);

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
      const res = await apiFetch<ListResponse>(`/training-plan-templates?${params.toString()}`);
      setRows(res.items);
      setTotal(res.total);
    } catch (err: any) {
      toast(err.message ?? t('error_generic'));
    } finally {
      setLoading(false);
    }
  }, [activeGymId, statusFilter, nameQuery, createdByFilter, sort, offset]);

  useEffect(() => { if (!gymLoading) load(); }, [gymLoading, load]);
  useEffect(() => { setOffset(0); }, [statusFilter, nameQuery, createdByFilter, sort]);

  useEffect(() => {
    if (!activeGymId || gymLoading) return;
    apiFetch<CreatedByOption[]>('/training-plan-templates/created-by-options')
      .then(setCreatedByOptions)
      .catch(() => {});
  }, [activeGymId, gymLoading]);

  // Warn before browser navigation while editing
  useEffect(() => {
    if (editingId === null) return;
    const handler = (e: BeforeUnloadEvent) => { e.preventDefault(); };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [editingId]);

  // ─── Inline new ─────────────────────────────────────────────────────────────

  function openInlineNew() {
    if (viewMode !== 'list') setViewMode('list');
    setInlineNew({ form: emptyEditForm, saving: false, error: null });
    setTimeout(() => newNameRef.current?.focus(), 50);
  }

  function cancelInlineNew() {
    setInlineNew(null);
  }

  async function saveInlineNew() {
    if (!inlineNew) return;
    const payload = templatePayload(inlineNew.form);
    if (!payload.ok) {
      setInlineNew({ ...inlineNew, error: t(payload.errorKey) });
      return;
    }
    setInlineNew({ ...inlineNew, saving: true, error: null });
    try {
      await apiFetch<TrainingPlanTemplate>('/training-plan-templates', {
        method: 'POST',
        body: JSON.stringify(payload.body),
      });
      setInlineNew(null);
      load();
    } catch (err: any) {
      setInlineNew({ ...inlineNew, saving: false, error: err.message ?? t('error_generic') });
    }
  }

  // ─── Edit ─────────────────────────────────────────────────────────────────

  function startEdit(tpl: TrainingPlanTemplate) {
    // The editor and the workout tree live in the List view.
    if (viewMode !== 'list') setViewMode('list');
    setEditingId(tpl.id);
    setEditForm(templateFormFromRow(tpl));
    setEditError(null);
    setExpanded((prev) => new Set([...prev, tpl.id]));
    loadHierarchy(tpl.id);
  }

  function cancelEdit() {
    setEditingId(null);
    setEditError(null);
  }

  // #4257 stage 3: a status chosen on the read-only card, persisted at once
  // through the existing PUT with a status-only body (every rule it applies holds).
  async function persistStatus(id: number, next: string) {
    setStatusSavingId(id);
    try {
      await apiFetch(`/training-plan-templates/${id}`, { method: 'PUT', body: JSON.stringify({ status: next }) });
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
      await apiFetch(`/training-plan-templates/${editingId}`, {
        method: 'PUT',
        body: JSON.stringify(payload.body),
      });
      setEditingId(null);
      load();
    } catch (err: any) {
      setEditError(err.message ?? t('error_generic'));
    } finally {
      setEditSaving(false);
    }
  }

  // ─── Duplicate ───────────────────────────────────────────────────────────────

  async function handleDuplicate(tpl: TrainingPlanTemplate) {
    try {
      const dup = await apiFetch<TrainingPlanTemplate>(`/training-plan-templates/${tpl.id}/duplicate`, { method: 'POST' });
      await load();
      startEdit(dup);
    } catch (err: any) {
      toast(err.message ?? t('error_generic'));
    }
  }

  // ─── Resync with System (#3334, the Exercises' #2302) ──────────────────────

  async function handleResync(tpl: TrainingPlanTemplate) {
    try {
      const res = await apiFetch<{ updated: string[] }>(`/training-plan-templates/${tpl.id}/resync-with-system`, { method: 'POST' });
      toast(res.updated.length > 0 ? t('resync_done') : t('resync_up_to_date'), res.updated.length > 0 ? 'success' : 'info');
      load();
    } catch (err: any) {
      const code = err?.body?.code;
      toast(code === 'base_unavailable' ? t('resync_base_gone')
        : code === 'name_taken' ? t('resync_name_taken')
        : (err.message ?? t('error_generic')));
    }
  }

  function handleImported(result: ImportTemplatesResult) {
    setImportOpen(false);
    // #3337 stage 2: the templates, then the Workout Templates and Exercises the cascade wrote.
    const parts = cascadeResultParts(result).map(([key, n]) => t(key, { n }));
    toast(parts.join(' '), 'success');
    load();
  }

  /** The `⋮` actions of one template — shared by the list row and the card. */
  function templateMenuItems(row: TrainingPlanTemplate): ContextMenuItem[] {
    const roTitle = canWrite ? undefined : readOnlyTitle;
    return [
      { kind: 'details' as const, label: t('details'), onClick: () => setDetailsTemplate(row) },
      { kind: 'edit' as const, label: t('edit'), onClick: () => startEdit(row), disabled: !canWrite, title: roTitle },
      { label: t('duplicate'), onClick: () => handleDuplicate(row), disabled: !canWrite, title: roTitle },
      ...(canResyncWithSystem(row)
        ? [{ label: t('resync_with_system'), onClick: () => handleResync(row), disabled: !canWrite, title: roTitle }]
        : []),
      ...(row.status === 'active' ? [{ label: t('assign_to_member'), onClick: () => setAssigning(row), disabled: !canWrite, title: roTitle }] : []),
      { kind: 'delete' as const, label: t('delete'), onClick: () => setDeleting(row), danger: true, disabled: !canWrite, title: roTitle },
    ];
  }

  // ─── Delete ──────────────────────────────────────────────────────────────────

  async function handleDelete() {
    if (!deleting) return;
    try {
      await apiFetch(`/training-plan-templates/${deleting.id}`, { method: 'DELETE' });
      if (editingId === deleting.id) setEditingId(null);
      setExpanded((prev) => { const next = new Set(prev); next.delete(deleting.id); return next; });
      setDeleting(null);
      load();
    } catch (err: any) {
      setDeleting(null);
      toast(err.message ?? t('error_generic'));
    }
  }

  // ─── Hierarchy ───────────────────────────────────────────────────────────────

  async function loadHierarchy(id: number, opts: { retry?: boolean } = {}) {
    if (hierLoading.has(id)) return;
    if (hierarchies[id] && !opts.retry) return;
    setHierError((prev) => {
      if (!(id in prev)) return prev;
      const next = { ...prev }; delete next[id]; return next;
    });
    setHierLoading((prev) => new Set(prev).add(id));
    try {
      const h = await apiFetch<Hierarchy>(`/training-plan-templates/${id}/hierarchy`);
      setHierarchies((prev) => ({ ...prev, [id]: h }));
    } catch (err: any) {
      setHierError((prev) => ({ ...prev, [id]: err.message ?? t('hierarchy_error') }));
      toast(err.message ?? t('hierarchy_error'));
    } finally {
      setHierLoading((prev) => { const next = new Set(prev); next.delete(id); return next; });
    }
  }

  const refetchBranch = useCallback(async (id: number) => {
    try {
      const h = await apiFetch<Hierarchy>(`/training-plan-templates/${id}/hierarchy`);
      setHierarchies((prev) => ({ ...prev, [id]: h }));
      // #4728: the row's Days follows the workouts just changed.
      setRows((prev) => prev.map((r) => (r.id === id ? { ...r, num_days: toNumDays(h.num_days) } : r)));
    } catch (err: any) {
      toast(err.message ?? t('error_generic'));
    }
  }, [apiFetch]);

  function toggleExpand(row: TrainingPlanTemplate) {
    if (editingId === row.id) return;
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(row.id)) next.delete(row.id); else next.add(row.id);
      return next;
    });
    if (!expanded.has(row.id)) loadHierarchy(row.id);
  }

  function toggleSort(key: TrainingPlanTemplateSortKey) {
    setSort((current) => nextSort(current, key));
  }

  function fmtDate(iso: string) {
    return formatGymDate(iso, gymFmt);
  }

  if (gymLoading || !canRead) return null;

  const pageStart = total === 0 ? 0 : offset + 1;
  const pageEnd = Math.min(offset + LIMIT, total);

  return (
    <div>
      {/* Header (#3334 stage 2: the Exercises page's title + actions) */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 20, gap: 12, flexWrap: 'wrap' }}>
        <h1 style={{ margin: 0 }}>{t('title')}</h1>
        <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
          <button onClick={() => setImportOpen(true)} disabled={!canWrite} title={readOnlyTitle} style={readOnlyStyle(primaryBtnStyle(), !canWrite)}>
            {t('import_system_templates')}
          </button>
          <button onClick={openInlineNew} disabled={!canWrite || inlineNew !== null} title={readOnlyTitle} style={readOnlyStyle(primaryBtnStyle(), !canWrite)}>
            {t('add')}
          </button>
        </div>
      </div>

      <FilterBar>
        <FilterField label={t('filter_search')} htmlFor="tpt-search">
          <input
            id="tpt-search"
            type="search"
            value={nameInput}
            onChange={(e) => setNameInput(e.target.value)}
            placeholder={t('filter_name')}
            style={filterControlStyle}
          />
        </FilterField>
        <FilterField label={t('label_created_by')} htmlFor="tpt-created-by">
          <select id="tpt-created-by" value={createdByFilter} onChange={(e) => setCreatedByFilter(e.target.value)} style={filterControlStyle}>
            <option value="">{t('filter_created_by_all')}</option>
            {createdByOptions.map((o) => <option key={o.name} value={o.name}>{o.name}</option>)}
          </select>
        </FilterField>
        <FilterField label={t('label_status')} htmlFor="tpt-status">
          <StatusFilter
            id="tpt-status"
            value={statusFilter}
            onChange={setStatusFilter}
            options={STATUSES.map((s) => ({ value: s, label: tStatus(s) }))}
            allLabel={tStatus('all')}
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
        <div style={{ display: 'flex', gap: 16, alignItems: 'center', marginBottom: 12, fontSize: 13, color: '#666' }}>
          {(['name', 'status', 'created_at'] as const).map((key) => (
            <SortableHeaderLabel key={key} label={t(`col_${key}`)} sortKey={key} sort={sort} onSort={toggleSort} />
          ))}
        </div>
      )}

      {loading && <p style={{ color: '#888' }}>{t('loading')}</p>}
      {!loading && rows.length === 0 && inlineNew === null && (
        <p style={{ color: '#888' }}>{t('empty')}</p>
      )}

      {/* The header band, the inline new card and the cards share
          LIST_GRID_COLUMNS and scroll together, so they cannot fall out of
          line, and a narrow viewport scrolls the list instead of the page
          (#1011). The wrapper exists only when there is a list to lay out, so
          an empty state is not pinned to the track sum. */}
      {viewMode === 'cards' && rows.length > 0 && inlineNew === null && (
        <CardGrid>
          {rows.map((row) => (
            <TrainingPlanTemplateCard key={row.id} template={row} menuItems={templateMenuItems(row)} />
          ))}
        </CardGrid>
      )}

      {viewMode === 'list' && (rows.length > 0 || inlineNew !== null) && (
      <div className={listScrollerClass('collapse')} style={{ overflowX: 'auto' }}>
      <div className={LIST_MIN_WIDTH_CLASS} style={{ minWidth: LIST_MIN_WIDTH }}>

      {/* Column headers */}
      <div className={LIST_GRID_ROW_CLASS} style={colHeaderStyle}>
        {LIST_COLUMNS.map((col) => {
          const sortKey = templateColumnSortKey(col.key, 'gym');
          return (
            <div key={col.key} className={CELL_CLASS[col.key]} role="columnheader" aria-sort={headerAriaSort(sort, sortKey)}>
              {col.labelKey
                ? <SortableHeaderLabel label={t(col.labelKey)} sortKey={sortKey} sort={sort} onSort={toggleSort} />
                : null}
            </div>
          );
        })}
      </div>

      {/* Inline new row */}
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
          onCancel={cancelInlineNew}
        />
      )}

      {/* Template list */}
      {rows.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {rows.map((row) => (
            <TemplateCard
              textLocales={textLocales}
              key={row.id}
              template={row}
              expanded={expanded.has(row.id)}
              editing={editingId === row.id}
              editForm={editForm}
              editError={editError}
              editSaving={editSaving}
              hierarchy={hierarchies[row.id] ?? null}
              hierLoading={hierLoading.has(row.id)}
              hierError={hierError[row.id] ?? null}
              onRetryHierarchy={() => loadHierarchy(row.id, { retry: true })}
              canWrite={!!canWrite}
              locale={locale}
              t={t}
              tStatus={tStatus}
              fmtDate={fmtDate}
              onToggleExpand={() => toggleExpand(row)}
              menuItems={templateMenuItems(row)}
              onEditFormChange={(f) => setEditForm(f)}
              onSave={saveEdit}
              onCancel={cancelEdit}
              onChanged={() => refetchBranch(row.id)}
              onStatusChange={(next) => persistStatus(row.id, next)}
              statusSaving={statusSavingId === row.id}
              readOnlyTitle={readOnlyTitle}
            />
          ))}
        </div>
      )}

      </div>
      </div>
      )}

      {/* Pagination */}
      {total > 0 && (
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 12, marginTop: 16 }}>
          <span style={{ color: '#666', fontSize: 14 }}>{pageStart}–{pageEnd} / {total}</span>
          <button onClick={() => setOffset(Math.max(0, offset - LIMIT))} disabled={offset === 0} style={pagerStyle(offset === 0)}>‹</button>
          <button onClick={() => setOffset(offset + LIMIT)} disabled={pageEnd >= total} style={pagerStyle(pageEnd >= total)}>›</button>
        </div>
      )}

      <ImportTrainingPlanTemplatesModal
        open={importOpen}
        onCancel={() => setImportOpen(false)}
        onImported={handleImported}
      />

      {/* Details dialog */}
      <DetailsDialog template={detailsTemplate} locale={locale} t={t} tStatus={tStatus} onClose={() => setDetailsTemplate(null)} />

      {/* Delete confirm */}
      <ConfirmDialog
        open={deleting !== null}
        message={t('confirm_delete')}
        confirmLabel={t('delete')}
        cancelLabel={t('cancel')}
        onConfirm={handleDelete}
        onCancel={() => setDeleting(null)}
      />

      {/* Assign to member */}
      <NewTrainingPlanDialog
        open={assigning !== null}
        presetTemplate={assigning ? { id: assigning.id, name: assigning.name } : null}
        onClose={() => setAssigning(null)}
        onCreated={(plan) => { setAssigning(null); router.push(`/${locale}/training-plans/${plan.id}`); }}
      />
    </div>
  );
}

/* ---- DetailsDialog ---- */

function DetailsDialog({
  template, locale, t, tStatus, onClose,
}: {
  template: TrainingPlanTemplate | null;
  locale: string;
  t: ReturnType<typeof useTranslations>;
  tStatus: ReturnType<typeof useTranslations>;
  onClose: () => void;
}) {
  const gymFmt = useGymFormatSettings();
  if (!template) return null;
  function fmtDate(value: string) {
    return formatGymDate(value, gymFmt);
  }
  return (
    <CrudModal
      open
      title={t('details_dialog_title')}
      error={null}
      saving={false}
      cancelLabel={t('cancel')}
      saveLabel=""
      extraFooter={<ViewAuditLogButton entityType="training_plan_template" entityId={template.id} onNavigate={onClose} />}
      onCancel={onClose}
      onSave={onClose}
      hideSave
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <DetailRow label={t('label_name')} value={template.name} />
        <DetailRow label={t('label_description')} value={template.description ?? '—'} />
        <DetailRow label={t('label_member_notes')} value={(template.display_member_notes ?? template.member_notes) || '—'} />
        <DetailRow label={t('label_status')} value={<StatusBadge status={template.status} label={tStatus(template.status)} />} />
        <DetailRow label={t('label_num_days')} value={toNumDays(template.num_days)} />
        <DetailRow label={t('col_source')} value={templateSource(template) === 'system' ? t('source_system') : t('source_custom')} />
        <hr style={{ border: 'none', borderTop: '1px solid #eee', margin: '4px 0' }} />
        <DetailRow label={t('label_created_at')} value={fmtDate(template.created_at)} />
        <DetailRow label={t('label_created_by')} value={template.created_by ?? '—'} />
        {template.modified_at && (
          <>
            <DetailRow label={t('label_modified_at')} value={fmtDate(template.modified_at)} />
            <DetailRow label={t('label_modified_by')} value={template.modified_by ?? '—'} />
          </>
        )}
        {template.deleted_at && (
          <>
            <DetailRow label={t('label_deleted_at')} value={fmtDate(template.deleted_at)} />
            <DetailRow label={t('label_deleted_by')} value={template.deleted_by ?? '—'} />
          </>
        )}
      </div>
    </CrudModal>
  );
}

/* ---- Shared sub-components ---- */

function DetailRow({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div style={{ display: 'flex', gap: 12 }}>
      <span style={{ color: '#888', fontSize: 13.5, width: 140, flexShrink: 0 }}>{label}</span>
      <span style={{ fontSize: 13.5 }}>{value}</span>
    </div>
  );
}

/* ---- Styles ---- */

const pagerStyle = (disabled: boolean): React.CSSProperties => ({
  background: '#fff', border: '1px solid #ccc', borderRadius: 6, padding: '4px 12px',
  cursor: disabled ? 'default' : 'pointer', color: disabled ? '#bbb' : '#333', fontSize: 16,
});
const colHeaderStyle: React.CSSProperties = {
  display: 'grid', gridTemplateColumns: LIST_GRID_COLUMNS,
  alignItems: 'center', gap: LIST_COLUMN_GAP, padding: `8px ${ROW_PADDING_X}px`,
  // #3697: the Billing Events header's type and hairline.
  ...sortableHeaderBandStyle,
};

