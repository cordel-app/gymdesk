'use client';

import React, { useEffect, useState, useCallback } from 'react';
import { useTranslations, useLocale } from 'next-intl';
import { useRouter } from 'next/navigation';
import {
  DndContext, closestCenter, KeyboardSensor, PointerSensor,
  useSensor, useSensors, DragEndEvent,
} from '@dnd-kit/core';
import { sortableKeyboardCoordinates, arrayMove } from '@dnd-kit/sortable';
import { useApiClient } from '@/lib/apiClient';
import { formatGymDate, formatGymDateTime } from '@/lib/gymFormat';
import { useGymFormatSettings } from '@/lib/useGymFormatSettings';
import { useGym } from '@/context/GymContext';
import { useModuleAccess } from '@/lib/useModuleAccess';
import { useToast } from '@/components/Toast';
import { CrudModal } from '@/components/CrudModal';
import { ViewAuditLogButton } from '@/components/ViewAuditLogButton';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { StatusBadge } from '@/components/StatusBadge';
import { StatusToggle } from '@/components/StatusToggle';
import { StatusFilter } from '@/components/StatusFilter';
import { type ContextMenuItem } from '@/components/ContextMenu';
import { cardSurfaceStyle, primaryBtnSmall, primaryBtnStyle, readOnlyStyle } from '@/components/ui';
import {
  LIST_GRID_ROW_CLASS, LIST_MIN_WIDTH_CLASS,
  listScrollerClass,
} from '@/components/listChrome';
import { FilterBar, FilterField, filterControlStyle } from '@/components/FilterBar';
import { CardGrid } from '@/components/CardGrid';
import { ExerciseViewToggle, useExerciseViewMode } from '@/components/exercises/ExerciseViewToggle';
import { CardSection } from '@/components/CardSection';
import { cardSectionTitleStyle } from '@/components/CardSectionHeader';
import { CardDetailRow } from '@/components/CardDetailRow';
import { WorkoutTemplateTree, WtHierarchy, TemplateDropTarget } from './WorkoutTemplateTree';
import { ImportWorkoutTemplatesModal, type ImportTemplatesResult } from './ImportWorkoutTemplatesModal';
import { cascadeResultParts } from './cascadeImportPreview';
import { WorkoutTemplateCard } from './WorkoutTemplateCard';
import { useInlineNewTemplate } from './InlineNewTemplateRow';
import { ReadOnlyTranslatedValue, WorkoutTemplateTextFields, useWorkoutTemplateLocales } from './WorkoutTemplateTextFields';
import { EMPTY_TEXTS, textsFromRow, textsPayload, type WorkoutTemplateTexts } from './workoutTemplateTranslations';
import {
  canResyncWithSystem, templateSource, toNumBlocks,
  DEFAULT_WORKOUT_TEMPLATE_SORT, workoutTemplateColumnSortKey, type WorkoutTemplateSortKey,
} from './workoutTemplateList';
import { appendListSortParams, nextSort, type ListSort } from '@/lib/listSort';
import { SortableHeaderLabel, headerAriaSort, sortableHeaderBandStyle } from '@/components/SortableHeader';
import {
  CELL_CLASS, LIST_COLUMNS, LIST_COLUMN_GAP, LIST_GRID_COLUMNS, LIST_MIN_WIDTH, ROW_PADDING_X,
  WorkoutTemplateRowCells,
} from './WorkoutTemplateRowCells';
import {
  bodyTextColor, cardMutedTextStyle, formControlStyle, formErrorStyle, formFieldLabelStyle,
  inlineActionsRowStyle, mutedTextColor, secondaryBtnSmall, separatorColor,
} from '@/components/formChrome';

// ─── Types ────────────────────────────────────────────────────────────────────

export interface WorkoutTemplate {
  id: number;
  name: string;
  description: string | null;
  /** #3604: localized by the API for the request locale, falling back to the base value. */
  display_name?: string;
  display_description?: string | null;
  translations?: Record<string, string>;
  description_translations?: Record<string, { description?: string | null }>;
  notes: string | null;
  status: 'active' | 'inactive';
  blocks_count: number;
  /** #3335: the live block count, derived on read by the API. */
  num_blocks?: number;
  /** #3335: derived by the API — 'system' for a copy of a System template, else 'custom'. */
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
  items: WorkoutTemplate[];
  total: number;
  limit: number;
  offset: number;
}

interface CreatedByOption { name: string }

const STATUSES = ['active', 'inactive'] as const;

type EditForm = WorkoutTemplateTexts & {
  status: WorkoutTemplate['status'];
  notes: string;
};

const emptyEditForm: EditForm = { ...EMPTY_TEXTS, status: 'active', notes: '' };

// ─── Page ─────────────────────────────────────────────────────────────────────

export default function WorkoutTemplatesPage() {
  const t = useTranslations('workout_templates');
  const gymFmt = useGymFormatSettings();
  const tStatus = useTranslations('status');
  const locale = useLocale();
  const router = useRouter();
  const { apiFetch } = useApiClient();
  const { activeGymId, activeGym, loading: gymLoading } = useGym();
  const { toast } = useToast();

  // #613: impersonation-aware; read-only roles see controls disabled.
  const { canRead, canWrite, readOnlyTitle } = useModuleAccess('TRAINING');

  const [rows, setRows] = useState<WorkoutTemplate[]>([]);
  const [loading, setLoading] = useState(true);

  const [statusFilter, setStatusFilter] = useState('');
  const [nameInput, setNameInput] = useState('');
  const [nameQuery, setNameQuery] = useState('');
  const [createdByFilter, setCreatedByFilter] = useState('');
  const [createdByOptions, setCreatedByOptions] = useState<CreatedByOption[]>([]);
  // #3697: the clicked header's column, sorted by the API.
  const [sort, setSort] = useState<ListSort<WorkoutTemplateSortKey>>(DEFAULT_WORKOUT_TEMPLATE_SORT);
  const toggleSort = (key: WorkoutTemplateSortKey) => setSort((current) => nextSort(current, key));

  // Expandable rows + lazy-loaded hierarchy cache
  const [expanded, setExpanded] = useState<Set<number>>(new Set());
  const [hierarchies, setHierarchies] = useState<Record<number, WtHierarchy>>({});
  const [hierLoading, setHierLoading] = useState<Set<number>>(new Set());

  // Edit mode (General section inline edit)
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editForm, setEditForm] = useState<EditForm>(emptyEditForm);
  const [editSaving, setEditSaving] = useState(false);
  const [statusSavingId, setStatusSavingId] = useState<number | null>(null);
  const [editError, setEditError] = useState<string | null>(null);

  // Inline new row

  // Details modal
  const [details, setDetails] = useState<WorkoutTemplate | null>(null);

  // Delete confirm
  const [deleting, setDeleting] = useState<WorkoutTemplate | null>(null);

  // #3335 stage 2: Cards by default, the saved choice afterwards (the Exercises toggle).
  const [viewMode, setViewMode] = useExerciseViewMode();
  const [importOpen, setImportOpen] = useState(false);

  useEffect(() => { if (!gymLoading && !canRead) router.replace(`/${locale}`); }, [gymLoading, canRead]);

  // Debounce name search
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
      params.set('limit', '200');
      params.set('offset', '0');
      const res = await apiFetch<ListResponse>(`/workout-templates?${params.toString()}`);
      setRows(res.items);
    } catch (err: any) {
      toast(err.message ?? t('error_generic'));
    } finally {
      setLoading(false);
    }
  }, [activeGymId, statusFilter, nameQuery, createdByFilter, sort]);

  useEffect(() => { if (!gymLoading) load(); }, [gymLoading, load]);

  // #3567: the inline create row is shared with Cordel's Base list.
  const textLocales = useWorkoutTemplateLocales('/workout-templates/locales');
  const inlineNew = useInlineNewTemplate({
    locales: textLocales,
    create: (payload) => apiFetch<WorkoutTemplate>('/workout-templates', { method: 'POST', body: JSON.stringify(payload) }),
    onCreated: load,
  });

  useEffect(() => {
    if (!activeGymId || gymLoading) return;
    apiFetch<CreatedByOption[]>('/workout-templates/created-by-options')
      .then(setCreatedByOptions)
      .catch(() => {});
  }, [activeGymId, gymLoading]);

  // ─── Expand / hierarchy ───────────────────────────────────────────────────

  async function loadHierarchy(id: number) {
    if (hierarchies[id] || hierLoading.has(id)) return;
    setHierLoading((prev) => new Set(prev).add(id));
    try {
      const h = await apiFetch<WtHierarchy>(`/workout-templates/${id}`);
      setHierarchies((prev) => ({ ...prev, [id]: h }));
    } catch (err: any) {
      toast(err.message ?? t('error_generic'));
    } finally {
      setHierLoading((prev) => { const next = new Set(prev); next.delete(id); return next; });
    }
  }

  function toggleExpand(id: number) {
    if (editingId === id) return;
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
    loadHierarchy(id);
  }

  const refetchBranch = useCallback(async (id: number) => {
    try {
      const h = await apiFetch<WtHierarchy>(`/workout-templates/${id}`);
      setHierarchies((prev) => ({ ...prev, [id]: h }));
    } catch (err: any) {
      toast(err.message ?? t('error_generic'));
    }
  }, [apiFetch]);

  // ─── Inline new ──────────────────────────────────────────────────────────

  function openInlineNew() {
    // The inline form and the block tree live in the List view.
    if (viewMode !== 'list') setViewMode('list');
    inlineNew.openRow();
  }

  // ─── Edit (General section) ───────────────────────────────────────────────

  /**
   * #3485: Edit mode opens a server-side checkpoint of the template's blocks
   * and exercises (#3482's device) — the tree persists each change at once, so
   * Cancel restores the checkpoint and Save drops it. Only one template is in
   * Edit mode at a time, and nothing is editable outside it.
   */
  async function openEdit(wt: WorkoutTemplate) {
    if (editingId === wt.id) return; // re-checkpointing would lose what Cancel restores
    if (editingId !== null) await cancelEdit();
    try {
      await apiFetch(`/workout-templates/${wt.id}/edit-session`, { method: 'POST' });
    } catch (err: any) {
      toast(err.message ?? t('error_generic'));
      return;
    }
    if (viewMode !== 'list') setViewMode('list');
    setEditingId(wt.id);
    setEditForm({
      ...textsFromRow(wt),
      status: wt.status,
      notes: wt.notes ?? '',
    });
    setEditError(null);
    setExpanded((prev) => new Set([...prev, wt.id]));
    loadHierarchy(wt.id);
  }

  async function cancelEdit() {
    const id = editingId;
    setEditingId(null); setEditError(null);
    if (id === null) return;
    try {
      await apiFetch(`/workout-templates/${id}/edit-session/cancel`, { method: 'POST' });
    } catch (err: any) {
      toast(err.message ?? t('error_generic'));
    }
    await refetchBranch(id);
    load();
  }

  async function handleSave(wt: WorkoutTemplate) {
    if (!editForm.name.trim()) { setEditError(t('error_required')); return; }
    setEditSaving(true); setEditError(null);
    try {
      await apiFetch(`/workout-templates/${wt.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          ...textsPayload(editForm),
          status: editForm.status,
          notes: editForm.notes.trim() || null,
        }),
      });
      await apiFetch(`/workout-templates/${wt.id}/edit-session`, { method: 'DELETE' });
      setEditingId(null);
      load();
    } catch (err: any) {
      setEditError(err.message ?? t('error_generic'));
    } finally {
      setEditSaving(false);
    }
  }

  // ─── Status toggle (#4257 stage 3) ─────────────────────────────────────────
  // The expanded card's one Status control, in its top-right corner, in place of
  // the General section's Status dropdown (the Spaces / Centers pattern, stage 1).
  // In Edit mode it sets the draft the card's Save sends; on the read-only card it
  // persists at once through the existing `PUT /workout-templates/:id` with a
  // status-only body, so every rule that PUT applies is unchanged.
  async function handleStatusChange(wt: WorkoutTemplate, next: WorkoutTemplate['status']) {
    if (editingId === wt.id) { setEditForm((f) => ({ ...f, status: next })); return; }
    setStatusSavingId(wt.id);
    try {
      await apiFetch(`/workout-templates/${wt.id}`, { method: 'PUT', body: JSON.stringify({ status: next }) });
      load();
    } catch (err: any) {
      toast(err.message ?? t('error_generic'));
    } finally {
      setStatusSavingId(null);
    }
  }

  function renderStatusToggle(wt: WorkoutTemplate) {
    const isEditing = editingId === wt.id;
    return (
      <div style={{ display: 'flex', justifyContent: 'flex-end', margin: '0 0 4px' }}>
        <StatusToggle
          tone="theme"
          ariaLabel={t('label_status')}
          options={STATUSES.map((s) => ({ value: s, label: tStatus(s) }))}
          value={isEditing ? editForm.status : wt.status}
          onChange={(next) => handleStatusChange(wt, next as WorkoutTemplate['status'])}
          disabled={!canWrite || statusSavingId === wt.id || (isEditing && editSaving)}
          title={!canWrite ? readOnlyTitle : undefined}
        />
      </div>
    );
  }

  // ─── Resync with System (#3335, the Exercises' #2302) ─────────────────────

  async function handleResync(wt: WorkoutTemplate) {
    try {
      const res = await apiFetch<{ updated: string[] }>(`/workout-templates/${wt.id}/resync-with-system`, { method: 'POST' });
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
    toast(cascadeResultParts(result).map(([key, n]) => t(key, { n })).join(' '), 'success');
    load();
  }

  /** The `⋮` actions of one template — shared by the list row and the card. */
  function templateMenuItems(wt: WorkoutTemplate): ContextMenuItem[] {
    const roTitle = canWrite ? undefined : readOnlyTitle;
    return [
      { kind: 'details' as const, label: t('details'), onClick: () => setDetails(wt) },
      { kind: 'edit' as const, label: t('edit'), onClick: () => openEdit(wt), disabled: !canWrite, title: roTitle },
      { label: t('duplicate'), onClick: () => handleDuplicate(wt), disabled: !canWrite, title: roTitle },
      ...(canResyncWithSystem(wt)
        ? [{ label: t('resync_with_system'), onClick: () => handleResync(wt), disabled: !canWrite, title: roTitle }]
        : []),
      { kind: 'delete' as const, label: t('delete'), onClick: () => setDeleting(wt), danger: true, disabled: !canWrite, title: roTitle },
    ];
  }

  // ─── Duplicate ────────────────────────────────────────────────────────────

  async function handleDuplicate(wt: WorkoutTemplate) {
    try {
      const created = await apiFetch<WorkoutTemplate>(`/workout-templates/${wt.id}/duplicate`, { method: 'POST' });
      toast(t('duplicated'), 'success');
      await load();
      openEdit(created);
    } catch (err: any) {
      toast(err.message ?? t('error_generic'));
    }
  }

  // ─── Delete ───────────────────────────────────────────────────────────────

  async function handleDelete() {
    if (!deleting) return;
    try {
      await apiFetch(`/workout-templates/${deleting.id}`, { method: 'DELETE' });
      setDeleting(null);
      if (editingId === deleting.id) setEditingId(null);
      setExpanded((prev) => { const next = new Set(prev); next.delete(deleting.id); return next; });
      load();
    } catch (err: any) {
      setDeleting(null);
      toast(err.message ?? t('error_generic'));
    }
  }

  // ─── DnD (cross-template block moves) ─────────────────────────────────────

  const sensors = useSensors(
    useSensor(PointerSensor),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  async function moveBlock(sourceId: number, blockId: number, targetId: number, position: number | null) {
    // #3485: a block leaving the template in Edit mode would escape its checkpoint.
    if (editingId !== null) return;
    const src = hierarchies[sourceId];
    const block = src?.blocks?.find((b) => b.id === blockId);
    if (src?.blocks && block) {
      setHierarchies((prev) => {
        const next = { ...prev, [sourceId]: { ...src, blocks: src.blocks!.filter((b) => b.id !== blockId) } };
        const tgt = prev[targetId];
        if (tgt?.blocks !== undefined) {
          const list = [...(tgt.blocks ?? [])];
          const at = position === null ? list.length : Math.min(position - 1, list.length);
          list.splice(at, 0, block);
          next[targetId] = { ...tgt, blocks: list };
        }
        return next;
      });
    }
    try {
      await apiFetch(`/workout-templates/${sourceId}/blocks/${blockId}/move`, {
        method: 'PUT',
        body: JSON.stringify({ target_workout_template_id: targetId, position }),
      });
    } catch (err: any) {
      toast(err.message ?? t('error_generic'));
    }
    refetchBranch(sourceId);
    if (hierarchies[targetId]) refetchBranch(targetId);
  }

  async function onDragEnd(e: DragEndEvent) {
    const activeId = String(e.active.id);
    const overId = e.over ? String(e.over.id) : null;
    if (!overId || activeId === overId) return;

    if (activeId.startsWith('ex:')) {
      const [, tplStr, blockStr, exStr] = activeId.split(':');
      if (!overId.startsWith(`ex:${tplStr}:${blockStr}:`)) return;
      const templateId = Number(tplStr);
      const blockId = Number(blockStr);
      const exId = Number(exStr);
      const overExId = Number(overId.split(':')[3]);
      const h = hierarchies[templateId];
      const block = h?.blocks?.find((b) => b.id === blockId);
      if (!block?.exercises) return;
      const oldIndex = block.exercises.findIndex((x) => x.id === exId);
      const newIndex = block.exercises.findIndex((x) => x.id === overExId);
      if (oldIndex < 0 || newIndex < 0 || oldIndex === newIndex) return;
      const reordered = arrayMove(block.exercises, oldIndex, newIndex);
      setHierarchies((prev) => ({
        ...prev,
        [templateId]: { ...h!, blocks: h!.blocks!.map((b) => (b.id === blockId ? { ...b, exercises: reordered } : b)) },
      }));
      try {
        await apiFetch(`/workout-templates/${templateId}/blocks/${blockId}/exercises/reorder`, {
          method: 'PUT', body: JSON.stringify({ order: reordered.map((x) => x.id) }),
        });
      } catch (err: any) {
        toast(err.message ?? t('error_generic'));
        refetchBranch(templateId);
      }
      return;
    }

    if (activeId.startsWith('block:')) {
      const [, srcStr, blockStr] = activeId.split(':');
      const sourceId = Number(srcStr);
      const blockId = Number(blockStr);
      const src = hierarchies[sourceId];
      if (!src?.blocks) return;

      if (overId.startsWith('block:')) {
        const [, overTplStr, overBlockStr] = overId.split(':');
        const overTplId = Number(overTplStr);
        const overBlockId = Number(overBlockStr);
        if (overTplId === sourceId) {
          const oldIndex = src.blocks.findIndex((b) => b.id === blockId);
          const newIndex = src.blocks.findIndex((b) => b.id === overBlockId);
          if (oldIndex < 0 || newIndex < 0 || oldIndex === newIndex) return;
          const reordered = arrayMove(src.blocks, oldIndex, newIndex);
          setHierarchies((prev) => ({ ...prev, [sourceId]: { ...src, blocks: reordered } }));
          try {
            await apiFetch(`/workout-templates/${sourceId}/blocks/reorder`, {
              method: 'PUT', body: JSON.stringify({ order: reordered.map((b) => b.id) }),
            });
          } catch (err: any) {
            toast(err.message ?? t('error_generic'));
            refetchBranch(sourceId);
          }
        } else {
          const tgt = hierarchies[overTplId];
          const idx = tgt?.blocks ? tgt.blocks.findIndex((b) => b.id === overBlockId) : -1;
          await moveBlock(sourceId, blockId, overTplId, idx >= 0 ? idx + 1 : null);
        }
        return;
      }

      if (overId.startsWith('tmpl:')) {
        const targetId = Number(overId.split(':')[1]);
        if (targetId !== sourceId) await moveBlock(sourceId, blockId, targetId, null);
      }
    }
  }

  // ─── Render ───────────────────────────────────────────────────────────────

  function fmtDate(iso: string) {
    return formatGymDate(iso, gymFmt);
  }

  function renderRow(wt: WorkoutTemplate) {
    const isExpanded = expanded.has(wt.id);
    const isEditing = editingId === wt.id;
    const h = hierarchies[wt.id];

    return (
      <div key={wt.id} style={cardStyle}>
        {/* Collapsed header */}
        <div
          className={LIST_GRID_ROW_CLASS}
          style={rowStyle}
          onClick={() => toggleExpand(wt.id)}
          role="button"
          tabIndex={0}
          onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') toggleExpand(wt.id); }}
        >
          <WorkoutTemplateRowCells
            template={wt}
            expanded={isExpanded}
            menuItems={templateMenuItems(wt)}
            fmtDate={fmtDate}
            nameSlot={(name) => <TemplateDropTarget templateId={wt.id}>{name}</TemplateDropTarget>}
          />
        </div>

        {/* Inline edit form */}
        {isEditing && (
          <div style={{ padding: '16px 20px 20px', borderTop: '1px solid var(--gd-card-border, #eee)' }}>
            {renderStatusToggle(wt)}
            <CardSection label={t('section_general')} first>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                <WorkoutTemplateTextFields
                  texts={editForm}
                  onChange={(next) => setEditForm({ ...editForm, ...next })}
                  locales={textLocales}
                  autoFocus
                  multilineDescription
                  wideDescription
                />
                <div style={{ gridColumn: '1 / -1' }}>
                  <label style={formFieldLabelStyle}>{t('label_notes_for_member')}</label>
                  <textarea
                    value={editForm.notes}
                    onChange={(e) => setEditForm({ ...editForm, notes: e.target.value })}
                    rows={3}
                    placeholder={t('notes_placeholder')}
                    style={{ ...formControlStyle, resize: 'vertical' }}
                  />
                </div>
              </div>
            </CardSection>

            <CardSection label={t('section_workout_structure')}>
              {hierLoading.has(wt.id) ? (
                <p style={{ ...cardMutedTextStyle, margin: '4px 0 12px' }}>{t('loading')}</p>
              ) : h ? (
                <WorkoutTemplateTree
                  templateId={wt.id}
                  hierarchy={h}
                  canWrite={!!canWrite && isEditing}
                  onChanged={() => refetchBranch(wt.id)}
                />
              ) : null}
            </CardSection>

            {editError && <p style={formErrorStyle}>{editError}</p>}
            <div style={{ ...inlineActionsRowStyle, marginTop: 16 }}>
              <button onClick={cancelEdit} style={secondaryBtnSmall}>{t('cancel')}</button>
              <button onClick={() => handleSave(wt)} disabled={editSaving} style={primaryBtnSmall()}>
                {editSaving ? t('saving') : t('save_changes')}
              </button>
            </div>
          </div>
        )}

        {/* Read-only expanded sections */}
        {isExpanded && !isEditing && (
          <div style={{ padding: '16px 20px 20px', borderTop: '1px solid var(--gd-card-border, #eee)' }}>
            {renderStatusToggle(wt)}
            <CardSection label={t('section_general')} first>
              <CardDetailRow
                label={t('label_name')}
                value={<ReadOnlyTranslatedValue field="name" value={wt.display_name || wt.name} texts={textsFromRow(wt)} locales={textLocales} />}
              />
              <CardDetailRow
                label={t('label_description')}
                value={<ReadOnlyTranslatedValue field="description" value={(wt.display_description ?? wt.description) || '—'} texts={textsFromRow(wt)} locales={textLocales} />}
              />
              <CardDetailRow
                label={t('label_notes_for_member')}
                value={<span style={{ whiteSpace: 'pre-wrap' }}>{wt.notes || '—'}</span>}
              />
            </CardSection>

            <CardSection label={t('section_workout_structure')}>
              {hierLoading.has(wt.id) ? (
                <p style={{ ...cardMutedTextStyle, margin: '4px 0 12px' }}>{t('loading')}</p>
              ) : h ? (
                <WorkoutTemplateTree
                  templateId={wt.id}
                  hierarchy={h}
                  canWrite={false}
                  onChanged={() => refetchBranch(wt.id)}
                />
              ) : null}
            </CardSection>
          </div>
        )}
      </div>
    );
  }

  if (gymLoading || !canRead) return null;

  return (
    <div>
      {/* Header (#3335 stage 2: the Exercises page's title + actions) */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 20, gap: 12, flexWrap: 'wrap' }}>
        <h1 style={{ margin: 0 }}>{t('title')}</h1>
        <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
          <button onClick={() => setImportOpen(true)} title={readOnlyTitle} style={readOnlyStyle(primaryBtnStyle(), !canWrite)} disabled={!canWrite}>
            {t('import_system_templates')}
          </button>
          <button onClick={openInlineNew} title={readOnlyTitle} style={readOnlyStyle(primaryBtnStyle(), !canWrite)} disabled={!canWrite || inlineNew.open}>{t('add')}</button>
        </div>
      </div>

      <FilterBar>
        <FilterField label={t('filter_search')} htmlFor="wt-search">
          <input
            id="wt-search"
            type="search"
            value={nameInput}
            onChange={(e) => setNameInput(e.target.value)}
            placeholder={t('filter_name')}
            style={filterControlStyle}
          />
        </FilterField>
        <FilterField label={t('label_created_by')} htmlFor="wt-created-by">
          <select id="wt-created-by" value={createdByFilter} onChange={(e) => setCreatedByFilter(e.target.value)} style={filterControlStyle}>
            <option value="">{t('filter_created_by_all')}</option>
            {createdByOptions.map((o) => <option key={o.name} value={o.name}>{o.name}</option>)}
          </select>
        </FilterField>
        <FilterField label={t('label_status')} htmlFor="wt-status">
          <StatusFilter
            id="wt-status"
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
      {viewMode === 'cards' && !inlineNew.open && (
        <div style={{ display: 'flex', gap: 16, alignItems: 'center', marginBottom: 12, fontSize: 13, color: '#666' }}>
          {(['name', 'status', 'created_at'] as const).map((key) => (
            <SortableHeaderLabel key={key} label={t(`col_${key}`)} sortKey={key} sort={sort} onSort={toggleSort} />
          ))}
        </div>
      )}

      {loading ? (
        <p style={{ color: '#888' }}>{t('loading')}</p>
      ) : rows.length === 0 && !inlineNew.open ? (
        <p style={{ color: '#888' }}>{t('empty')}</p>
      ) : viewMode === 'cards' && !inlineNew.open ? (
        <CardGrid>
          {rows.map((wt) => (
            <WorkoutTemplateCard key={wt.id} template={wt} menuItems={templateMenuItems(wt)} />
          ))}
        </CardGrid>
      ) : (
        /* The header band and the cards share LIST_GRID_COLUMNS and scroll
           together, so they cannot fall out of line, and a narrow viewport
           scrolls the list instead of the page (#1011). */
        <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
          <div className={listScrollerClass('collapse')} style={{ overflowX: 'auto' }}>
            <div className={LIST_MIN_WIDTH_CLASS} style={{ minWidth: LIST_MIN_WIDTH }}>
              {/* Column headers */}
              <div className={LIST_GRID_ROW_CLASS} style={colHeaderStyle}>
                {LIST_COLUMNS.map((col) => {
                  const sortKey = workoutTemplateColumnSortKey(col.key, 'gym');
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
              {inlineNew.row}

              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {rows.map(renderRow)}
              </div>
            </div>
          </div>
        </DndContext>
      )}

      <ImportWorkoutTemplatesModal
        open={importOpen}
        onCancel={() => setImportOpen(false)}
        onImported={handleImported}
      />

      {/* Details modal */}
      <CrudModal
        open={details !== null}
        title={t('details_title')}
        error={null}
        saving={false}
        hideSave
        cancelLabel={t('details_close')}
        saveLabel=""
        extraFooter={<ViewAuditLogButton entityType="workout_template" entityId={details?.id} onNavigate={() => setDetails(null)} />}
        onCancel={() => setDetails(null)}
        onSave={() => setDetails(null)}
      >
        {details && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div style={cardSectionTitleStyle}>{t('section_general')}</div>
            <div>
              <span style={detailLabelStyle}>{t('details_name')}</span>
              <p style={{ margin: '2px 0 0', fontSize: 15, fontWeight: 500 }}>{details.name}</p>
            </div>
            <div>
              <span style={detailLabelStyle}>{t('details_description')}</span>
              <p style={{ margin: '2px 0 0', fontSize: 14, whiteSpace: 'pre-wrap', color: details.description ? bodyTextColor : mutedTextColor }}>
                {details.description ?? '—'}
              </p>
            </div>
            <div>
              <span style={detailLabelStyle}>{t('details_status')}</span>
              <div style={{ marginTop: 4 }}>
                <StatusBadge status={details.status} label={tStatus(details.status)} />
              </div>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
              <div>
                <span style={detailLabelStyle}>{t('col_blocks')}</span>
                <p style={{ margin: '2px 0 0', fontSize: 14 }}>{toNumBlocks(details)}</p>
              </div>
              <div>
                <span style={detailLabelStyle}>{t('col_source')}</span>
                <p style={{ margin: '2px 0 0', fontSize: 14 }}>{templateSource(details) === 'system' ? t('source_system') : t('source_custom')}</p>
              </div>
            </div>
            <div>
              <span style={detailLabelStyle}>{t('label_notes_for_member')}</span>
              <p style={{ margin: '2px 0 0', fontSize: 14, whiteSpace: 'pre-wrap', color: details.notes ? bodyTextColor : mutedTextColor }}>
                {details.notes ?? '—'}
              </p>
            </div>

            <hr style={{ margin: '4px 0', border: 'none', borderTop: `1px solid ${separatorColor}` }} />
            <div style={cardSectionTitleStyle}>Audit</div>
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

// ─── Styles ───────────────────────────────────────────────────────────────────

const cardStyle: React.CSSProperties = { ...cardSurfaceStyle, overflow: 'hidden' };

const rowStyle: React.CSSProperties = {
  display: 'grid', gridTemplateColumns: LIST_GRID_COLUMNS,
  alignItems: 'center', gap: LIST_COLUMN_GAP, padding: `12px ${ROW_PADDING_X}px`,
  cursor: 'pointer', userSelect: 'none',
};

const colHeaderStyle: React.CSSProperties = {
  display: 'grid', gridTemplateColumns: LIST_GRID_COLUMNS,
  alignItems: 'center', padding: `8px ${ROW_PADDING_X}px`, gap: LIST_COLUMN_GAP,
  // #3697: the Billing Events header's type and hairline.
  ...sortableHeaderBandStyle,
};

const detailLabelStyle: React.CSSProperties = {
  fontSize: 11, fontWeight: 600, color: mutedTextColor, textTransform: 'uppercase', letterSpacing: '0.04em',
};
