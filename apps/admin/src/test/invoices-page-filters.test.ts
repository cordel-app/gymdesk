// #4828 stage 2 — Finance → Income → Invoices: the filters and sort survive the URL and reach the
// API under its names, and the section has its own flag inside Income.
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_INVOICE_SORT, EMPTY_INVOICE_FILTERS, appendInvoiceApiFilters, appendInvoiceSortToUrl, hasInvoiceFilter,
  invoiceFiltersFromUrl, invoiceFiltersToUrl, invoiceSortFromUrl, type InvoiceFilters,
} from '@/app/[locale]/payments/invoices/invoiceFilters';
import { filterNavGroups, navigationGroups } from '@/config/navigationGroups';

const all: InvoiceFilters = {
  invoice: 'S-2026-0003', memberId: 7, memberName: 'Ana', from: '2026-01-01', to: '2026-01-31',
  status: ['paid', 'partially_refunded'], type: ['full', 'rectifying_full'], amountMin: '-20', amountMax: '50',
};

describe('#4828 Invoices filters', () => {
  it('reads back from the URL what it wrote', () => {
    expect(invoiceFiltersFromUrl(invoiceFiltersToUrl(all))).toEqual(all);
    expect(invoiceFiltersFromUrl(new URLSearchParams())).toEqual(EMPTY_INVOICE_FILTERS);
    expect(hasInvoiceFilter(EMPTY_INVOICE_FILTERS)).toBe(false);
    expect(hasInvoiceFilter({ ...EMPTY_INVOICE_FILTERS, type: ['full'] })).toBe(true);
  });

  it('drops a status or type the API would refuse', () => {
    const f = invoiceFiltersFromUrl(new URLSearchParams('status=paid,bogus&type=nope&memberId=x&memberName=Ana'));
    expect(f).toEqual({ ...EMPTY_INVOICE_FILTERS, status: ['paid'] });
  });

  it('sends every filter under the API\'s names, a decimal comma as a point', () => {
    const p = new URLSearchParams();
    appendInvoiceApiFilters(p, { ...all, amountMin: '10,5', amountMax: 'abc' });
    expect(Object.fromEntries(p)).toEqual({
      invoice: 'S-2026-0003', member_id: '7', from: '2026-01-01', to: '2026-01-31',
      status: 'paid,partially_refunded', type: 'full,rectifying_full', amount_min: '10.5',
    });
  });

  it('starts newest first with a clean URL and falls back on an unknown column', () => {
    const p = new URLSearchParams();
    appendInvoiceSortToUrl(p, DEFAULT_INVOICE_SORT);
    expect(p.toString()).toBe('');
    appendInvoiceSortToUrl(p, { key: 'paid_at', direction: 'asc' });
    expect(invoiceSortFromUrl(p)).toEqual({ key: 'paid_at', direction: 'asc' });
    expect(invoiceSortFromUrl(new URLSearchParams('sort=bogus&order=asc'))).toEqual(DEFAULT_INVOICE_SORT);
  });
});

describe('#4828 Invoices in the sidebar', () => {
  const income = (flags: Record<string, boolean>) => filterNavGroups(navigationGroups, 'accountant', flags)
    .find((g) => g.id === 'payments')?.items.map((i) => i.labelKey);

  it('follows its own flag, and its group\'s', () => {
    expect(income({})).toContain('nav.invoices');
    expect(income({ 'payments.invoices': false })).not.toContain('nav.invoices');
    expect(income({ 'payments.transactions': false })).toContain('nav.invoices');
    expect(income({ payments: false })).toBeUndefined();
  });
});
