import type React from 'react';
import {
  BILLING_EVENTS_ERROR_TEXT, BILLING_EVENTS_MUTED_TEXT, BILLING_EVENTS_TEXT,
  billingEventsCellStyle, billingEventsChevronCellStyle, billingEventsDetailLabelStyle,
  billingEventsDetailValueStyle, billingEventsEmptyCellStyle, billingEventsExpandedBodyStyle,
  billingEventsExpandedCellStyle, billingEventsHeaderCellStyle, billingEventsHeaderRowStyle,
  billingEventsMutedCellStyle, billingEventsRowStyle, billingEventsTableStyle,
} from '@/app/[locale]/payments/billing-events/billingEventTableChrome';

// #4489 — Cordel → Jobs wears the Billing Events table chrome (#4259 / #4359):
// the same `<table>` surface, header row, cell insets and text roles, row
// dividers, chevron, empty state and recessed expanded row. The styles are the
// Billing Events module's own objects, not copies, so the two screens cannot
// drift apart. Nothing here decides what a cell holds: both tabs keep their
// columns, their run actions (▶, Sandbox, Debug), their expansion and the log.

export const jobsTableStyle = billingEventsTableStyle;
export const jobsHeaderRowStyle = billingEventsHeaderRowStyle;
export const jobsHeaderCellStyle = billingEventsHeaderCellStyle;
export const jobsCellStyle = billingEventsCellStyle;
export const jobsMutedCellStyle = billingEventsMutedCellStyle;
export const jobsChevronCellStyle = billingEventsChevronCellStyle;
export const jobsEmptyCellStyle = billingEventsEmptyCellStyle;
export const jobsExpandedCellStyle = billingEventsExpandedCellStyle;
export const jobsExpandedBodyStyle: React.CSSProperties = { ...billingEventsExpandedBodyStyle, fontSize: 13 };

export const JOBS_TEXT = BILLING_EVENTS_TEXT;
export const JOBS_MUTED_TEXT = BILLING_EVENTS_MUTED_TEXT;
export const JOBS_ERROR_TEXT = BILLING_EVENTS_ERROR_TEXT;
/** A warning in a run's log: the Theme's Status Warning colour. */
export const JOBS_WARNING_TEXT = 'var(--gd-status-warning, #b26a00)';
/** The confirmation after a manual run: the Theme's Status Success colour. */
export const JOBS_SUCCESS_TEXT = 'var(--gd-status-success, #1e7e40)';

/** A log entry's label and value: the Billing Events Details section's roles. */
export const jobsDetailLabelStyle = billingEventsDetailLabelStyle;
export const jobsDetailValueStyle: React.CSSProperties = { ...billingEventsDetailValueStyle, margin: 0 };

/**
 * A job row: every one expands, none is highlighted.
 *
 * #4533: the row keeps its collapsed background while it is expanded, on both tabs (Jobs and
 * Log history). The Billing Events chrome tints an expanded row with the recessed surface; here
 * only the expanded cell below it (`jobsExpandedCellStyle`) wears that surface, so opening or
 * closing a run never changes how its own row looks. The style therefore takes no `expanded`.
 */
export const jobsRowStyle: React.CSSProperties = billingEventsRowStyle({ expanded: false, expandable: true, highlighted: false });

/** Enter / Space on a focused row toggles it, as a click does. */
export function onRowKey(toggle: () => void) {
  return (e: React.KeyboardEvent) => {
    if (e.target !== e.currentTarget) return;
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); }
  };
}

/** The pagination bar under the table: the Billing Events one. */
export const jobsPaginationStyle: React.CSSProperties = {
  display: 'flex', alignItems: 'center', gap: 12, marginTop: 16, fontSize: 13, color: JOBS_MUTED_TEXT,
};

export function jobsPageButtonStyle(disabled: boolean): React.CSSProperties {
  return { padding: '4px 10px', cursor: disabled ? 'not-allowed' : 'pointer', opacity: disabled ? 0.4 : 1 };
}

/**
 * #4534: every Jobs and Log history row stays on one line. A text cell's content sits in a
 * box this wide at most and ends in an ellipsis; the cell's `title` carries the full text.
 */
export function jobsTruncatedTextStyle(maxWidth: number): React.CSSProperties {
  return { maxWidth, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' };
}

/** #4534: a compact, right-aligned count column. */
export const jobsNumericCellStyle: React.CSSProperties = {
  ...billingEventsCellStyle, textAlign: 'right', whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums',
};
