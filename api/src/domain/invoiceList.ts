/**
 * #4828 stage 2 — the filters and sort of Finance → Income → Invoices (`GET /invoices`),
 * spelled once as SQL over `invoices i` joined to its Billing Event `be`.
 *
 * - `invoice`: the invoice's number, partial, or its id (`12` matches either, `#12` the id only).
 * - `date_from` / `date_to`: the issue date, inclusive, as calendar days of the gym's time zone
 *   (the zone the list prints the date in).
 * - `amount_min` / `amount_max`: the total the invoice states (`INVOICE_TOTAL_SQL`), signed, so a
 *   rectifying invoice is negative; inclusive.
 * - `type`: any of `INVOICE_LIST_TYPES`; a rectifying invoice is a type of its own.
 *
 * The payment status is not here: it is the Billing Event's shown status
 * (`shownBillingEventStatus()`), whose refund states are derived outside SQL.
 */
import { likeContains } from './billingEventListFilters';
import { dayWindow } from './homeDashboard';
import type { ListSortSpec } from './listSort';

export const INVOICE_LIST_TYPES = ['simplified', 'full', 'rectifying_simplified', 'rectifying_full'] as const;
export type InvoiceListType = (typeof INVOICE_LIST_TYPES)[number];

export function invoiceListType(inv: { invoice_type: 'simplified' | 'full'; related_invoice_id: number | null }): InvoiceListType {
  return inv.related_invoice_id == null ? inv.invoice_type : `rectifying_${inv.invoice_type}`;
}

/**
 * The total an invoice states, signed as `loadDocumentFigures()` (`api/invoice-figures.ts`) signs
 * it: its event's amount; negated when it rectifies in full; the refund's own amount, negated,
 * when a refund issued it.
 */
export const INVOICE_TOTAL_SQL = `(CASE
  WHEN i.related_invoice_id IS NULL THEN be.amount
  WHEN i.refund_payment_request_id IS NULL THEN -be.amount
  ELSE -(SELECT irf.amount FROM payment_requests irf WHERE irf.id = i.refund_payment_request_id)
END)`;

/** When the event's money was collected: its latest completed payment (a waiver collects nothing). */
export const EVENT_PAID_AT_SQL = `(SELECT COALESCE(ipr.completed_at, ipr.created_at) FROM payment_requests ipr
  WHERE ipr.billing_event_id = be.id AND ipr.status = 'completed'
    AND COALESCE(ipr.transaction_type, 'payment') <> 'refund' AND COALESCE(ipr.method, 'provider') <> 'waive'
  ORDER BY ipr.created_at DESC, ipr.id DESC LIMIT 1)`;

/** The method the Billing Events list shows for the event (its latest attempt that names one). */
export const EVENT_PAYMENT_METHOD_SQL = `(SELECT ipm.payment_method_name FROM payment_requests ipm
  WHERE ipm.billing_event_id = be.id AND ipm.payment_method_name IS NOT NULL
  ORDER BY ipm.created_at DESC, ipm.id DESC LIMIT 1)`;

export interface InvoiceListFilter {
  invoice?: string;
  member_id?: number;
  date_from?: string;
  date_to?: string;
  amount_min?: number;
  amount_max?: number;
  type?: readonly InvoiceListType[];
}

export function invoiceListFilterSql(f: InvoiceListFilter, timeZone: string): { clauses: string[]; params: unknown[] } {
  const clauses: string[] = [];
  const params: unknown[] = [];

  const invoice = f.invoice?.trim();
  if (invoice) {
    const id = /^#?(\d{1,10})$/.exec(invoice)?.[1];
    if (id && invoice.startsWith('#')) {
      clauses.push('i.id = ?');
      params.push(Number(id));
    } else {
      clauses.push(id ? '(i.fiscal_number LIKE ? OR i.id = ?)' : 'i.fiscal_number LIKE ?');
      params.push(likeContains(invoice), ...(id ? [Number(id)] : []));
    }
  }
  if (f.member_id !== undefined) { clauses.push('be.member_id = ?'); params.push(f.member_id); }
  if (f.date_from) { clauses.push('i.issued_at >= ?'); params.push(dayWindow(f.date_from, timeZone).from); }
  if (f.date_to) { clauses.push('i.issued_at < ?'); params.push(dayWindow(f.date_to, timeZone).to); }
  if (f.amount_min !== undefined) { clauses.push(`${INVOICE_TOTAL_SQL} >= ?`); params.push(f.amount_min); }
  if (f.amount_max !== undefined) { clauses.push(`${INVOICE_TOTAL_SQL} <= ?`); params.push(f.amount_max); }
  if (f.type?.length) {
    clauses.push(`(${f.type.map((t) => (
      `(i.invoice_type = ? AND i.related_invoice_id IS ${t.startsWith('rectifying_') ? 'NOT ' : ''}NULL)`
    )).join(' OR ')})`);
    params.push(...f.type.map((t) => t.replace('rectifying_', '')));
  }
  return { clauses, params };
}

export type InvoiceSortKey = 'invoice' | 'member' | 'type' | 'payment_method' | 'issued_at' | 'paid_at';

/** `parseListSort()`'s declaration: newest invoice first until a header is clicked. */
export const INVOICE_SORT: ListSortSpec<InvoiceSortKey> = {
  columns: {
    invoice: 'i.fiscal_number',
    member: 'm.name',
    type: "CONCAT(i.related_invoice_id IS NOT NULL, i.invoice_type)",
    payment_method: EVENT_PAYMENT_METHOD_SQL,
    issued_at: 'i.issued_at',
    paid_at: EVENT_PAID_AT_SQL,
  },
  defaultKey: 'issued_at',
  defaultDirection: 'desc',
  tiebreaker: 'i.id',
};
