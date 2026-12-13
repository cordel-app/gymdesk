'use client';

import React from 'react';
import {
  LIST_NAME_VALUE_CLASS, type ListColumnMobile, listCellClass, listCellStyle, listCellTextStyle,
  listExpandedStyle, listHeaderCellStyle, listNestedBlockStyle, listNestedCellStyle, listHeaderRowStyle, listRowDividerStyle,
  listScrollerClass, listSurfaceStyle, LIST_DIVIDER_COLOR,
} from './listChrome';
import { draftRowCells } from './draftRowCells';
import { SortableHeaderLabel, headerAriaSort, sortableHeaderTextStyle } from './SortableHeader';
import type { ListSort } from '@/lib/listSort';

export interface Column<T> {
  /** #2786 — names the column, so a draft row's cells are matched to it by key. */
  key?: string;
  header: React.ReactNode;
  width?: number | string;
  render: (row: T) => React.ReactNode;
  /**
   * #1011 — what this column is below the mobile breakpoint. Every column
   * declares it: the default (`secondary`, i.e. hidden or scrolled) is what a
   * column that says nothing gets, and the gate in
   * `api/src/test/admin-list-mobile-columns.unit.test.ts` is what stops a new
   * column from saying nothing by accident.
   */
  mobile?: ListColumnMobile;
  /**
   * The full value a truncated `mobile: 'name'` cell keeps in its `title`, so a
   * name clipped on a phone is still readable. Ignored for every other column.
   */
  title?: (row: T) => string | undefined;
  /**
   * #3697: the key the API sorts this column by. Only read when the table is
   * handed `sort` + `onSort`; a column without one keeps a plain title.
   */
  sortKey?: string;
}

interface DataTableProps<T> {
  columns: Column<T>[];
  rows: T[];
  rowKey: (row: T) => React.Key;
  loading?: boolean;
  loadingText: string;
  emptyText: string;
  // Optional row expansion (tree grid). When renderExpanded is provided a
  // leading chevron column is rendered and expanded rows get an extra full-width
  // row containing renderExpanded(row). All three props are optional so the 16
  // existing flat-table consumers are unaffected.
  renderExpanded?: (row: T) => React.ReactNode;
  expandedRowKeys?: Set<React.Key>;
  onToggleExpand?: (row: T) => void;
  // #2330: when true, a click anywhere on the row (outside an interactive
  // control such as a button, link, input or the context menu) toggles it.
  clickRowToExpand?: boolean;
  // #1807: an unsaved row shown first in the body, before the real rows. `cells`
  // fills its columns by each column's `key` (#2786 — never by position, so a
  // column added later cannot shift the cells after it); `form` is its
  // always-open expanded editor. It is outside `rows`, so a row filter never hides it.
  draftRow?: { cells: Record<string, React.ReactNode>; form: React.ReactNode };
  // #3058: where the draft row sits. `top` (the default) keeps #1807's shape;
  // `bottom` appends it after the real rows, where a new item will land.
  draftRowPosition?: 'top' | 'bottom';
  // #2783: content that belongs to a row and is always shown, indented under it
  // as its child (a Product's Promotion). `null` draws nothing, so a row with
  // nothing to nest gets no empty block.
  renderNested?: (row: T) => React.ReactNode | null;
  // #3088: top-aligns every cell and gives each value a line of this height, so
  // a row whose first cell is tall (a name with its Promotions under it) keeps
  // the other values level with the name instead of centred on the whole row.
  alignTop?: number;
  /**
   * #3697: the list's current sort. With `onSort` the header row takes the
   * Billing Events header's type and hairline and every column naming a
   * `sortKey` is a sort button (the API orders the rows; the table compares none).
   */
  sort?: ListSort<string>;
  onSort?: (key: string) => void;
  /**
   * #3932: the Nutrition Plan Templates header (the type and hairline a
   * sortable table already takes) for a table whose columns do not sort.
   */
  referenceHeader?: boolean;
  /**
   * #4258: lay the columns out from their declared `width`s alone
   * (`table-layout: fixed`), so two instances of one column declaration line up
   * whatever their contents are.
   */
  fixedLayout?: boolean;
  /**
   * #4260: the header row off the table's surface, on the page itself as a
   * card list's header band sits (Promotions): the table drops its own fill and
   * shadow and the body carries the surface instead.
   */
  transparentHeader?: boolean;
  /**
   * #4340: body cells take the Theme's Tables section text (Cell Text Color and
   * Cell Font Size, `listCellTextStyle`), as the Billing Events table does, so
   * two tables shown side by side read in one type and colour.
   */
  themedCellText?: boolean;
}

export function DataTable<T>({
  columns, rows, rowKey, loading, loadingText, emptyText,
  renderExpanded, expandedRowKeys, onToggleExpand, clickRowToExpand, draftRow, draftRowPosition = 'top', renderNested, alignTop,
  sort, onSort, referenceHeader, fixedLayout, transparentHeader, themedCellText,
}: DataTableProps<T>) {
  if (loading) return <p style={{ color: 'var(--gd-text-muted, #6b7280)' }}>{loadingText}</p>;
  if (rows.length === 0 && !draftRow) return <p style={{ color: 'var(--gd-text-muted, #6b7280)' }}>{emptyText}</p>;

  const expandable = !!renderExpanded;
  const sortable = !!sort && !!onSort;
  const bandHeader = sortable || !!referenceHeader;
  const headTh = bandHeader ? { ...th, ...sortableHeaderTextStyle } : th;
  const td: React.CSSProperties = themedCellText ? themedTd : plainTd;
  // #2855 — a draft row is a form row: its cells sit at the top, so a taller
  // cell (the Product dropdown with its Promotions underneath) does not centre
  // every other column against its whole height.
  const draftTd: React.CSSProperties = { ...td, verticalAlign: 'top' };
  const totalCols = columns.length + (expandable ? 1 : 0);
  // #1011: a row that expands reads its hidden columns one tap below itself, so
  // they are hidden on a phone; a flat row has nowhere to read them, so they
  // stay and the block between the pinned cells scrolls instead (`Q2 scroll`).
  const scroller = listScrollerClass(expandable ? 'collapse' : 'scroll');

  const draftRowNode = draftRow && (() => {
            const cells = draftRowCells(columns, draftRow.cells);
            return (
            <React.Fragment>
              <tr style={listRowDividerStyle} data-draft-row>
                {expandable && <td style={draftTd} />}
                {columns.map((col, i) => (
                  <td key={i} className={listCellClass(col.mobile)} style={draftTd}>
                    {col.mobile === 'name'
                      ? <div className={LIST_NAME_VALUE_CLASS}>{cells[i]}</div>
                      : <div style={draftCellLineStyle}>{cells[i]}</div>}
                  </td>
                ))}
              </tr>
              <tr>
                <td colSpan={totalCols} style={expandedCell}>{draftRow.form}</td>
              </tr>
            </React.Fragment>
            );
  })();

  return (
    <div className={scroller}>
      <table style={{ ...(transparentHeader ? offSurfaceTableStyle : tableStyle), ...(fixedLayout ? { tableLayout: 'fixed' } : null) }}>
        <thead>
          <tr style={bandHeader ? sortableHeaderRowStyle : listHeaderRowStyle}>
            {expandable && <th style={{ ...headTh, width: 44 }} aria-hidden />}
            {columns.map((col, i) => (
              <th
                key={i}
                className={listCellClass(col.mobile)}
                style={col.width !== undefined ? { ...headTh, width: col.width } : headTh}
                aria-sort={sortable ? headerAriaSort(sort, col.sortKey) : undefined}
              >
                {sortable && col.sortKey
                  ? <SortableHeaderLabel label={col.header} sortKey={col.sortKey} sort={sort} onSort={onSort} />
                  : col.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody style={transparentHeader ? offSurfaceBodyStyle : undefined}>
          {draftRowPosition === 'top' && draftRowNode}
          {rows.map((row) => {
            const key = rowKey(row);
            const isExpanded = expandable && !!expandedRowKeys?.has(key);
            const nested = renderNested ? renderNested(row) : null;
            return (
              <React.Fragment key={key}>
                <tr
                  style={expandable && clickRowToExpand ? { ...listRowDividerStyle, cursor: 'pointer' } : listRowDividerStyle}
                  onClick={expandable && clickRowToExpand ? (e) => {
                    if ((e.target as HTMLElement).closest('button, a, input, select, textarea, label, [role="menu"], [role="dialog"]')) return;
                    onToggleExpand?.(row);
                  } : undefined}
                >
                  {expandable && (
                    <td style={{ ...td, textAlign: 'center' }}>
                      <button
                        onClick={() => onToggleExpand?.(row)}
                        aria-label={isExpanded ? 'Collapse' : 'Expand'}
                        aria-expanded={isExpanded}
                        style={chevronStyle}
                      >
                        <span style={{ display: 'inline-block', transform: isExpanded ? 'rotate(90deg)' : 'none', transition: 'transform 0.15s' }}>▶</span>
                      </button>
                    </td>
                  )}
                  {columns.map((col, i) => {
                    const value = col.render(row);
                    return (
                      <td
                        key={i}
                        className={listCellClass(col.mobile)}
                        // The full name, for the cell a phone truncates.
                        title={col.mobile === 'name' ? col.title?.(row) : undefined}
                        style={alignTop ? { ...td, verticalAlign: 'top' } : td}
                      >
                        {col.mobile === 'name'
                          ? <div className={LIST_NAME_VALUE_CLASS}>{value}</div>
                          : alignTop && col.header !== ''
                            ? <div style={{ minHeight: alignTop, display: 'flex', alignItems: 'center' }}>{value}</div>
                            : value}
                      </td>
                    );
                  })}
                </tr>
                {nested != null && (
                  <tr data-nested-row>
                    <td colSpan={totalCols} style={listNestedCellStyle}>
                      <div style={listNestedBlockStyle}>{nested}</div>
                    </td>
                  </tr>
                )}
                {isExpanded && (
                  <tr>
                    <td colSpan={totalCols} style={expandedCell}>{renderExpanded!(row)}</td>
                  </tr>
                )}
              </React.Fragment>
            );
          })}
          {draftRowPosition === 'bottom' && draftRowNode}
        </tbody>
      </table>
    </div>
  );
}

// The surface, the header band, the cell insets and the dividers all come from
// listChrome (#724), so a card list can wear the same chrome without copying it.
const tableStyle: React.CSSProperties = { width: '100%', borderCollapse: 'collapse', ...listSurfaceStyle };
const th: React.CSSProperties = listHeaderCellStyle;
/**
 * #4260: a table whose header sits on the page (`transparentHeader`): no fill,
 * shadow or rounding of its own, the surface moved onto the body.
 */
const offSurfaceTableStyle: React.CSSProperties = { width: '100%', borderCollapse: 'collapse' };
const offSurfaceBodyStyle: React.CSSProperties = { background: listSurfaceStyle.background };
/** #3697: a sortable table's header row, as Billing Events draws it — no band, a hairline under it. */
const sortableHeaderRowStyle: React.CSSProperties = { textAlign: 'left', borderBottom: `1px solid ${LIST_DIVIDER_COLOR}` };
const plainTd: React.CSSProperties = listCellStyle;
const themedTd: React.CSSProperties = { ...listCellStyle, ...listCellTextStyle };


/**
 * #2855 — every other draft cell takes one control's height and centres its
 * value inside it, so a plain value reads on the same line as the dropdown at
 * the top of the identity cell (`formControlStyle`: 8px padding, 14px text,
 * 1px border).
 */
const draftCellLineStyle: React.CSSProperties = { minHeight: 36, display: 'flex', alignItems: 'center' };
const chevronStyle: React.CSSProperties = { background: 'none', border: 'none', cursor: 'pointer', color: 'var(--gd-text-muted, #6b7280)', fontSize: 12, padding: 4, lineHeight: 1 };
const expandedCell: React.CSSProperties = { padding: 0, ...listExpandedStyle };
