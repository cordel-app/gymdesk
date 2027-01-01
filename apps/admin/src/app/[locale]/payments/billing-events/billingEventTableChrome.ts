import type React from 'react';
import {
  LIST_DIVIDER_COLOR, listCellStyle, listCellTextStyle, listExpandedStyle, listHeaderCellStyle,
  listMutedCellTextStyle, listRowDividerStyle, listSurfaceStyle,
} from '@/components/listChrome';
import { sortableHeaderTextStyle } from '@/components/SortableHeader';

// #4259 — the Billing Events table's chrome, built from the shared list chrome
// (`listChrome.ts`) and the sortable header look `DataTable` gives Purchases, so
// its surface, header, cells, dividers, text colours, empty state and expanded
// row follow the Theme (Global Style → Tables) instead of literals of its own.
// Nothing here decides what a cell holds: the table keeps its 15 columns, its
// sort buttons, its expansion and its ⋮ menus.

/** Columns of the shared table (chevron, 13 data columns, actions); the expanded row spans them all. */
export const BILLING_EVENTS_TABLE_COLUMNS = 15;

/** The secondary text colour of the table (muted cells, the chevron, the empty state). */
export const BILLING_EVENTS_MUTED_TEXT = 'var(--gd-text-muted, #6b7280)';

/** The `<table>`: the list card's surface, as `DataTable` draws it. */
export const billingEventsTableStyle: React.CSSProperties = {
  width: '100%', borderCollapse: 'collapse', ...listSurfaceStyle,
};

/** The header row: no band, a hairline under it — `DataTable`'s sortable header row. */
export const billingEventsHeaderRowStyle: React.CSSProperties = {
  textAlign: 'left', borderBottom: `1px solid ${LIST_DIVIDER_COLOR}`,
};

/** A column title: the list's header inset and the sortable header's type. */
export const billingEventsHeaderCellStyle: React.CSSProperties = {
  ...listHeaderCellStyle, ...sortableHeaderTextStyle,
};

/** A value: the list's cell inset and the Theme's Cell Text Color / Cell Font Size. */
export const billingEventsCellStyle: React.CSSProperties = {
  ...listCellStyle, ...listCellTextStyle,
};

/** A secondary value (the id, the event name): Muted Cell Text Color / Muted Cell Font Size. */
export const billingEventsMutedCellStyle: React.CSSProperties = {
  ...listCellStyle, ...listMutedCellTextStyle,
};

/** The chevron cell: the cell inset, in the muted text colour. */
export const billingEventsChevronCellStyle: React.CSSProperties = {
  ...listCellStyle, color: BILLING_EVENTS_MUTED_TEXT, fontSize: 12,
};

/** The one-line empty state across every column. */
export const billingEventsEmptyCellStyle: React.CSSProperties = {
  ...listCellStyle, padding: '24px 16px', textAlign: 'center', color: BILLING_EVENTS_MUTED_TEXT,
};

/** The pagination bar under the table: its count in the muted text colour (#4917). */
export const billingEventsPaginationStyle: React.CSSProperties = {
  display: 'flex', alignItems: 'center', gap: 12, marginTop: 16, fontSize: 13, color: BILLING_EVENTS_MUTED_TEXT,
};

/**
 * A row: the list's row divider. #4910: it takes no `expanded`, because a row looks
 * the same open or closed; only the expansion below it
 * (`billingEventsExpandedCellStyle`) sits on the recessed surface.
 */
export function billingEventsRowStyle(opts: { expandable: boolean; highlighted: boolean }): React.CSSProperties {
  return {
    ...listRowDividerStyle,
    ...(opts.expandable ? { cursor: 'pointer' } : {}),
    // #3569: the event a link opened the table at.
    ...(opts.highlighted ? { outline: '2px solid var(--brand, #6c63ff)', outlineOffset: -2 } : {}),
  };
}

/** The expanded row's own cell: the recessed surface, indented past the chevron. */
export const billingEventsExpandedCellStyle: React.CSSProperties = {
  padding: '0 0 0 48px', background: listExpandedStyle.background,
};

/**
 * #4711 — the block holding the expanded cell's content. An auto-layout table
 * sizes its columns from every cell, so a long value in the expansion used to
 * resize the header's columns: `width: 0` keeps the content out of that sizing,
 * `minWidth: 100%` still fills the cell, and content wider than it scrolls here.
 */
export const billingEventsExpandedContentStyle: React.CSSProperties = {
  width: 0, minWidth: '100%', overflowX: 'auto',
};

/** A hairline inside the expanded content (its own tables' rows). */
export const billingEventsInnerDivider = `1px solid ${LIST_DIVIDER_COLOR}`;

// #4359 — the expanded content's own text roles. A `<button>` does not inherit
// its colour from the page, so every text the expansion draws names one of
// these rather than relying on inheritance (a section heading rendered in the
// browser's default black on a dark Theme's recessed surface).

/** A primary value in the expanded content: Cell Text Color, else Typography's Body Text Color. */
export const BILLING_EVENTS_TEXT = 'var(--gd-cell-text, var(--gd-color-body, #333333))';

/** A failure (a failure reason, a provider error code): the Theme's Status Error colour. */
export const BILLING_EVENTS_ERROR_TEXT = 'var(--gd-status-error, #c0392b)';

/** The expanded content's block: every inherited text reads in the primary role. */
export const billingEventsExpandedBodyStyle: React.CSSProperties = {
  padding: '12px 16px 16px', color: BILLING_EVENTS_TEXT,
};

/** A collapsible section's heading and its disclosure arrow. */
export const billingEventsSectionToggleStyle: React.CSSProperties = {
  display: 'flex', alignItems: 'center', gap: 6, background: 'none', border: 'none', padding: 0,
  cursor: 'pointer', fontWeight: 600, fontSize: 13, fontFamily: 'inherit', color: BILLING_EVENTS_TEXT,
};

/** A detail's label (Details section): the muted role. */
export const billingEventsDetailLabelStyle: React.CSSProperties = {
  color: BILLING_EVENTS_MUTED_TEXT, fontSize: 12,
};

/** A detail's value (Details section): the primary role. */
export const billingEventsDetailValueStyle: React.CSSProperties = {
  color: BILLING_EVENTS_TEXT, fontSize: 13, fontWeight: 500,
};

/** A column title inside the expanded content (lines, transactions, documents). */
export const billingEventsInnerHeaderCellStyle: React.CSSProperties = {
  padding: '4px 10px', textAlign: 'left', fontWeight: 600, color: BILLING_EVENTS_TEXT,
};

/** A value cell inside the expanded content's own tables. */
export const billingEventsInnerCellStyle: React.CSSProperties = {
  padding: '6px 10px', color: BILLING_EVENTS_TEXT,
};

/** Secondary text inside the expanded content (a promotion, a reference, a note). */
export const billingEventsInnerMutedTextStyle: React.CSSProperties = {
  color: BILLING_EVENTS_MUTED_TEXT, fontSize: 12,
};
