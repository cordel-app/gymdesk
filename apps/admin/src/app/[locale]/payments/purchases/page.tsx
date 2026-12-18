'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { useApiClient } from '@/lib/apiClient';
import { useGym } from '@/context/GymContext';
import { MultiSelectFilter } from '@/components/MultiSelectFilter';
import { FilterBar, FilterField, filterButtonStyle, filterControlStyle } from '@/components/FilterBar';
import {
  EMPTY_BILLING_EVENT_FILTERS, billingEventIdFilter, hasActiveFilter, type BillingEventFilters,
} from '../billing-events/billingEventFilters';
import { MemberFilter } from '../billing-events/MemberFilter';
import { PurchasesTable } from '../../members/MemberPurchases';
import type { MemberPurchase } from '../../members/purchasesTabView';
import { purchaseStatusKey } from '@/lib/purchaseName';
import {
  PURCHASE_STATUS_VALUES, appendPurchaseApiFilters, isDefaultPurchaseDateRange, lastMonthRange,
  purchaseFiltersFromUrl, purchaseFiltersToUrl, todayIsoDay,
} from './purchaseFilters';
import { useGymFormatSettings } from '@/lib/useGymFormatSettings';
import { formatGymDateOnly } from '@/lib/gymFormat';
import { listNameBadgeStyle } from '@/components/listChrome';
import { nextSort } from '@/lib/listSort';
import {
  appendPurchaseApiSort, appendPurchaseSortToUrl, purchaseSortFromUrl, type PurchaseSort, type PurchaseSortKey,
} from './purchaseSort';

/**
 * #3613 — Payments & Billing → **Purchases**: every purchase of the gym (`GET /payments/purchases`
 * with no `member_id`), drawn by the Member card's own Purchases list (`PurchasesTable`) with a
 * Purchase ID and a Member column, behind the Billing Events page's filters. Every filter is the
 * API's; this page keeps them in the URL and draws.
 */

interface PageResult { items: MemberPurchase[]; total: number; limit: number; offset: number }
interface FilterOptions { processed_by: string[]; payment_methods: Array<{ code: string; name: string }> }

const DEFAULT_LIMIT = 50;

function withCurrent(values: string[], current: string): string[] {
  return current && !values.includes(current) ? [...values, current] : values;
}

export default function PurchasesPage() {
  const t = useTranslations();
  const locale = useLocale();
  const router = useRouter();
  const searchParams = useSearchParams();
  const { apiFetch } = useApiClient();
  const { activeGymId, loading: gymLoading } = useGym();

  const fmt = useGymFormatSettings();
  // #4648: the day the default range ends on, fixed for the life of the page.
  const [today] = useState(() => todayIsoDay());
  // #4648: a plain open (no filter in the URL) starts on the purchases created in the last month.
  const [filters, setFilters] = useState<BillingEventFilters>(() => purchaseFiltersFromUrl(searchParams, today));
  // #4260: the clicked header's sort, kept in the URL beside the filters; the API orders every page.
  const [sort, setSort] = useState<PurchaseSort>(() => purchaseSortFromUrl(searchParams));
  const [draft, setDraft] = useState({ id: filters.id, product: filters.product, amountMin: filters.amountMin, amountMax: filters.amountMax });
  const [options, setOptions] = useState<FilterOptions>({ processed_by: [], payment_methods: [] });
  const idFilter = billingEventIdFilter(filters.id);
  const [offset, setOffset] = useState(0);
  const [items, setItems] = useState<MemberPurchase[] | null>(null);
  const [total, setTotal] = useState(0);
  const [error, setError] = useState(false);

  function replaceUrl(nextFilters: BillingEventFilters, nextSortState: PurchaseSort) {
    const p = purchaseFiltersToUrl(nextFilters, today);
    appendPurchaseSortToUrl(p, nextSortState);
    router.replace(`/${locale}/payments/purchases${p.toString() ? '?' + p.toString() : ''}`, { scroll: false });
  }
  function applyFilters(next: BillingEventFilters) {
    setFilters(next);
    replaceUrl(next, sort);
  }
  function applySort(key: PurchaseSortKey) {
    const next = nextSort(sort, key);
    setSort(next);
    replaceUrl(filters, next);
  }
  function patchFilters(patch: Partial<BillingEventFilters>) {
    applyFilters({ ...filters, ...patch });
  }

  useEffect(() => {
    if (draft.id === filters.id && draft.product === filters.product && draft.amountMin === filters.amountMin && draft.amountMax === filters.amountMax) return;
    const timer = setTimeout(() => patchFilters(draft), 400);
    return () => clearTimeout(timer);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft]);

  useEffect(() => {
    if (!activeGymId) return;
    apiFetch<FilterOptions>('/payments/billing-events/filter-options')
      .then(setOptions)
      .catch(() => setOptions({ processed_by: [], payment_methods: [] }));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeGymId]);

  const load = useCallback(async (off: number) => {
    if (!activeGymId) return;
    setError(false);
    if (idFilter.kind === 'invalid') { setItems([]); setTotal(0); setOffset(0); return; }
    setItems(null);
    try {
      const p = new URLSearchParams({ limit: String(DEFAULT_LIMIT), offset: String(off) });
      appendPurchaseApiFilters(p, filters);
      appendPurchaseApiSort(p, sort);
      const data = await apiFetch<PageResult>(`/payments/purchases?${p}`);
      setItems(data.items ?? []);
      setTotal(data.total);
      setOffset(off);
    } catch {
      setError(true);
      setItems([]);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeGymId, filters, sort]);

  useEffect(() => { if (!gymLoading) load(0); }, [gymLoading, load]);
  const reloadCurrentPage = useCallback(() => { load(offset); }, [load, offset]);

  const statusOptions = PURCHASE_STATUS_VALUES.map((v) => {
    const key = purchaseStatusKey(v);
    return { value: v, label: key ? t(`members.${key}` as any) : v };
  });
  const pageEnd = Math.min(offset + DEFAULT_LIMIT, total);
  const hasDateFilter = Boolean(filters.from || filters.to);
  const isDefaultRange = isDefaultPurchaseDateRange(filters, today);
  const dateRangeText = filters.from && filters.to
    ? t('purchases_page.filter_date_range', { from: formatGymDateOnly(filters.from, fmt), to: formatGymDateOnly(filters.to, fmt) })
    : filters.from
      ? t('purchases_page.filter_date_since', { from: formatGymDateOnly(filters.from, fmt) })
      : t('purchases_page.filter_date_until', { to: formatGymDateOnly(filters.to, fmt) });

  return (
    <div>
      <h1 style={{ margin: '0 0 16px' }}>{t('purchases_page.title')}</h1>

      <FilterBar>
        <FilterField label={t('purchases_page.filter_id')} htmlFor="pu-filter-id">
          <input
            id="pu-filter-id" type="search" inputMode="numeric" value={draft.id}
            placeholder={t('purchases_page.filter_id_placeholder')}
            onChange={(e) => setDraft((d) => ({ ...d, id: e.target.value }))}
            style={{ ...filterControlStyle, width: 110 }}
          />
        </FilterField>
        <FilterField label={t('billing_events_page.filter_member')}>
          <MemberFilter
            value={filters.memberName}
            placeholder={t('billing_events_page.filter_member')}
            onSelect={(m) => patchFilters({ memberId: m.id, memberName: m.name })}
            onClear={() => patchFilters({ memberId: null, memberName: '' })}
          />
        </FilterField>
        <FilterField label={t('billing_events_page.filter_product')} htmlFor="pu-filter-product">
          <input
            id="pu-filter-product" type="search" value={draft.product}
            placeholder={t('billing_events_page.filter_product_placeholder')}
            onChange={(e) => setDraft((d) => ({ ...d, product: e.target.value }))}
            style={{ ...filterControlStyle, minWidth: 180 }}
          />
        </FilterField>
        <FilterField label={t('billing_events_page.filter_processed_by')} htmlFor="pu-filter-processed-by">
          <select
            id="pu-filter-processed-by" value={filters.processedBy}
            onChange={(e) => patchFilters({ processedBy: e.target.value })}
            style={filterControlStyle}
          >
            <option value="">{t('billing_events_page.filter_any')}</option>
            {withCurrent(options.processed_by, filters.processedBy).map((name) => (
              <option key={name} value={name}>{name}</option>
            ))}
          </select>
        </FilterField>
        <FilterField label={t('billing_events_page.filter_payment_method')} htmlFor="pu-filter-method">
          <select
            id="pu-filter-method" value={filters.paymentMethod}
            onChange={(e) => patchFilters({ paymentMethod: e.target.value })}
            style={filterControlStyle}
          >
            <option value="">{t('billing_events_page.filter_any')}</option>
            {options.payment_methods.map((m) => <option key={m.code} value={m.code}>{m.name}</option>)}
            {filters.paymentMethod && !options.payment_methods.some((m) => m.code === filters.paymentMethod) && (
              <option value={filters.paymentMethod}>{filters.paymentMethod}</option>
            )}
          </select>
        </FilterField>
        <FilterField label={t('purchases_page.filter_from')} htmlFor="pu-filter-from">
          <input
            id="pu-filter-from" type="date" value={filters.from} max={filters.to || undefined}
            onChange={(e) => patchFilters({ from: e.target.value })} style={filterControlStyle}
          />
        </FilterField>
        <FilterField label={t('purchases_page.filter_to')} htmlFor="pu-filter-to">
          <input
            id="pu-filter-to" type="date" value={filters.to} min={filters.from || undefined}
            onChange={(e) => patchFilters({ to: e.target.value })} style={filterControlStyle}
          />
        </FilterField>
        <FilterField label={t('billing_events_page.filter_amount_min')} htmlFor="pu-filter-amount-min">
          <input
            id="pu-filter-amount-min" type="number" inputMode="decimal" step="0.01" value={draft.amountMin}
            onChange={(e) => setDraft((d) => ({ ...d, amountMin: e.target.value }))}
            style={{ ...filterControlStyle, width: 110 }}
          />
        </FilterField>
        <FilterField label={t('billing_events_page.filter_amount_max')} htmlFor="pu-filter-amount-max">
          <input
            id="pu-filter-amount-max" type="number" inputMode="decimal" step="0.01" value={draft.amountMax}
            onChange={(e) => setDraft((d) => ({ ...d, amountMax: e.target.value }))}
            style={{ ...filterControlStyle, width: 110 }}
          />
        </FilterField>
        <FilterField label={t('billing_events_page.filter_status')}>
          <MultiSelectFilter
            label={t('billing_events_page.filter_status')}
            options={statusOptions}
            selected={filters.status}
            onChange={(next) => patchFilters({ status: next })}
          />
        </FilterField>
        {hasActiveFilter(filters) && (
          <button
            type="button"
            onClick={() => {
              setDraft({ id: '', product: '', amountMin: '', amountMax: '' });
              applyFilters(EMPTY_BILLING_EVENT_FILTERS);
            }}
            style={filterButtonStyle}
          >
            {t('billing_events_page.filter_clear')}
          </button>
        )}
      </FilterBar>

      {/* #4648: the date filter, always spelled out with the field it reads
          (the purchase's creation day), so a narrowed list never reads as
          missing purchases — and one click away from every date. */}
      <div data-testid="pu-date-summary" style={dateSummaryRowStyle}>
        {hasDateFilter ? (
          <>
            <button
              type="button"
              onClick={() => patchFilters({ from: '', to: '' })}
              style={dateChipStyle}
              aria-label={t('purchases_page.filter_date_show_all')}
              title={t('purchases_page.filter_date_show_all')}
            >
              {t('purchases_page.filter_date_summary', { range: dateRangeText })}
              <span aria-hidden="true" style={{ marginLeft: 5, opacity: 0.7 }}>×</span>
            </button>
            {isDefaultRange && <span>{t('purchases_page.filter_date_default_note')}</span>}
          </>
        ) : (
          <span>{t('purchases_page.filter_date_all')}</span>
        )}
        {!isDefaultRange && (
          <button type="button" onClick={() => patchFilters(lastMonthRange(today))} style={dateLinkStyle}>
            {t('purchases_page.filter_date_restore_default')}
          </button>
        )}
      </div>

      {error && <p role="alert" style={{ color: 'red', fontSize: 14 }}>{t('members.purchases_error')}</p>}

      <PurchasesTable
        items={items}
        onChanged={reloadCurrentPage}
        emptyText={t('purchases_page.empty')}
        showPurchaseId
        showMember
        sort={sort}
        onSort={(key) => applySort(key as PurchaseSortKey)}
        transparentHeader
      />

      <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginTop: 16, fontSize: 13, color: '#6b7280' }}>
        <button
          onClick={() => load(Math.max(0, offset - DEFAULT_LIMIT))}
          disabled={offset === 0}
          style={{ padding: '4px 10px', cursor: offset === 0 ? 'not-allowed' : 'pointer', opacity: offset === 0 ? 0.4 : 1 }}
        >
          ← {t('billing_events_page.previous')}
        </button>
        <span>{total === 0 ? '0' : `${offset + 1}–${pageEnd}`} / {total}</span>
        <button
          onClick={() => load(offset + DEFAULT_LIMIT)}
          disabled={pageEnd >= total}
          style={{ padding: '4px 10px', cursor: pageEnd >= total ? 'not-allowed' : 'pointer', opacity: pageEnd >= total ? 0.4 : 1 }}
        >
          {t('billing_events_page.next')} →
        </button>
      </div>
    </div>
  );
}

// #4648: the date summary row wears the Billing Events Status row's chip
// (#4646, itself the list's own `listNameBadgeStyle` pill) — no new badge style.
const dateSummaryRowStyle: React.CSSProperties = {
  display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, margin: '-6px 0 14px',
  fontSize: 13, color: 'var(--gd-text-muted, #6b7280)',
};

const dateChipStyle: React.CSSProperties = {
  ...listNameBadgeStyle,
  marginLeft: 0,
  border: 'none',
  cursor: 'pointer',
  display: 'inline-flex',
  alignItems: 'center',
  padding: '3px 8px',
};

const dateLinkStyle: React.CSSProperties = {
  border: 'none', background: 'none', padding: 0, cursor: 'pointer', fontSize: 13,
  color: 'var(--gd-link, #6c63ff)',
};
