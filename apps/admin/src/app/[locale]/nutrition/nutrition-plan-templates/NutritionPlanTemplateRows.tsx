'use client';

/**
 * #4433: the one rendering of a Nutrition Plan Template list, for a gym's own
 * templates (`nutrition/nutrition-plan-templates`) and Cordel's Base ones
 * (`cordel/nutrition-plan-templates`). The column declaration, the header band,
 * the row, the expanded card with its Status toggle and plan tree, the inline
 * Edit form and the inline create card live here once; each page keeps only its
 * own state, its endpoints and the actions that are its own (Import, Resync,
 * Assign and the gym's edit session on one side, nothing more on the other).
 *
 * Nothing here names an endpoint of its own: the plan tree takes the page's
 * `treeApiBase` (absent = the gym's `/nutrition-plan-templates`), and every
 * save goes through the page's callbacks.
 */
import React from 'react';
import { useTranslations } from 'next-intl';
import { formActionsRowStyle, inputControlColors, secondaryBtnStyle } from '@/components/formChrome';
import { formatGymDate } from '@/lib/gymFormat';
import { useGymFormatSettings } from '@/lib/useGymFormatSettings';
import { StatusBadge } from '@/components/StatusBadge';
import { StatusToggle } from '@/components/StatusToggle';
import { ContextMenu, type ContextMenuItem } from '@/components/ContextMenu';
import { SourceChip } from '@/components/SourceChip';
import { cardSurfaceStyle, primaryBtnStyle } from '@/components/ui';
import {
  LIST_GRID_ROW_CLASS, LIST_MIN_WIDTH_CLASS, type ListGridColumn,
  listCellClasses, listScrollerClass,
} from '@/components/listChrome';
import { SortableHeaderLabel, headerAriaSort, sortableHeaderBandStyle } from '@/components/SortableHeader';
import type { ListSort } from '@/lib/listSort';
import { NutritionPlanTree, type Hierarchy } from './NutritionPlanTree';
import { WorkoutTemplateTextFields } from '../../workout-templates/WorkoutTemplateTextFields';
import type { WorkoutTemplateLocales } from '../../workout-templates/workoutTemplateTranslations';
import { MemberNotesField } from '@/components/MemberNotesField';
import {
  NUM_DAYS_OPTIONS, templateSource, toNumDays, type TemplateForm,
  nutritionPlanTemplateColumnSortKey, type NutritionPlanTemplateSortKey,
} from './nutritionPlanTemplateList';

/** A row of either list: a gym's own template, or a Base one (`gym_id` null). */
export interface NutritionPlanTemplateRowData {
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
  status: string;
  /** #3333: the number of days the plan covers, 0..7. */
  num_days: number;
  /** #3333: derived by the API — 'system' for a copy of a System template, else 'custom'. */
  source?: 'system' | 'custom';
  gym_id?: string | null;
  created_by: string | null;
  created_at: string;
}

// ─── List columns ─────────────────────────────────────────────────────────────

/**
 * #1011 stage 4 — the row is laid out from one declaration rather than from
 * per-cell `flex`/`maxWidth` guesses (#637's shape). The template's name is the
 * row's identity and its status is the one state worth seeing without tapping;
 * the description, the author and the date are read in the expanded tree.
 */
interface ListColumn extends ListGridColumn {
  /** Header label, a key in the `nutrition_plan_templates` namespace. Absent = no title. */
  labelKey?: string;
  /** Fixed track width in px — also the minimum for a flexible column. */
  width: number;
  /** Set on a flexible column: it becomes minmax(width, growfr). */
  grow?: number;
}

// #3333 stage 2: the Exercises list's columns, with Days in place of Primary Muscles.
const LIST_COLUMNS: ListColumn[] = [
  { key: 'name', labelKey: 'col_name', width: 140, grow: 2, mobile: 'name' },
  { key: 'description', labelKey: 'col_description', width: 160, grow: 3, mobile: 'secondary' },
  { key: 'days', labelKey: 'col_days', width: 60, mobile: 'secondary' },
  { key: 'created_at', labelKey: 'col_created_at', width: 90, mobile: 'secondary' },
  { key: 'created_by', labelKey: 'col_created_by', width: 120, mobile: 'secondary' },
  { key: 'source', labelKey: 'col_source', width: 110, mobile: 'secondary' },
  { key: 'status', labelKey: 'col_status', width: 80, mobile: 'keep' },
  // The chevron is the row's own affordance rather than a value, so it stays.
  { key: 'expand', width: 13, mobile: 'keep' },
  { key: 'actions', width: 32, mobile: 'actions' },
];

/** The mobile class a column's header cell and its row cells share (#1011). */
const CELL_CLASS = listCellClasses(LIST_COLUMNS);

const LIST_COLUMN_GAP = 12;
/** This list's own horizontal inset — a card row. */
const ROW_PADDING_X = 20;

const LIST_GRID_COLUMNS = LIST_COLUMNS
  .map((c) => (c.grow ? `minmax(${c.width}px, ${c.grow}fr)` : `${c.width}px`))
  .join(' ');

/** Tracks + gaps + a row's horizontal padding: below this the list scrolls. */
const LIST_MIN_WIDTH =
  LIST_COLUMNS.reduce((sum, c) => sum + c.width, 0)
  + LIST_COLUMN_GAP * (LIST_COLUMNS.length - 1)
  + ROW_PADDING_X * 2;

/**
 * The list view's frame: the scroller, the sortable header band and the column
 * the rows sit in. `scope` says which columns sort (`source` on the gym list only).
 */
export function NutritionPlanTemplateListFrame({
  scope, sort, onSort, children,
}: {
  scope: 'gym' | 'base';
  sort: ListSort<NutritionPlanTemplateSortKey>;
  onSort: (key: NutritionPlanTemplateSortKey) => void;
  children: React.ReactNode;
}) {
  const t = useTranslations('nutrition_plan_templates');
  return (
    /* The header band and the cards share LIST_GRID_COLUMNS and scroll
       together, so a narrow viewport scrolls the list instead of the page (#1011). */
    <div className={listScrollerClass('collapse')} style={{ overflowX: 'auto' }}>
      <div className={LIST_MIN_WIDTH_CLASS} style={{ minWidth: LIST_MIN_WIDTH }}>
        <div className={LIST_GRID_ROW_CLASS} style={headerBandStyle}>
          {LIST_COLUMNS.map((col) => {
            const sortKey = nutritionPlanTemplateColumnSortKey(col.key, scope);
            return (
              <span key={col.key} className={CELL_CLASS[col.key]} role="columnheader" aria-sort={headerAriaSort(sort, sortKey)}>
                {col.labelKey
                  ? <SortableHeaderLabel label={t(col.labelKey)} sortKey={sortKey} sort={sort} onSort={onSort} />
                  : null}
              </span>
            );
          })}
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {children}
        </div>
      </div>
    </div>
  );
}

/* ---- The template row: collapsed row, expanded card, inline Edit form ---- */

export function NutritionPlanTemplateRow({
  template, statuses, expanded, editing, editForm, editError, editSaving,
  hierarchy, hierLoading, canWrite, menuItems, treeApiBase,
  onToggleExpand, onEditFormChange, onSave, onCancel, onChanged, textLocales,
  onStatusChange, statusSaving = false, readOnlyTitle,
}: {
  template: NutritionPlanTemplateRowData;
  /** The statuses the list's Status toggle offers, in its order. */
  statuses: readonly string[];
  /** #4014: the languages the globes offer; `null` renders no globe. */
  textLocales: WorkoutTemplateLocales | null;
  expanded: boolean;
  editing: boolean;
  editForm: TemplateForm;
  editError: string | null;
  editSaving: boolean;
  hierarchy: Hierarchy | null;
  hierLoading: boolean;
  canWrite: boolean;
  menuItems: ContextMenuItem[];
  /** The plan tree's API root (the Base list's `/platform/nutrition-plan-templates`). */
  treeApiBase?: string;
  onToggleExpand: () => void;
  onEditFormChange: (f: TemplateForm) => void;
  onSave: () => void;
  onCancel: () => void;
  onChanged: () => void;
  /**
   * #4257 stage 4: persists a status chosen on the read-only card (the page's
   * status-only `PUT`). In Edit mode the toggle sets the draft the Save sends.
   */
  onStatusChange: (next: string) => void;
  /** A status-only save is in flight for this row. */
  statusSaving?: boolean;
  /** Why the toggle is disabled for a read-only role. */
  readOnlyTitle?: string;
}) {
  const t = useTranslations('nutrition_plan_templates');
  const tStatus = useTranslations('status');
  const gymFmt = useGymFormatSettings();
  const system = templateSource(template) === 'system';
  // #4257 stage 4: the expanded card's one Status control, in its top-right
  // corner, in place of the Edit form's Status dropdown.
  const statusToggle = (
    <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
      <StatusToggle
        tone="theme"
        ariaLabel={t('label_status')}
        options={statuses.map((s) => ({ value: s, label: tStatus(s as any) }))}
        value={editing ? editForm.status : template.status}
        onChange={(next) => {
          if (editing) onEditFormChange({ ...editForm, status: next });
          else onStatusChange(next);
        }}
        disabled={!canWrite || statusSaving || (editing && editSaving)}
        title={!canWrite ? readOnlyTitle : undefined}
      />
    </div>
  );

  return (
    <div style={cardStyle(editing)}>
      {/* Edit mode header */}
      {editing ? (
        <div style={{ padding: '16px 16px 0' }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {statusToggle}
            <WorkoutTemplateTextFields
              texts={editForm}
              onChange={(next) => onEditFormChange({ ...editForm, ...next })}
              locales={textLocales}
              autoFocus
              multilineDescription
            />
            {editError && <p style={{ color: '#c00', fontSize: 13, margin: 0 }}>{editError}</p>}
            <MemberNotesField
              texts={editForm}
              onChange={(next) => onEditFormChange({ ...editForm, ...next })}
              locales={textLocales}
              label={t('label_member_notes')}
            />
            <NumDaysField value={editForm.num_days} onChange={(n) => onEditFormChange({ ...editForm, num_days: n })} />
          </div>
        </div>
      ) : (
        <div
          onClick={onToggleExpand}
          className={LIST_GRID_ROW_CLASS}
          style={headerRowStyle}
          role="button"
          tabIndex={0}
          onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') onToggleExpand(); }}
        >
          <span className={CELL_CLASS.name} title={template.display_name ?? template.name} style={nameCellStyle}>{template.display_name ?? template.name}</span>
          <span className={CELL_CLASS.description} style={descCellStyle}>{(template.display_description ?? template.description) || '—'}</span>
          <span className={CELL_CLASS.days} style={{ fontSize: 13, color: 'var(--gd-text-secondary, #555)' }}>{toNumDays(template.num_days)}</span>
          <span className={CELL_CLASS.created_at} style={{ fontSize: 13, color: 'var(--gd-text-secondary, #666)', whiteSpace: 'nowrap' }}>
            {formatGymDate(template.created_at, gymFmt)}
          </span>
          <span className={CELL_CLASS.created_by} style={{ fontSize: 13, color: 'var(--gd-text-secondary, #666)', whiteSpace: 'nowrap', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' }}>
            {template.created_by ?? '—'}
          </span>
          <span className={CELL_CLASS.source}>
            <SourceChip system={system} label={system ? t('source_system') : t('source_custom')} />
          </span>
          <span className={CELL_CLASS.status}>
            <StatusBadge status={template.status} label={tStatus(template.status as any)} />
          </span>
          <span className={CELL_CLASS.expand} style={{ fontSize: 13, color: 'var(--gd-text-muted, #aaa)', display: 'inline-block', transform: expanded ? 'rotate(180deg)' : 'none', transition: 'transform 0.15s', userSelect: 'none' }}>▾</span>
          <span className={CELL_CLASS.actions} onClick={(e) => e.stopPropagation()}>
            <ContextMenu ariaLabel={t('col_actions')} items={menuItems} />
          </span>
        </div>
      )}

      {/* Expanded nutrition tree */}
      {expanded && (
        <>
          <div style={{ borderTop: '1px solid var(--gd-card-border, #ececf0)' }} />
          {!editing && <div style={{ padding: '12px 20px 0' }}>{statusToggle}</div>}
          {hierLoading || !hierarchy ? (
            <p style={{ color: 'var(--gd-text-muted, #888)', fontSize: 14, padding: '12px 20px 12px 44px', margin: 0 }}>
              {t('loading')}
            </p>
          ) : (
            <NutritionPlanTree
              templateId={template.id}
              hierarchy={hierarchy}
              // #3482: outside Edit mode the whole plan is read-only, not only its buttons.
              canWrite={canWrite && editing}
              onChanged={onChanged}
              apiBase={treeApiBase}
            />
          )}
        </>
      )}

      {/* Save / Cancel footer (edit mode) */}
      {editing && (
        <div style={editorActionsRowStyle}>
          <button onClick={onCancel} style={secondaryBtnStyle}>{t('cancel')}</button>
          <button onClick={onSave} disabled={editSaving} style={primaryBtnStyle()}>
            {editSaving ? t('saving') : t('save_changes')}
          </button>
        </div>
      )}
    </div>
  );
}

/* ---- The inline create card ---- */

export function NutritionPlanTemplateNewCard({
  form, statuses, error, saving, onFormChange, onSave, onCancel, textLocales,
}: {
  form: TemplateForm;
  /** The statuses a new template may start in, in the list's order. */
  statuses: readonly string[];
  /** #4014: the languages the globes offer; `null` renders no globe. */
  textLocales: WorkoutTemplateLocales | null;
  error: string | null;
  saving: boolean;
  onFormChange: (f: TemplateForm) => void;
  onSave: () => void;
  onCancel: () => void;
}) {
  const t = useTranslations('nutrition_plan_templates');
  const tStatus = useTranslations('status');
  return (
    <div style={{ ...cardSurfaceStyle, border: '1.5px solid var(--gd-input-focus-border, #4b45c6)', overflow: 'hidden' }}>
      <div style={{ padding: '16px 16px 0' }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <WorkoutTemplateTextFields
            texts={form}
            onChange={(next) => onFormChange({ ...form, ...next })}
            locales={textLocales}
            autoFocus
            multilineDescription
            onKeyDown={(e) => { if (e.key === 'Enter') onSave(); if (e.key === 'Escape') onCancel(); }}
          />
          {error && <p style={{ color: '#c00', fontSize: 13, margin: 0 }}>{error}</p>}
          <MemberNotesField
            texts={form}
            onChange={(next) => onFormChange({ ...form, ...next })}
            locales={textLocales}
            label={t('label_member_notes')}
          />
          <div>
            <label style={inlineLabelStyle}>{t('label_status')}</label>
            <select
              value={form.status}
              onChange={(e) => onFormChange({ ...form, status: e.target.value })}
              style={{ ...inlineInputStyle, width: 'auto' }}
            >
              {statuses.map((s) => (
                <option key={s} value={s}>{tStatus(s as any)}</option>
              ))}
            </select>
          </div>
          <NumDaysField value={form.num_days} onChange={(n) => onFormChange({ ...form, num_days: n })} />
        </div>
      </div>
      <div style={editorActionsRowStyle}>
        <button onClick={onCancel} style={secondaryBtnStyle}>{t('cancel')}</button>
        <button onClick={onSave} disabled={saving} style={primaryBtnStyle()}>
          {saving ? t('saving') : t('save_changes')}
        </button>
      </div>
    </div>
  );
}

/** #3333: the template's number of days — a choice of 0..7, so an out-of-range value cannot be entered. */
function NumDaysField({ value, onChange }: { value: number; onChange: (n: number) => void }) {
  const t = useTranslations('nutrition_plan_templates');
  return (
    <div>
      <label style={inlineLabelStyle}>{t('label_num_days')}</label>
      <select value={value} onChange={(e) => onChange(Number(e.target.value))} style={{ ...inlineInputStyle, width: 'auto' }}>
        {NUM_DAYS_OPTIONS.map((n) => <option key={n} value={n}>{n}</option>)}
      </select>
    </div>
  );
}

const headerBandStyle: React.CSSProperties = {
  display: 'grid', gridTemplateColumns: LIST_GRID_COLUMNS,
  alignItems: 'center', padding: `8px ${ROW_PADDING_X}px`, gap: LIST_COLUMN_GAP,
  // #3697: the Billing Events header's type and hairline.
  ...sortableHeaderBandStyle,
};
const cardStyle = (editing: boolean): React.CSSProperties => ({
  ...cardSurfaceStyle,
  ...(editing ? { border: '1.5px solid var(--gd-input-focus-border, #4b45c6)' } : {}),
  overflow: 'hidden',
});
const headerRowStyle: React.CSSProperties = {
  display: 'grid', gridTemplateColumns: LIST_GRID_COLUMNS,
  alignItems: 'center', gap: LIST_COLUMN_GAP, padding: `12px ${ROW_PADDING_X}px`,
  cursor: 'pointer', userSelect: 'none',
};
const nameCellStyle: React.CSSProperties = {
  fontWeight: 600, fontSize: 15, minWidth: 0,
  overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
};
const descCellStyle: React.CSSProperties = {
  color: 'var(--gd-text-muted, #888)', fontSize: 13.5, minWidth: 0,
  overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
};
const inlineLabelStyle: React.CSSProperties = { display: 'block', fontSize: 12.5, fontWeight: 600, color: 'var(--gd-text-secondary, #555)', marginBottom: 4 };
const inlineInputStyle: React.CSSProperties = { ...inputControlColors, width: '100%', padding: '8px 10px', fontSize: 14, boxSizing: 'border-box' };
// #3473: the editor's Cancel/Save pair is the app's card-level action row (Cancel, then Save,
// left-aligned), padded to the card's own inset.
const editorActionsRowStyle: React.CSSProperties = { ...formActionsRowStyle, alignItems: 'center', marginTop: 12, padding: '12px 16px 14px' };
