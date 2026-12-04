'use client';

import React from 'react';
import { useTranslations } from 'next-intl';
import { type ContextMenuItem } from '@/components/ContextMenu';
import { btnSmall, cardSurfaceStyle } from '@/components/ui';
import { LIST_GRID_ROW_CLASS } from '@/components/listChrome';
import { inlineActionsRowStyle, secondaryBtnSmall } from '@/components/formChrome';
import { TrainingPlanTree, type Hierarchy, type TrainingPlanTreeEndpoints } from './TrainingPlanTree';
import { NUM_DAYS_OPTIONS, type TemplateForm } from './trainingPlanTemplateList';
import { LIST_COLUMN_GAP, LIST_GRID_COLUMNS, ROW_PADDING_X, TemplateRowCells } from './TemplateRowCells';

/**
 * #3933: a Training Plan Template's list row — its header cells, the inline
 * edit form behind `⋮ → Edit` and the expanded workout tree — and the `+ Add`
 * inline card. The gym's page and Cordel's Base page render these, so both
 * create inline and manage workouts with the same components; each page hands
 * in its own `⋮` items and, for the tree, its own routes.
 */

/** The row shape these components read: the fields both list routes return. */
export interface TemplateRowData {
  id: number;
  name: string;
  description: string | null;
  status: string;
  num_days: number;
  workout_count: number;
  created_at: string;
  created_by: string | null;
  source?: 'system' | 'custom';
  cloned_from_id?: number | null;
  gym_id?: string | null;
}

/* ---- TemplateCard ---- */

export function TemplateCard({
  template, expanded, editing, editForm, editError, editSaving,
  hierarchy, hierLoading, hierError, canWrite, locale, t, tStatus, fmtDate, menuItems,
  onToggleExpand,
  onEditFormChange, onSave, onCancel, onChanged, onRetryHierarchy, treeEndpoints,
}: {
  template: TemplateRowData;
  expanded: boolean;
  editing: boolean;
  editForm: TemplateForm;
  editError: string | null;
  editSaving: boolean;
  hierarchy: Hierarchy | null;
  hierLoading: boolean;
  hierError: string | null;
  canWrite: boolean;
  locale: string;
  t: ReturnType<typeof useTranslations>;
  tStatus: ReturnType<typeof useTranslations>;
  fmtDate: (iso: string) => string;
  menuItems: ContextMenuItem[];
  onToggleExpand: () => void;
  onEditFormChange: (f: TemplateForm) => void;
  onSave: () => void;
  onCancel: () => void;
  onChanged: () => void;
  onRetryHierarchy: () => void;
  /** #3933: where the workout tree reads and writes; the gym routes when omitted. */
  treeEndpoints?: TrainingPlanTreeEndpoints;
}) {
  return (
    <div style={cardStyle(editing)}>
      {/* Collapsed header — always visible */}
      <div
        className={LIST_GRID_ROW_CLASS}
        style={headerRowStyle}
        onClick={onToggleExpand}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') onToggleExpand(); }}
      >
        <TemplateRowCells template={template} expanded={expanded} menuItems={menuItems} fmtDate={fmtDate} />
      </div>

      {/* Inline edit form — shown when editing */}
      {editing && (
        <div style={{ padding: '0 20px 4px', borderTop: '1px solid var(--gd-card-border, #ececf0)' }}>
          <SectionHeader title={t('section_general')} />
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
            <div>
              <label style={inlineLabelStyle}>{t('label_name')} *</label>
              <input
                value={editForm.name}
                onChange={(e) => onEditFormChange({ ...editForm, name: e.target.value })}
                autoFocus
                style={inlineInputStyle}
              />
            </div>
            <div>
              <label style={inlineLabelStyle}>{t('label_status')}</label>
              <select
                value={editForm.status}
                onChange={(e) => onEditFormChange({ ...editForm, status: e.target.value as TemplateForm['status'] })}
                style={inlineSelectStyle}
              >
                {(['active', 'inactive', 'draft'] as const).map((s) => (
                  <option key={s} value={s}>{tStatus(s)}</option>
                ))}
              </select>
            </div>
            <NumDaysField
              value={editForm.num_days}
              label={t('label_num_days')}
              onChange={(n) => onEditFormChange({ ...editForm, num_days: n })}
            />
            <div style={{ gridColumn: '1 / -1' }}>
              <label style={inlineLabelStyle}>{t('label_description')}</label>
              <textarea
                value={editForm.description}
                onChange={(e) => onEditFormChange({ ...editForm, description: e.target.value })}
                rows={2}
                style={{ ...inlineInputStyle, resize: 'vertical' }}
              />
            </div>
          </div>
          {editError && <p style={errorStyle}>{editError}</p>}
          <div style={{ ...inlineActionsRowStyle, marginTop: 12, marginBottom: 12 }}>
            <button onClick={onCancel} style={btnSmall('#888')}>{t('cancel')}</button>
            <button onClick={onSave} disabled={editSaving} style={btnSmall()}>
              {editSaving ? t('saving') : t('save_changes')}
            </button>
          </div>
        </div>
      )}

      {/* Expanded workout tree — shown when expanded (editing or read-only) */}
      {expanded && (
        <div style={{ borderTop: '1px solid var(--gd-card-border, #ececf0)' }}>
          {hierarchy ? (
            <TrainingPlanTree
              templateId={template.id}
              hierarchy={hierarchy}
              canWrite={canWrite}
              onChanged={onChanged}
              endpoints={treeEndpoints}
            />
          ) : hierLoading || !hierError ? (
            <p style={{ color: '#888', fontSize: 14, padding: '12px 20px 12px 44px', margin: 0 }}>
              {t('loading')}
            </p>
          ) : (
            /* #966: an application-level failure with a way out, instead of a
               row stuck on `Loading…` for ever. */
            <div style={{ padding: '12px 20px 12px 44px', display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
              <p style={{ ...errorStyle, margin: 0 }}>{t('hierarchy_error')}</p>
              <button onClick={onRetryHierarchy} style={secondaryBtnSmall}>{t('retry')}</button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}


/* ---- InlineNewTemplateCard ---- */

/** The `+ Add` inline card at the top of the list — one form for both pages. */
export function InlineNewTemplateCard({
  form, saving, error, nameRef, t, onChange, onSave, onCancel,
}: {
  form: TemplateForm;
  saving: boolean;
  error: string | null;
  nameRef?: React.Ref<HTMLInputElement>;
  t: ReturnType<typeof useTranslations>;
  onChange: (f: TemplateForm) => void;
  onSave: () => void;
  onCancel: () => void;
}) {
  return (
    <div style={{ ...cardStyle(false), marginBottom: 8 }}>
      <div style={{ padding: '16px 20px' }}>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12, marginBottom: 12 }}>
          <div>
            <label style={inlineLabelStyle}>{t('label_name')} *</label>
            <input
              ref={nameRef}
              value={form.name}
              onChange={(e) => onChange({ ...form, name: e.target.value })}
              onKeyDown={(e) => { if (e.key === 'Enter') onSave(); if (e.key === 'Escape') onCancel(); }}
              placeholder={t('placeholder_name')}
              style={inlineInputStyle}
            />
          </div>
          <div>
            <label style={inlineLabelStyle}>{t('label_description')}</label>
            <input
              value={form.description}
              onChange={(e) => onChange({ ...form, description: e.target.value })}
              style={inlineInputStyle}
            />
          </div>
          <NumDaysField
            value={form.num_days}
            label={t('label_num_days')}
            onChange={(n) => onChange({ ...form, num_days: n })}
          />
        </div>
        {error && <p style={errorStyle}>{error}</p>}
        <div style={inlineActionsRowStyle}>
          <button onClick={onCancel} style={btnSmall('#888')}>{t('cancel')}</button>
          <button onClick={onSave} disabled={saving} style={btnSmall()}>
            {saving ? t('saving') : t('save_changes')}
          </button>
        </div>
      </div>
    </div>
  );
}

/* ---- Shared sub-components ---- */

export function SectionHeader({ title }: { title: string }) {
  return (
    <div style={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.06em', textTransform: 'uppercase', color: '#888', margin: '16px 0 10px' }}>
      {title}
    </div>
  );
}

/** #3334: the template's number of days — a choice of 0..7, so an out-of-range value cannot be entered. */
export function NumDaysField({ value, label, onChange }: { value: number; label: string; onChange: (n: number) => void }) {
  return (
    <div>
      <label style={inlineLabelStyle}>{label}</label>
      <select value={value} onChange={(e) => onChange(Number(e.target.value))} style={{ ...inlineSelectStyle, width: 'auto' }}>
        {NUM_DAYS_OPTIONS.map((n) => <option key={n} value={n}>{n}</option>)}
      </select>
    </div>
  );
}

/* ---- Styles ---- */

export const cardStyle = (editing: boolean): React.CSSProperties => ({
  ...cardSurfaceStyle,
  ...(editing ? { border: '1.5px solid #4b45c6' } : {}),
  overflow: 'hidden',
});
export const headerRowStyle: React.CSSProperties = {
  display: 'grid', gridTemplateColumns: LIST_GRID_COLUMNS,
  alignItems: 'center', gap: LIST_COLUMN_GAP, padding: `12px ${ROW_PADDING_X}px`,
  cursor: 'pointer', userSelect: 'none',
};
export const inlineLabelStyle: React.CSSProperties = {
  display: 'block', fontSize: 12.5, fontWeight: 600, color: '#555', marginBottom: 4,
};
export const inlineInputStyle: React.CSSProperties = {
  width: '100%', padding: '8px 10px', borderRadius: 6, border: '1px solid #ccc',
  fontSize: 14, boxSizing: 'border-box', background: '#fff',
};
export const inlineSelectStyle: React.CSSProperties = {
  width: '100%', padding: '8px 10px', borderRadius: 6, border: '1px solid #ccc',
  fontSize: 14, boxSizing: 'border-box', background: '#fff',
};
export const errorStyle: React.CSSProperties = {
  color: '#c00', fontSize: 13, margin: '4px 0 0',
};
