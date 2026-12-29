'use client';

/**
 * #4828 stage 2 — Finance → Income → **Invoices**: every invoice the gym has issued
 * (`GET /invoices`), in the Assigned Plans list's table (`DataTable`, a row expands into its
 * traceability). The API filters, sorts and pages; this page keeps the choices in the URL.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useApiClient } from '@/lib/apiClient';
import { useGym } from '@/context/GymContext';
import { DataTable, type Column } from '@/components/DataTable';
import { FilterBar, FilterField, filterButtonStyle, filterControlStyle } from '@/components/FilterBar';
import { MultiSelectFilter } from '@/components/MultiSelectFilter';
import { formErrorStyle, secondaryBtnSmall } from '@/components/formChrome';
import { listMutedCellTextStyle, listNameBadgeStyle } from '@/components/listChrome';
import { useGymFormatSettings } from '@/lib/useGymFormatSettings';
import { formatGymDateTime } from '@/lib/gymFormat';
import { appendListSortParams, nextSort } from '@/lib/listSort';
import { MemberFilter } from '../billing-events/MemberFilter';
import { StatusBadge } from '../billing-events/BillingEventExpandedRow';
import { billingEventStatusFilterOptions, billingEventStatusLabelKey } from '../billing-events/billingEventStatusLabel';
import { InvoiceTraceability } from './InvoiceTraceability';
import {
  EMPTY_INVOICE_FILTERS, INVOICE_TYPE_VALUES, appendInvoiceApiFilters, appendInvoiceSortToUrl, hasInvoiceFilter,
  invoiceFiltersFromUrl, invoiceFiltersToUrl, invoiceSortFromUrl,
  type InvoiceFilters, type InvoiceSort, type InvoiceSortKey, type InvoiceTypeValue,
} from './invoiceFilters';

interface InvoiceListRow {
  id: number;
  fiscal_number: string | null;
  type: InvoiceTypeValue;
  issued_at: string | null;
  total: string | null;
  member_id: number | null;
  member_name: string | null;
  billing_event_id: number;
  payment_status: string | null;
  payment_method_name: string | null;
  paid_at: string | null;
}

interface PageResult { items: InvoiceListRow[]; total: number; limit: number; offset: number }

const PAGE_SIZE = 50;

export default function InvoicesPage() {
  const t = useTranslations();
  const locale = useLocale();
  const router = useRouter();
  const searchParams = useSearchParams();
  const { apiFetch } = useApiClient();
  const { activeGymId, loading: gymLoading } = useGym();
  const gymFmt = useGymFormatSettings();

  const [filters, setFilters] = useState<InvoiceFilters>(() => invoiceFiltersFromUrl(searchParams));
  const [sort, setSort] = useState<InvoiceSort>(() => invoiceSortFromUrl(searchParams));
  // Typed fields are committed after a pause.
  const [draft, setDraft] = useState({ invoice: filters.invoice, amountMin: filters.amountMin, amountMax: filters.amountMax });
  const [items, setItems] = useState<InvoiceListRow[]>([]);
  const [total, setTotal] = useState(0);
  const [offset, setOffset] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [expanded, setExpanded] = useState<Set<React.Key>>(new Set());
  const latestRequest = useRef(0);

  function replaceUrl(f: InvoiceFilters, s: InvoiceSort) {
    const p = invoiceFiltersToUrl(f);
    appendInvoiceSortToUrl(p, s);
    router.replace(`/${locale}/payments/invoices${p.toString() ? `?${p}` : ''}`, { scroll: false });
  }
  function applyFilters(next: InvoiceFilters) {
    setFilters(next);
    replaceUrl(next, sort);
  }
  function patchFilters(patch: Partial<InvoiceFilters>) {
    applyFilters({ ...filters, ...patch });
  }
  function applySort(key: string) {
    const next = nextSort(sort, key as InvoiceSortKey);
    setSort(next);
    replaceUrl(filters, next);
  }

  useEffect(() => {
    if (draft.invoice === filters.invoice && draft.amountMin === filters.amountMin && draft.amountMax === filters.amountMax) return;
    const timer = setTimeout(() => patchFilters(draft), 400);
    return () => clearTimeout(timer);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft]);

  const load = useCallback(async (off: number) => {
    if (!activeGymId) return;
    const request = ++latestRequest.current;
    setLoading(true);
    setError(false);
    try {
      const p = new URLSearchParams({ limit: String(PAGE_SIZE), offset: String(off) });
      appendInvoiceApiFilters(p, filters);
      appendListSortParams(p, sort);
      const data = await apiFetch<PageResult>(`/invoices?${p}`);
      // A slower answer to earlier filters never replaces the current ones'.
      if (request !== latestRequest.current) return;
      setItems(data.items);
      setTotal(data.total);
      setOffset(off);
      setExpanded(new Set());
    } catch {
      if (request === latestRequest.current) setError(true);
    } finally {
      if (request === latestRequest.current) setLoading(false);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeGymId, filters, sort]);

  useEffect(() => { if (!gymLoading) load(0); }, [gymLoading, load]);

  function toggle(row: InvoiceListRow) {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (!next.delete(row.id)) next.add(row.id);
      return next;
    });
  }

  const typeLabel = (type: InvoiceTypeValue) => t(`billing_events_page.doc_type_${type}` as any);
  const dateTime = (v: string | null) => (v ? formatGymDateTime(v, gymFmt) : '—');

  const columns: Column<InvoiceListRow>[] = [
    {
      header: t('invoices_page.col_invoice'),
      mobile: 'name',
      sortKey: 'invoice',
      title: (row) => row.fiscal_number ?? undefined,
      render: (row) => (
        <>
          <div style={{ fontWeight: 500 }}>{row.fiscal_number ?? '—'}</div>
          <div style={{ ...listMutedCellTextStyle, fontWeight: 400 }}>#{row.id}</div>
        </>
      ),
    },
    { header: t('invoices_page.col_member'), mobile: 'secondary', sortKey: 'member', render: (row) => row.member_name ?? '—' },
    {
      header: t('invoices_page.col_type'), mobile: 'secondary', sortKey: 'type',
      render: (row) => <span style={{ ...listNameBadgeStyle, marginLeft: 0 }}>{typeLabel(row.type)}</span>,
    },
    { header: t('invoices_page.col_payment_method'), mobile: 'secondary', sortKey: 'payment_method', render: (row) => row.payment_method_name ?? '—' },
    { header: t('invoices_page.col_issued'), mobile: 'secondary', sortKey: 'issued_at', render: (row) => dateTime(row.issued_at) },
    {
      header: t('invoices_page.col_payment_status'),
      mobile: 'keep',
      render: (row) => {
        const key = billingEventStatusLabelKey({ status: row.payment_status, event_type: '' });
        return key ? <StatusBadge status={row.payment_status!} label={t(key as any)} /> : '—';
      },
    },
    { header: t('invoices_page.col_paid_at'), mobile: 'secondary', sortKey: 'paid_at', render: (row) => dateTime(row.paid_at) },
  ];

  const pageEnd = Math.min(offset + PAGE_SIZE, total);
  const filtered = hasInvoiceFilter(filters);

  return (
    <div>
      <h1 style={{ margin: '0 0 16px' }}>{t('invoices_page.title')}</h1>

      <FilterBar>
        <FilterField label={t('invoices_page.col_invoice')} htmlFor="inv-filter-invoice">
          <input
            id="inv-filter-invoice" type="search" maxLength={30} value={draft.invoice}
            placeholder={t('invoices_page.filter_invoice_placeholder')}
            onChange={(e) => setDraft((d) => ({ ...d, invoice: e.target.value }))}
            style={{ ...filterControlStyle, width: 170 }}
          />
        </FilterField>
        <FilterField label={t('invoices_page.col_member')}>
          <MemberFilter
            value={filters.memberName}
            placeholder={t('invoices_page.col_member')}
            onSelect={(m) => patchFilters({ memberId: m.id, memberName: m.name })}
            onClear={() => patchFilters({ memberId: null, memberName: '' })}
          />
        </FilterField>
        <FilterField label={t('invoices_page.filter_from')} htmlFor="inv-filter-from">
          <input
            id="inv-filter-from" type="date" value={filters.from} max={filters.to || undefined}
            onChange={(e) => patchFilters({ from: e.target.value })} style={filterControlStyle}
          />
        </FilterField>
        <FilterField label={t('invoices_page.filter_to')} htmlFor="inv-filter-to">
          <input
            id="inv-filter-to" type="date" value={filters.to} min={filters.from || undefined}
            onChange={(e) => patchFilters({ to: e.target.value })} style={filterControlStyle}
          />
        </FilterField>
        <FilterField label={t('invoices_page.col_payment_status')}>
          <MultiSelectFilter
            label={t('invoices_page.col_payment_status')}
            options={billingEventStatusFilterOptions().map((o) => ({ value: o.value, label: t(o.labelKey as any) }))}
            selected={filters.status}
            onChange={(status) => patchFilters({ status })}
          />
        </FilterField>
        <FilterField label={t('invoices_page.col_type')}>
          <MultiSelectFilter
            label={t('invoices_page.col_type')}
            options={INVOICE_TYPE_VALUES.map((v) => ({ value: v, label: typeLabel(v) }))}
            selected={filters.type}
            onChange={(type) => patchFilters({ type })}
          />
        </FilterField>
        <FilterField label={t('billing_events_page.filter_amount_min')} htmlFor="inv-filter-min">
          <input
            id="inv-filter-min" type="number" inputMode="decimal" step="0.01" value={draft.amountMin}
            onChange={(e) => setDraft((d) => ({ ...d, amountMin: e.target.value }))}
            style={{ ...filterControlStyle, width: 110 }}
          />
        </FilterField>
        <FilterField label={t('billing_events_page.filter_amount_max')} htmlFor="inv-filter-max">
          <input
            id="inv-filter-max" type="number" inputMode="decimal" step="0.01" value={draft.amountMax}
            onChange={(e) => setDraft((d) => ({ ...d, amountMax: e.target.value }))}
            style={{ ...filterControlStyle, width: 110 }}
          />
        </FilterField>
        {filtered && (
          <button
            type="button"
            style={filterButtonStyle}
            onClick={() => {
              setDraft({ invoice: '', amountMin: '', amountMax: '' });
              applyFilters(EMPTY_INVOICE_FILTERS);
            }}
          >
            {t('billing_events_page.filter_clear')}
          </button>
        )}
      </FilterBar>

      {error ? (
        <div>
          <div role="alert" style={formErrorStyle}>{t('invoices_page.load_error')}</div>
          <button type="button" style={secondaryBtnSmall} onClick={() => load(offset)}>{t('invoices_page.retry')}</button>
        </div>
      ) : (
        <DataTable
          columns={columns}
          rows={items}
          rowKey={(row) => row.id}
          loading={loading}
          loadingText={t('invoices_page.loading')}
          emptyText={t(filtered ? 'invoices_page.empty_filtered' : 'invoices_page.empty')}
          themedCellText
          sort={sort}
          onSort={applySort}
          expandedRowKeys={expanded}
          onToggleExpand={toggle}
          clickRowToExpand
          renderExpanded={(row) => <InvoiceTraceability invoiceId={row.id} gymFmt={gymFmt} />}
        />
      )}

      {!error && !loading && total > 0 && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginTop: 16, fontSize: 13, color: 'var(--gd-text-muted, #6b7280)' }}>
          <button type="button" style={secondaryBtnSmall} disabled={offset === 0} onClick={() => load(Math.max(0, offset - PAGE_SIZE))}>
            ← {t('billing_events_page.previous')}
          </button>
          <span>{offset + 1}–{pageEnd} / {total}</span>
          <button type="button" style={secondaryBtnSmall} disabled={pageEnd >= total} onClick={() => load(offset + PAGE_SIZE)}>
            {t('billing_events_page.next')} →
          </button>
        </div>
      )}
    </div>
  );
}
