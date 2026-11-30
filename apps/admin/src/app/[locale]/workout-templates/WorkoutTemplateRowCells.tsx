'use client';

import React from 'react';
import { useTranslations } from 'next-intl';
import { StatusBadge } from '@/components/StatusBadge';
import { ContextMenu, type ContextMenuItem } from '@/components/ContextMenu';
import { SourceChip } from '@/components/SourceChip';
import { listCellClasses, type ListGridColumn } from '@/components/listChrome';
import { templateSource, toNumBlocks } from './workoutTemplateList';

// ─── List columns ─────────────────────────────────────────────────────────────

export interface ListColumn extends ListGridColumn {
  /** Header label, a key in the `workout_templates` namespace. Absent = no title. */
  labelKey?: string;
  /** Fixed track width in px — also the minimum for a flexible column. */
  width: number;
  /** Set on a flexible column: it becomes minmax(width, growfr). */
  grow?: number;
}

/**
 * #3335 stage 2: one declaration for both lists (#1011's shape): the Exercises
 * list's columns, with Blocks (`num_blocks`) in place of Primary Muscles. The
 * template's name is the row's identity and its status the one state worth
 * seeing on a phone; the rest is read in the expanded row or the card.
 */
export const LIST_COLUMNS: ListColumn[] = [
  { key: 'name', labelKey: 'col_name', width: 140, grow: 2, mobile: 'name' },
  { key: 'description', labelKey: 'col_description', width: 160, grow: 3, mobile: 'secondary' },
  { key: 'blocks', labelKey: 'col_blocks', width: 60, mobile: 'secondary' },
  { key: 'created_at', labelKey: 'col_created_at', width: 90, mobile: 'secondary' },
  { key: 'created_by', labelKey: 'col_created_by', width: 120, mobile: 'secondary' },
  { key: 'source', labelKey: 'col_source', width: 110, mobile: 'secondary' },
  { key: 'status', labelKey: 'col_status', width: 80, mobile: 'keep' },
  // The chevron is the row's own affordance rather than a value, so it stays.
  { key: 'expand', width: 13, mobile: 'keep' },
  { key: 'actions', width: 32, mobile: 'actions' },
];

export const LIST_COLUMN_GAP = 12;
/** The list's own horizontal inset — a card row. */
export const ROW_PADDING_X = 20;

export const LIST_GRID_COLUMNS = LIST_COLUMNS
  .map((c) => (c.grow ? `minmax(${c.width}px, ${c.grow}fr)` : `${c.width}px`))
  .join(' ');

/** Tracks + gaps + a row's horizontal padding: below this the list scrolls. */
export const LIST_MIN_WIDTH =
  LIST_COLUMNS.reduce((sum, c) => sum + c.width, 0)
  + LIST_COLUMN_GAP * (LIST_COLUMNS.length - 1)
  + ROW_PADDING_X * 2;

/** The mobile class a column's header cell and its row cells share (#1011). */
export const CELL_CLASS = listCellClasses(LIST_COLUMNS);

export interface WorkoutTemplateRowCellsRow {
  name: string;
  description: string | null;
  /** #3604: the API's localized name and description (base value as the fallback). */
  display_name?: string;
  display_description?: string | null;
  status: string;
  num_blocks?: unknown;
  blocks_count?: unknown;
  source?: string | null;
  gym_id?: unknown;
  created_at: string;
  created_by: string | null;
}

/**
 * The cells of one row, in `LIST_COLUMNS` order — shared by the gym list and
 * Cordel's Base list so neither restates a cell. `expanded` is `null` for a
 * row with no expansion (the Base list), which leaves the chevron cell empty.
 * `nameSlot` lets the gym list wrap the name in its block drop target.
 */
export function WorkoutTemplateRowCells({
  template, expanded, menuItems, fmtDate, nameSlot,
}: {
  template: WorkoutTemplateRowCellsRow;
  expanded: boolean | null;
  menuItems: ContextMenuItem[];
  fmtDate: (iso: string) => string;
  nameSlot?: (name: string) => React.ReactNode;
}) {
  const t = useTranslations('workout_templates');
  const tStatus = useTranslations('status');
  const system = templateSource(template) === 'system';
  const name = template.display_name || template.name;
  const description = template.display_description ?? template.description;
  return (
    <>
      <span className={CELL_CLASS.name} title={name} style={{ fontWeight: 600, fontSize: 15, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
        {nameSlot ? nameSlot(name) : name}
      </span>
      <span className={CELL_CLASS.description} title={description ?? undefined} style={{ fontSize: 13.5, color: '#888', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
        {description || '—'}
      </span>
      <span className={CELL_CLASS.blocks} style={{ fontSize: 13, color: '#555' }}>
        {toNumBlocks(template)}
      </span>
      <span className={CELL_CLASS.created_at} style={{ fontSize: 13, color: '#888' }}>
        {template.created_at ? fmtDate(template.created_at) : '—'}
      </span>
      <span className={CELL_CLASS.created_by} style={{ fontSize: 13, color: '#888', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
        {template.created_by ?? '—'}
      </span>
      <span className={CELL_CLASS.source}>
        <SourceChip system={system} label={system ? t('source_system') : t('source_custom')} />
      </span>
      <span className={CELL_CLASS.status}>
        <StatusBadge status={template.status} label={tStatus(template.status as any)} />
      </span>
      <span className={CELL_CLASS.expand} style={{ fontSize: 13, color: '#aaa', display: 'inline-block', transform: expanded ? 'rotate(180deg)' : 'none', transition: 'transform 0.15s' }}>
        {expanded === null ? null : '▾'}
      </span>
      <span className={CELL_CLASS.actions} onClick={(e) => e.stopPropagation()}>
        <ContextMenu ariaLabel={t('col_actions')} items={menuItems} />
      </span>
    </>
  );
}
