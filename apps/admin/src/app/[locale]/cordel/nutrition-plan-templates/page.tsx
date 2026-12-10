'use client';

import React, { useEffect, useState, useCallback } from 'react';
import { useTranslations } from 'next-intl';
import { useApiClient } from '@/lib/apiClient';
import { useToast } from '@/components/Toast';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { CrudModal, FormLabel } from '@/components/CrudModal';
import { StatusBadge } from '@/components/StatusBadge';
import { StatusToggle } from '@/components/StatusToggle';
import { ContextMenu, type ContextMenuItem } from '@/components/ContextMenu';
import { SourceChip } from '@/components/SourceChip';
import { FilterBar, FilterField, filterControlStyle } from '@/components/FilterBar';
import { CardGrid } from '@/components/CardGrid';
import { ExerciseViewToggle, useExerciseViewMode } from '@/components/exercises/ExerciseViewToggle';
import { cardSurfaceStyle, primaryBtnStyle } from '@/components/ui';
import { formControlStyle } from '@/components/formChrome';
import {
  LIST_GRID_ROW_CLASS, LIST_MIN_WIDTH_CLASS, type ListGridColumn,
  listCellClasses, listScrollerClass,
} from '@/components/listChrome';
import {
  NutritionPlanTree,
  Hierarchy,
} from '../../nutrition/nutrition-plan-templates/NutritionPlanTree';
import { NutritionPlanTemplateCard } from '../../nutrition/nutrition-plan-templates/NutritionPlanTemplateCard';
import {
  EMPTY_TEMPLATE_FORM, NUM_DAYS_OPTIONS, templateFormFromRow, templatePayload, toNumDays,
  type TemplateForm,
  DEFAULT_NUTRITION_PLAN_TEMPLATE_SORT, nutritionPlanTemplateColumnSortKey, type NutritionPlanTemplateSortKey,
} from '../../nutrition/nutrition-plan-templates/nutritionPlanTemplateList';
import { appendListSortParams, nextSort, type ListSort } from '@/lib/listSort';
import { WorkoutTemplateTextFields, useWorkoutTemplateLocales } from '../../workout-templates/WorkoutTemplateTextFields';
import { MemberNotesField } from '@/components/MemberNotesField';
import { SortableHeaderLabel, headerAriaSort, sortableHeaderBandStyle } from '@/components/SortableHeader';

const API_BASE = '/platform/nutrition-plan-templates';

interface BaseTemplate {
  id: number;
  gym_id: null;
  name: string;
  description: string | null;
  member_notes?: string | null;
  /** #4014: the name and description in the caller's language, and every language's. */
  display_name?: string | null;
  display_description?: string | null;
  display_member_notes?: string | null;
  translations?: Record<string, string> | null;
  description_translations?: Record<string, { description?: string | null }> | null;
  member_notes_translations?: Record<string, { member_notes?: string | null }> | null;
  num_days: number;
  status: 'active' | 'inactive' | 'draft' | 'deleted';
  day_count: number;
  created_at: string;
  created_by: string | null;
  modified_at: string | null;
}

/**
 * #3333 stage 2: the Base list wears the Exercises listing — title + actions, a
 * search bar, the Cards/List toggle and the column layout with Days in place of
 * Primary Muscles. Every row here is a System template, so the Source column
 * always reads System sourced.
 */
interface ListColumn extends ListGridColumn {
  labelKey?: string;
  width: number;
  grow?: number;
}

const LIST_COLUMNS: ListColumn[] = [
  { key: 'name', labelKey: 'col_name', width: 140, grow: 2, mobile: 'name' },
  { key: 'description', labelKey: 'col_description', width: 160, grow: 3, mobile: 'secondary' },
  { key: 'days', labelKey: 'col_days', width: 60, mobile: 'secondary' },
  { key: 'created_at', labelKey: 'col_created_at', width: 90, mobile: 'secondary' },
  { key: 'created_by', labelKey: 'col_created_by', width: 120, mobile: 'secondary' },
  { key: 'source', labelKey: 'col_source', width: 110, mobile: 'secondary' },
  { key: 'status', labelKey: 'col_status', width: 80, mobile: 'keep' },
  { key: 'expand', width: 13, mobile: 'keep' },
  { key: 'actions', width: 32, mobile: 'actions' },
];

const CELL_CLASS = listCellClasses(LIST_COLUMNS);
const LIST_COLUMN_GAP = 12;
const ROW_PADDING_X = 20;
const LIST_GRID_COLUMNS = LIST_COLUMNS
  .map((c) => (c.grow ? `minmax(${c.width}px, ${c.grow}fr)` : `${c.width}px`))
  .join(' ');
const LIST_MIN_WIDTH =
  LIST_COLUMNS.reduce((sum, c) => sum + c.width, 0)
  + LIST_COLUMN_GAP * (LIST_COLUMNS.length - 1)
  + ROW_PADDING_X * 2;

/** The statuses a Base template offers, in the order its dropdown listed them. */
const BASE_STATUSES = ['draft', 'active', 'inactive'] as const;

const BASE_EMPTY_FORM: TemplateForm = { ...EMPTY_TEMPLATE_FORM, status: 'draft' };

export default function CordelNutritionPlanTemplatesPage() {
  const t = useTranslations('nutrition_plan_templates');
  const tStatus = useTranslations('status');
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
  const [expandedId, setExpandedId] = useState<number | null>(null);
  const [hierarchy, setHierarchy] = useState<Hierarchy | null>(null);
  const [hierarchyLoading, setHierarchyLoading] = useState(false);

  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState<TemplateForm>(BASE_EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const [editing, setEditing] = useState<BaseTemplate | null>(null);
  const [editForm, setEditForm] = useState<TemplateForm>(BASE_EMPTY_FORM);

  const [deleting, setDeleting] = useState<BaseTemplate | null>(null);
  const [statusSavingId, setStatusSavingId] = useState<number | null>(null);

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

  async function expand(id: number) {
    if (expandedId === id) { setExpandedId(null); setHierarchy(null); return; }
    setExpandedId(id);
    setHierarchyLoading(true);
    try {
      setHierarchy(await apiFetch<Hierarchy>(`${API_BASE}/${id}/hierarchy`));
    } catch { setHierarchy(null); } finally { setHierarchyLoading(false); }
  }

  async function reloadHierarchy() {
    if (!expandedId) return;
    try { setHierarchy(await apiFetch<Hierarchy>(`${API_BASE}/${expandedId}/hierarchy`)); } catch { /* ignore */ }
  }

  async function handleCreate() {
    const payload = templatePayload(form);
    if (!payload.ok) { setFormError(t(payload.errorKey)); return; }
    setSaving(true); setFormError(null);
    try {
      await apiFetch(API_BASE, { method: 'POST', body: JSON.stringify(payload.body) });
      setCreating(false); setForm(BASE_EMPTY_FORM);
      toast(t('created'), 'success');
      load();
    } catch (e: any) {
      setFormError(e.message ?? t('error_generic'));
    } finally { setSaving(false); }
  }

  async function handleEdit() {
    if (!editing) return;
    const payload = templatePayload(editForm);
    if (!payload.ok) { setFormError(t(payload.errorKey)); return; }
    setSaving(true); setFormError(null);
    try {
      await apiFetch(`${API_BASE}/${editing.id}`, { method: 'PUT', body: JSON.stringify(payload.body) });
      setEditing(null);
      toast(t('updated'), 'success');
      load();
    } catch (e: any) {
      setFormError(e.message ?? t('error_generic'));
    } finally { setSaving(false); }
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
      if (expandedId === deleting.id) { setExpandedId(null); setHierarchy(null); }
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
        kind: 'edit' as const, label: t('edit'),
        onClick: () => {
          setEditing(tpl);
          setEditForm(templateFormFromRow(tpl));
          setFormError(null);
        },
      },
      { kind: 'delete' as const, label: t('delete'), danger: true, onClick: () => setDeleting(tpl) },
    ];
  }

  function renderRow(tpl: BaseTemplate) {
    const isExpanded = expandedId === tpl.id;
    return (
      <div key={tpl.id} style={rowCardStyle}>
        <div className={LIST_GRID_ROW_CLASS} style={rowStyle} onClick={() => expand(tpl.id)}>
          <span className={CELL_CLASS.name} title={tpl.display_name ?? tpl.name} style={{ fontWeight: 600, fontSize: 15, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{tpl.display_name ?? tpl.name}</span>
          <span className={CELL_CLASS.description} style={{ fontSize: 13, color: 'var(--gd-text-secondary, #666)', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{(tpl.display_description ?? tpl.description) || '—'}</span>
          <span className={CELL_CLASS.days} style={{ fontSize: 13, color: 'var(--gd-text-secondary, #555)' }}>{toNumDays(tpl.num_days)}</span>
          <span className={CELL_CLASS.created_at} style={{ fontSize: 13, color: 'var(--gd-text-muted, #888)' }}>{tpl.created_at?.slice(0, 10) ?? '—'}</span>
          <span className={CELL_CLASS.created_by} style={{ fontSize: 13, color: 'var(--gd-text-secondary, #555)', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{tpl.created_by ?? '—'}</span>
          <span className={CELL_CLASS.source}><SourceChip system label={t('source_system')} /></span>
          <span className={CELL_CLASS.status}><StatusBadge status={tpl.status} label={tStatus(tpl.status as any)} /></span>
          <span className={CELL_CLASS.expand} style={{ fontSize: 13, color: 'var(--gd-text-muted, #aaa)', display: 'inline-block', transform: isExpanded ? 'rotate(180deg)' : 'none', transition: 'transform 0.15s' }}>▾</span>
          <span className={CELL_CLASS.actions} onClick={(e) => e.stopPropagation()}>
            <ContextMenu ariaLabel={t('col_actions')} items={menuItems(tpl)} />
          </span>
        </div>
        {isExpanded && (
          <div style={{ borderTop: '1px solid var(--gd-card-border, #ececf0)' }}>
            {/* #4257 stage 4: the one Status control, top right of the expanded card. */}
            <div style={{ display: 'flex', justifyContent: 'flex-end', padding: '12px 20px 0' }}>
              <StatusToggle
                tone="theme"
                ariaLabel={t('label_status')}
                options={BASE_STATUSES.map((s) => ({ value: s, label: tStatus(s) }))}
                value={tpl.status}
                onChange={(next) => persistStatus(tpl.id, next)}
                disabled={statusSavingId === tpl.id}
              />
            </div>
            {hierarchyLoading ? (
              <p style={{ fontSize: 13, color: 'var(--gd-text-muted, #9ca3af)', padding: '12px 20px', margin: 0 }}>{t('loading')}</p>
            ) : hierarchy ? (
              <NutritionPlanTree
                templateId={tpl.id}
                hierarchy={hierarchy}
                canWrite
                onChanged={reloadHierarchy}
                apiBase={API_BASE}
              />
            ) : (
              <p style={{ fontSize: 13, color: 'var(--gd-text-muted, #9ca3af)', padding: '12px 20px', margin: 0 }}>{t('hierarchy_failed')}</p>
            )}
          </div>
        )}
      </div>
    );
  }

  // #4257 stage 4: only the create form carries a Status field; an existing
  // template's status is the expanded card's toggle.
  function formFields(value: TemplateForm, onChange: (f: TemplateForm) => void, withStatus: boolean) {
    return (
      <>
        {/* #4014: the Name, Description and Member Notes carry the shared globe editor. */}
        <WorkoutTemplateTextFields
          texts={value}
          onChange={(next) => onChange({ ...value, ...next })}
          locales={textLocales}
          autoFocus
          multilineDescription
        />
        <MemberNotesField
          texts={value}
          onChange={(next) => onChange({ ...value, ...next })}
          locales={textLocales}
          label={t('label_member_notes')}
        />
        <FormLabel>{t('label_num_days')}</FormLabel>
        <select style={formControlStyle} value={value.num_days} onChange={e => onChange({ ...value, num_days: Number(e.target.value) })}>
          {NUM_DAYS_OPTIONS.map((n) => <option key={n} value={n}>{n}</option>)}
        </select>
        {withStatus && (
          <>
            <FormLabel>{t('label_status')}</FormLabel>
            <select style={formControlStyle} value={value.status} onChange={e => onChange({ ...value, status: e.target.value })}>
              {BASE_STATUSES.map((s) => <option key={s} value={s}>{tStatus(s)}</option>)}
            </select>
          </>
        )}
      </>
    );
  }

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 20, gap: 12, flexWrap: 'wrap' }}>
        <h1 style={{ margin: 0 }}>{t('base_title')}</h1>
        <button style={primaryBtnStyle()} onClick={() => { setForm(BASE_EMPTY_FORM); setFormError(null); setCreating(true); }}>{t('add_new')}</button>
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
      ) : templates.length === 0 ? (
        <p style={{ color: 'var(--gd-text-muted, #9ca3af)' }}>{t('base_empty')}</p>
      ) : viewMode === 'cards' ? (
        <CardGrid>
          {templates.map((tpl) => (
            <NutritionPlanTemplateCard key={tpl.id} template={tpl} menuItems={menuItems(tpl)} />
          ))}
        </CardGrid>
      ) : (
        <div className={listScrollerClass('collapse')} style={{ overflowX: 'auto' }}>
          <div className={LIST_MIN_WIDTH_CLASS} style={{ minWidth: LIST_MIN_WIDTH }}>
            <div className={LIST_GRID_ROW_CLASS} style={headerBandStyle}>
              {LIST_COLUMNS.map((col) => {
                const sortKey = nutritionPlanTemplateColumnSortKey(col.key, 'base');
                return (
                  <span key={col.key} className={CELL_CLASS[col.key]} role="columnheader" aria-sort={headerAriaSort(sort, sortKey)}>
                    {col.labelKey
                      ? <SortableHeaderLabel label={t(col.labelKey)} sortKey={sortKey} sort={sort} onSort={toggleSort} />
                      : null}
                  </span>
                );
              })}
            </div>
            {templates.map(renderRow)}
          </div>
        </div>
      )}

      <CrudModal
        open={creating}
        title={t('base_modal_add')}
        onCancel={() => setCreating(false)}
        onSave={handleCreate}
        saving={saving}
        error={formError}
        cancelLabel={t('cancel')}
        saveLabel={t('create')}
      >
        {formFields(form, setForm, true)}
      </CrudModal>

      <CrudModal
        open={editing !== null}
        title={t('base_modal_edit')}
        onCancel={() => setEditing(null)}
        onSave={handleEdit}
        saving={saving}
        error={formError}
        cancelLabel={t('cancel')}
        saveLabel={t('save_changes')}
      >
        {formFields(editForm, setEditForm, false)}
      </CrudModal>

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

const rowCardStyle: React.CSSProperties = { ...cardSurfaceStyle, marginBottom: 8, overflow: 'hidden' };
const rowStyle: React.CSSProperties = {
  display: 'grid', gridTemplateColumns: LIST_GRID_COLUMNS, alignItems: 'center',
  padding: `12px ${ROW_PADDING_X}px`, gap: LIST_COLUMN_GAP, cursor: 'pointer',
};
const headerBandStyle: React.CSSProperties = {
  display: 'grid', gridTemplateColumns: LIST_GRID_COLUMNS, alignItems: 'center',
  padding: `8px ${ROW_PADDING_X}px`, gap: LIST_COLUMN_GAP,
  // #3697: the Billing Events header's type and hairline.
  ...sortableHeaderBandStyle,
};
