'use client';

/**
 * #4828 stage 3 — Finance → Expenses → **Suppliers** (`/suppliers`), in the Assigned Plans list's
 * table: a row expands into the supplier's details, and `⋮ → Edit` turns them into the form.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { useApiClient } from '@/lib/apiClient';
import { useGym } from '@/context/GymContext';
import { useModuleAccess } from '@/lib/useModuleAccess';
import { useGymFormatSettings } from '@/lib/useGymFormatSettings';
import { formatGymDateTime } from '@/lib/gymFormat';
import { appendListSortParams, nextSort, type ListSort } from '@/lib/listSort';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { ContextMenu, type ContextMenuItem } from '@/components/ContextMenu';
import { CrudModal } from '@/components/CrudModal';
import { DataTable, type Column } from '@/components/DataTable';
import { DetailsModalField, detailsModalGridStyle } from '@/components/DetailsModalFields';
import { FilterBar, FilterField, filterControlStyle } from '@/components/FilterBar';
import { StatusBadge } from '@/components/StatusBadge';
import { StatusFilter } from '@/components/StatusFilter';
import { StatusToggle } from '@/components/StatusToggle';
import { useToast } from '@/components/Toast';
import { ViewAuditLogButton } from '@/components/ViewAuditLogButton';
import { cardTextLinkStyle, formErrorStyle, formValueStyle, secondaryBtnSmall } from '@/components/formChrome';
import { cardSurfaceStyle, primaryBtnStyle, readOnlyStyle } from '@/components/ui';
import { SupplierBankAccounts } from './SupplierBankAccounts';
import { SupplierForm, codeName } from './SupplierForm';
import { SupplierLayout } from './SupplierLayout';
import {
  SUPPLIER_STATUSES, SUPPLIER_TYPES,
  type Supplier, type SupplierField, type SupplierOptions, type SupplierStatus,
} from './supplierProfile';

type SupplierSortKey = 'name' | 'tax_id' | 'created_at' | 'created_by' | 'status';
interface PageResult { items: Supplier[]; total: number; limit: number; offset: number }

const PAGE_SIZE = 50;

export default function SuppliersPage() {
  const t = useTranslations('suppliers_page');
  const tStatus = useTranslations('status');
  const locale = useLocale();
  const { apiFetch } = useApiClient();
  const { activeGymId, loading: gymLoading } = useGym();
  const { canWrite, readOnlyTitle } = useModuleAccess('FINANCIALS', 'finance.expenses.suppliers');
  const gymFmt = useGymFormatSettings();
  const { toast } = useToast();

  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState('');
  const [type, setType] = useState('');
  const [sort, setSort] = useState<ListSort<SupplierSortKey>>({ key: 'name', direction: 'asc' });

  const [items, setItems] = useState<Supplier[]>([]);
  const [total, setTotal] = useState(0);
  const [offset, setOffset] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [options, setOptions] = useState<SupplierOptions | null>(null);
  const latestRequest = useRef(0);

  const [expanded, setExpanded] = useState<Set<React.Key>>(new Set());
  const [adding, setAdding] = useState(false);
  /** The supplier whose new bank account is being typed. */
  const [addingAccountTo, setAddingAccountTo] = useState<number | null>(null);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [statusSavingId, setStatusSavingId] = useState<number | null>(null);
  const [details, setDetails] = useState<Supplier | null>(null);
  const [deleting, setDeleting] = useState<Supplier | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);

  useEffect(() => {
    const timer = setTimeout(() => setQuery(search.trim()), 300);
    return () => clearTimeout(timer);
  }, [search]);

  const load = useCallback(async (off: number) => {
    if (!activeGymId) return;
    const request = ++latestRequest.current;
    setError(false);
    try {
      const p = new URLSearchParams({ limit: String(PAGE_SIZE), offset: String(off) });
      if (query) p.set('q', query);
      if (status) p.set('status', status);
      if (type) p.set('supplier_type', type);
      appendListSortParams(p, sort);
      const data = await apiFetch<PageResult>(`/suppliers?${p}`);
      // A slower answer to earlier filters never replaces the current ones'.
      if (request !== latestRequest.current) return;
      setItems(data.items);
      setTotal(data.total);
      setOffset(off);
    } catch {
      if (request === latestRequest.current) setError(true);
    } finally {
      if (request === latestRequest.current) setLoading(false);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeGymId, query, status, type, sort]);

  useEffect(() => {
    if (gymLoading) return;
    if (!activeGymId) { setLoading(false); return; }
    setLoading(true);
    setExpanded(new Set());
    setEditingId(null);
    load(0);
  }, [gymLoading, activeGymId, load]);

  // Another gym has its own suppliers and categories.
  useEffect(() => {
    setAdding(false);
    setOptions(null);
    if (gymLoading || !activeGymId) return undefined;
    let current = true;
    apiFetch<SupplierOptions>('/suppliers/options')
      .then((o) => { if (current) setOptions(o); })
      .catch((err: any) => { if (current) toast(err?.message ?? t('error_generic')); });
    return () => { current = false; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gymLoading, activeGymId]);

  function goTo(off: number) {
    setExpanded(new Set());
    setEditingId(null);
    load(off);
  }

  function toggle(row: Supplier) {
    if (editingId === row.id) return;
    setExpanded((prev) => {
      const next = new Set(prev);
      if (!next.delete(row.id)) next.add(row.id);
      return next;
    });
  }

  function openEdit(row: Supplier) {
    setAddingAccountTo(null);
    setEditingId(row.id);
    setExpanded((prev) => new Set(prev).add(row.id));
  }

  function openAddAccount(row: Supplier) {
    setEditingId(null);
    setAddingAccountTo(row.id);
    setExpanded((prev) => new Set(prev).add(row.id));
  }

  async function create(payload: Record<string, unknown>) {
    await apiFetch('/suppliers', { method: 'POST', body: JSON.stringify(payload) });
    setAdding(false);
    goTo(0);
  }

  async function update(id: number, payload: Record<string, unknown>) {
    await apiFetch(`/suppliers/${id}`, { method: 'PUT', body: JSON.stringify(payload) });
    setEditingId(null);
    load(offset);
  }

  async function changeStatus(row: Supplier, next: SupplierStatus) {
    if (next === row.status) return;
    setStatusSavingId(row.id);
    try {
      await apiFetch(`/suppliers/${row.id}`, { method: 'PUT', body: JSON.stringify({ status: next }) });
      await load(offset);
    } catch (err: any) {
      toast(err?.message ?? t('error_generic'));
    } finally {
      setStatusSavingId(null);
    }
  }

  async function confirmDelete() {
    if (!deleting) return;
    setDeleteBusy(true);
    try {
      await apiFetch(`/suppliers/${deleting.id}`, { method: 'DELETE' });
      if (editingId === deleting.id) setEditingId(null);
      // The last row of a page takes the page with it.
      load(items.length === 1 ? Math.max(0, offset - PAGE_SIZE) : offset);
    } catch (err: any) {
      toast(err?.message ?? t('error_generic'));
    } finally {
      setDeleting(null);
      setDeleteBusy(false);
    }
  }

  const dateTime = (v: string | null) => (v ? formatGymDateTime(v, gymFmt) : '—');

  function fieldValue(row: Supplier, field: SupplierField): React.ReactNode {
    const raw = row[field.key];
    if (raw === null || raw === '') return '—';
    switch (field.kind) {
      case 'type': return t(`type_${row.supplier_type}`);
      case 'country': return codeName(locale, 'region', String(raw));
      case 'currency': return `${raw} · ${codeName(locale, 'currency', String(raw))}`;
      case 'category': return row.category_name ?? '—';
      case 'days': return t('days', { count: Number(raw) });
      // The API only stores http(s) addresses.
      case 'website': return <a href={String(raw)} target="_blank" rel="noopener noreferrer" style={cardTextLinkStyle}>{raw}</a>;
      default: return raw;
    }
  }

  function menuItems(row: Supplier): ContextMenuItem[] {
    const write = { disabled: !canWrite, title: readOnlyTitle };
    return [
      { kind: 'edit' as const, label: t('edit'), onClick: () => openEdit(row), ...write },
      { label: t('add_bank_account'), onClick: () => openAddAccount(row), ...write },
      { kind: 'delete' as const, label: t('delete'), onClick: () => setDeleting(row), danger: true, ...write },
      { kind: 'details' as const, label: t('details'), onClick: () => setDetails(row) },
    ];
  }

  const columns: Column<Supplier>[] = [
    {
      header: t('col_name'), mobile: 'name', sortKey: 'name',
      title: (row) => row.name,
      render: (row) => <div style={{ fontWeight: 500 }}>{row.name}</div>,
    },
    { header: t('label_tax_id'), mobile: 'secondary', sortKey: 'tax_id', render: (row) => row.tax_id ?? '—' },
    { header: t('col_created_at'), mobile: 'secondary', sortKey: 'created_at', render: (row) => dateTime(row.created_at) },
    { header: t('col_created_by'), mobile: 'secondary', sortKey: 'created_by', render: (row) => row.created_by ?? '—' },
    {
      header: t('col_status'), mobile: 'keep', sortKey: 'status',
      render: (row) => <StatusBadge status={row.status} label={tStatus(row.status)} />,
    },
    {
      header: t('col_actions'), mobile: 'actions',
      render: (row) => <ContextMenu ariaLabel={t('actions_for', { name: row.name })} items={menuItems(row)} />,
    },
  ];

  function renderExpanded(row: Supplier) {
    if (editingId === row.id) {
      return (
        <div style={bodyStyle}>
          <SupplierForm supplier={row} options={options} onSave={(p) => update(row.id, p)} onCancel={() => setEditingId(null)} />
        </div>
      );
    }
    return (
      <div style={bodyStyle}>
        <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
          <StatusToggle
            tone="theme"
            ariaLabel={t('col_status')}
            options={SUPPLIER_STATUSES.map((s) => ({ value: s, label: tStatus(s) }))}
            value={row.status}
            onChange={(next) => changeStatus(row, next as SupplierStatus)}
            disabled={!canWrite || statusSavingId === row.id}
            title={readOnlyTitle}
          />
        </div>
        <SupplierLayout
          renderField={(field) => (
            <div style={{ ...formValueStyle, overflowWrap: 'anywhere', ...(field.kind === 'multiline' ? { whiteSpace: 'pre-wrap' } : null) }}>
              {fieldValue(row, field)}
            </div>
          )}
        />
        <SupplierBankAccounts
          supplierId={row.id} gymFmt={gymFmt} canWrite={canWrite}
          adding={addingAccountTo === row.id} onAddingDone={() => setAddingAccountTo(null)}
        />
      </div>
    );
  }

  const filtered = !!(query || status || type);
  const pageEnd = Math.min(offset + PAGE_SIZE, total);

  return (
    <div>
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 12, marginBottom: 16 }}>
        <h1 style={{ margin: 0 }}>{t('title')}</h1>
        <button
          type="button" onClick={() => setAdding(true)} disabled={!canWrite || adding} title={readOnlyTitle}
          style={readOnlyStyle(primaryBtnStyle(), !canWrite)}
        >
          {t('add')}
        </button>
      </div>

      <FilterBar>
        <FilterField label={t('filter_search')} htmlFor="suppliers-search">
          <input
            id="suppliers-search" type="search" maxLength={100} value={search} placeholder={t('filter_search_placeholder')}
            onChange={(e) => setSearch(e.target.value)} style={{ ...filterControlStyle, width: 220 }}
          />
        </FilterField>
        <FilterField label={t('col_status')} htmlFor="suppliers-status">
          <StatusFilter
            id="suppliers-status" value={status} onChange={setStatus} allLabel={t('filter_all')} style={filterControlStyle}
            options={SUPPLIER_STATUSES.map((s) => ({ value: s, label: tStatus(s) }))}
          />
        </FilterField>
        <FilterField label={t('label_type')} htmlFor="suppliers-type">
          <StatusFilter
            id="suppliers-type" value={type} onChange={setType} allLabel={t('filter_all')} style={filterControlStyle}
            options={SUPPLIER_TYPES.map((v) => ({ value: v, label: t(`type_${v}`) }))}
          />
        </FilterField>
      </FilterBar>

      {adding && (
        <div style={{ ...cardSurfaceStyle, ...bodyStyle, marginBottom: 16 }}>
          <SupplierForm supplier={null} options={options} onSave={create} onCancel={() => setAdding(false)} />
        </div>
      )}

      {error ? (
        <div>
          <div role="alert" style={formErrorStyle}>{t('load_error')}</div>
          <button type="button" style={{ ...secondaryBtnSmall, marginTop: 10 }} onClick={() => load(offset)}>{t('retry')}</button>
        </div>
      ) : (
        <DataTable
          columns={columns}
          rows={items}
          rowKey={(row) => row.id}
          loading={loading}
          loadingText={t('loading')}
          emptyText={t(filtered ? 'empty_filtered' : 'empty')}
          themedCellText
          sort={sort}
          onSort={(key) => setSort((s) => nextSort(s, key as SupplierSortKey))}
          expandedRowKeys={expanded}
          onToggleExpand={toggle}
          clickRowToExpand
          renderExpanded={renderExpanded}
        />
      )}

      {!error && !loading && total > PAGE_SIZE && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginTop: 16, fontSize: 13, color: 'var(--gd-text-muted, #6b7280)' }}>
          <button type="button" style={secondaryBtnSmall} disabled={offset === 0} onClick={() => goTo(Math.max(0, offset - PAGE_SIZE))}>
            ← {t('previous')}
          </button>
          <span>{offset + 1}–{pageEnd} / {total}</span>
          <button type="button" style={secondaryBtnSmall} disabled={pageEnd >= total} onClick={() => goTo(offset + PAGE_SIZE)}>
            {t('next')} →
          </button>
        </div>
      )}

      <CrudModal
        open={!!details}
        title={details?.name ?? ''}
        hideSave
        cancelLabel={t('close')}
        saveLabel=""
        onCancel={() => setDetails(null)}
        onSave={() => {}}
        extraFooter={<ViewAuditLogButton entityType="supplier" entityId={details?.id} onNavigate={() => setDetails(null)} />}
      >
        {details && (
          <div style={detailsModalGridStyle}>
            <DetailsModalField label="ID" value={String(details.id)} />
            <DetailsModalField label={t('col_status')} value={tStatus(details.status)} />
            <DetailsModalField label={t('col_created_at')} value={dateTime(details.created_at)} />
            <DetailsModalField label={t('col_created_by')} value={details.created_by ?? '—'} />
            <DetailsModalField label={t('modified_at')} value={dateTime(details.modified_at)} />
            <DetailsModalField label={t('modified_by')} value={details.modified_by ?? '—'} />
          </div>
        )}
      </CrudModal>

      <ConfirmDialog
        open={!!deleting}
        message={t('confirm_delete', { name: deleting?.name ?? '' })}
        confirmLabel={t('delete')}
        cancelLabel={t('cancel')}
        busy={deleteBusy}
        onConfirm={confirmDelete}
        onCancel={() => setDeleting(null)}
      />
    </div>
  );
}

const bodyStyle: React.CSSProperties = { padding: '16px 20px' };
