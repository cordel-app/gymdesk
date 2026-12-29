/**
 * #4828 stage 2 — Finance → Income → Invoices' filters and sort, kept in the page's URL and sent
 * to `GET /invoices`, which does all the narrowing and ordering (`api/src/domain/invoiceList.ts`).
 * This module filters nothing.
 */
import { amountParam } from '../billing-events/billingEventFilters';
import { BILLING_EVENT_STATUS_VALUES } from '../billing-events/billingEventStatusLabel';
import { appendListSortParams, type ListSort } from '@/lib/listSort';

/** An invoice's type, as the API's `INVOICE_LIST_TYPES`. */
export const INVOICE_TYPE_VALUES = ['simplified', 'full', 'rectifying_simplified', 'rectifying_full'] as const;
export type InvoiceTypeValue = (typeof INVOICE_TYPE_VALUES)[number];

export interface InvoiceFilters {
  invoice: string;
  memberId: number | null;
  memberName: string;
  from: string;
  to: string;
  status: string[];
  type: string[];
  amountMin: string;
  amountMax: string;
}

export const EMPTY_INVOICE_FILTERS: InvoiceFilters = {
  invoice: '', memberId: null, memberName: '', from: '', to: '', status: [], type: [], amountMin: '', amountMax: '',
};

interface ParamReader { get(name: string): string | null }

/** The values of a comma-separated parameter the API knows (it answers 400 to any other). */
function known(raw: string | null, values: readonly string[]): string[] {
  return (raw ?? '').split(',').filter((v) => values.includes(v));
}

export function invoiceFiltersFromUrl(p: ParamReader): InvoiceFilters {
  const memberId = Number(p.get('memberId'));
  const hasMember = Number.isInteger(memberId) && memberId > 0;
  return {
    invoice: p.get('invoice') ?? '',
    memberId: hasMember ? memberId : null,
    memberName: hasMember ? p.get('memberName') ?? '' : '',
    from: p.get('from') ?? '',
    to: p.get('to') ?? '',
    status: known(p.get('status'), BILLING_EVENT_STATUS_VALUES),
    type: known(p.get('type'), INVOICE_TYPE_VALUES),
    amountMin: p.get('amountMin') ?? '',
    amountMax: p.get('amountMax') ?? '',
  };
}

export function invoiceFiltersToUrl(f: InvoiceFilters): URLSearchParams {
  const p = new URLSearchParams();
  if (f.invoice.trim()) p.set('invoice', f.invoice.trim());
  if (f.memberId) { p.set('memberId', String(f.memberId)); p.set('memberName', f.memberName); }
  if (f.from) p.set('from', f.from);
  if (f.to) p.set('to', f.to);
  if (f.status.length > 0) p.set('status', f.status.join(','));
  if (f.type.length > 0) p.set('type', f.type.join(','));
  if (f.amountMin.trim()) p.set('amountMin', f.amountMin.trim());
  if (f.amountMax.trim()) p.set('amountMax', f.amountMax.trim());
  return p;
}

export function hasInvoiceFilter(f: InvoiceFilters): boolean {
  return invoiceFiltersToUrl(f).toString() !== '';
}

/** Appends the filters to `GET /invoices`' query string. */
export function appendInvoiceApiFilters(p: URLSearchParams, f: InvoiceFilters): void {
  if (f.invoice.trim()) p.set('invoice', f.invoice.trim());
  if (f.memberId) p.set('member_id', String(f.memberId));
  if (f.from) p.set('from', f.from);
  if (f.to) p.set('to', f.to);
  if (f.status.length > 0) p.set('status', f.status.join(','));
  if (f.type.length > 0) p.set('type', f.type.join(','));
  const min = amountParam(f.amountMin);
  const max = amountParam(f.amountMax);
  if (min !== null) p.set('amount_min', min);
  if (max !== null) p.set('amount_max', max);
}

/** The columns `GET /invoices` sorts by (`INVOICE_SORT`). */
export const INVOICE_SORT_KEYS = ['invoice', 'member', 'type', 'payment_method', 'issued_at', 'paid_at'] as const;
export type InvoiceSortKey = (typeof INVOICE_SORT_KEYS)[number];
export type InvoiceSort = ListSort<InvoiceSortKey>;

/** Newest invoice first, the API's own default. */
export const DEFAULT_INVOICE_SORT: InvoiceSort = { key: 'issued_at', direction: 'desc' };

export function invoiceSortFromUrl(p: ParamReader): InvoiceSort {
  const key = p.get('sort');
  if (!(INVOICE_SORT_KEYS as readonly string[]).includes(key ?? '')) return DEFAULT_INVOICE_SORT;
  return { key: key as InvoiceSortKey, direction: p.get('order') === 'desc' ? 'desc' : 'asc' };
}

/** The default sort writes nothing, so a plain open keeps a clean URL. */
export function appendInvoiceSortToUrl(p: URLSearchParams, sort: InvoiceSort): void {
  if (sort.key === DEFAULT_INVOICE_SORT.key && sort.direction === DEFAULT_INVOICE_SORT.direction) return;
  appendListSortParams(p, sort);
}
