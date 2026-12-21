/**
 * #4668 — *Export to Excel* on the Billing Events page.
 *
 * The API decides which events the file holds (`GET /payments/billing-events/export`: the
 * list's own filters, sort and status rule, unpaged); this module only builds that request
 * from the page's state and lays the rows out as one sheet. It filters, sorts and derives
 * nothing — a value it cannot word is left blank rather than guessed.
 *
 * The columns are the table's, in the table's order and under the table's headers, plus
 * **Payer Member** right after **Member**: who pays the event (`payer_member_id`, else the
 * Member), kept apart from the Member it is for and from the table's actor column.
 * Dates are real spreadsheet dates in the gym's zone and formats, amounts numbers in euros.
 */
import {
  gymSpreadsheetDateOnly, gymSpreadsheetDateTime, type GymFormatSettings,
} from '@/lib/gymFormat';
import type { XlsxCell, XlsxColumnFormat, XlsxSheet } from '@/lib/xlsxWorkbook';
import { appendApiFilters, billingEventIdFilter, type BillingEventFilters } from './billingEventFilters';
import { appendSort, type BillingEventSort } from './billingEventSort';
import { billingEventStatusLabelKey } from './billingEventStatusLabel';
import { paymentActorLabel } from './paymentActorLabel';

/** The fields of an exported row (a subset of the list row). */
export interface BillingEventExportRow {
  id: number | null;
  member_name: string | null;
  payer_name?: string | null;
  name?: string | null;
  plan_name?: string | null;
  payment_method_name?: string | null;
  attempt_count?: number | null;
  billing_date: string;
  last_transaction_at?: string | null;
  created_at: string | null;
  amount: string | null;
  actual_amount?: string | null;
  event_type: string;
  status: string | null;
  normalized_payment_status?: string | null;
  actor?: string | null;
  actor_is_job?: boolean;
}

export interface BillingEventExportResponse {
  items: BillingEventExportRow[];
  total: number;
}

/** The sheet's columns, in order; each names its header's `billing_events_page.*` key and number format. */
export const BILLING_EVENT_EXPORT_COLUMNS: ReadonlyArray<{ key: string; labelKey: string; format: XlsxColumnFormat }> = [
  { key: 'id', labelKey: 'billing_events_page.col_id', format: 'int' },
  { key: 'member', labelKey: 'billing_events_page.col_member', format: null },
  { key: 'payer_member', labelKey: 'billing_events_page.col_payer_member', format: null },
  { key: 'event_name', labelKey: 'billing_events_page.col_event_name', format: null },
  { key: 'payment_method', labelKey: 'billing_events_page.header_method', format: null },
  { key: 'attempts', labelKey: 'billing_events_page.header_attempts', format: 'int' },
  { key: 'billing_date', labelKey: 'billing_events_page.col_date', format: 'date' },
  { key: 'last_transaction', labelKey: 'billing_events_page.col_last_transaction', format: 'datetime' },
  { key: 'created_at', labelKey: 'billing_events_page.col_created', format: 'datetime' },
  { key: 'amount', labelKey: 'billing_events_page.col_amount', format: 'eur' },
  { key: 'actual_amount', labelKey: 'billing_events_page.col_actual_amount', format: 'eur' },
  { key: 'status', labelKey: 'billing_events_page.col_status', format: null },
  { key: 'normalized_payment_status', labelKey: 'billing_events_page.col_normalized_payment_status', format: null },
  { key: 'actor', labelKey: 'billing_events_page.col_actor', format: null },
];

/** The normalized payment statuses this app has a label for (`billing_events_page.normalized_*`). */
const NORMALIZED_STATUSES = [
  'completed', 'pending', 'failed', 'expired', 'canceled', 'refunded', 'partially_refunded', 'error',
] as const;

/**
 * The export request for the page's current state: the same filters and sort the list sends
 * (`appendApiFilters()` / `appendSort()`), without `limit` / `offset`. `null` when the ID
 * filter can match no event — the page then reports an empty result without asking.
 */
export function billingEventExportPath(filters: BillingEventFilters, sort: BillingEventSort): string | null {
  if (billingEventIdFilter(filters.id).kind === 'invalid') return null;
  const p = new URLSearchParams();
  appendApiFilters(p, filters);
  appendSort(p, sort);
  const qs = p.toString();
  return `/payments/billing-events/export${qs ? `?${qs}` : ''}`;
}

/** A stored euro amount as a number cell; blank when absent or unreadable. */
export function amountCell(value: string | null | undefined): number | null {
  if (value == null || String(value).trim() === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function labelOrBlank(t: (key: string) => string, key: string | null): string {
  return key ? t(key) : '';
}

function normalizedStatusLabel(status: string | null | undefined, t: (key: string) => string): string {
  if (!status) return '';
  return (NORMALIZED_STATUSES as readonly string[]).includes(status) ? t(`billing_events_page.normalized_${status}`) : '';
}

/** One exported row, cell by cell, in `BILLING_EVENT_EXPORT_COLUMNS` order. */
export function billingEventExportCells(
  row: BillingEventExportRow,
  opts: { t: (key: string) => string; fmt: GymFormatSettings },
): XlsxCell[] {
  const { t, fmt } = opts;
  return [
    row.id,
    row.member_name ?? '',
    row.payer_name ?? '',
    row.name ?? row.plan_name ?? '',
    row.payment_method_name ?? '',
    row.attempt_count ?? 0,
    // billing_date is a calendar day (never zone-shifted); the two instants are read in the gym's zone.
    gymSpreadsheetDateOnly(row.billing_date),
    gymSpreadsheetDateTime(row.last_transaction_at, fmt),
    gymSpreadsheetDateTime(row.created_at, fmt),
    amountCell(row.amount),
    amountCell(row.actual_amount),
    labelOrBlank(t, billingEventStatusLabelKey(row)),
    normalizedStatusLabel(row.normalized_payment_status, t),
    row.actor_is_job || (row.actor && row.actor.trim() !== '') ? paymentActorLabel(row, t) : '',
  ];
}

/** The workbook's one sheet: the translated headers, then one row per event in the API's order. */
export function billingEventExportSheet(
  rows: BillingEventExportRow[],
  opts: { t: (key: string) => string; fmt: GymFormatSettings },
): XlsxSheet {
  return {
    name: opts.t('billing_events_page.title'),
    header: BILLING_EVENT_EXPORT_COLUMNS.map((c) => opts.t(c.labelKey)),
    rows: rows.map((r) => billingEventExportCells(r, opts)),
    formats: BILLING_EVENT_EXPORT_COLUMNS.map((c) => c.format),
  };
}

/** `billing-events-2026-12-21.xlsx`, dated with the day it was taken (the caller's `today`, `YYYY-MM-DD`). */
export function billingEventExportFileName(today: string): string {
  return `billing-events-${today}.xlsx`;
}
