'use client';

/**
 * #4833 stage 2 — Finance → Expenses → **Expenses**: what the gym spends, one card per expense
 * (`GET /expenses`). The API filters, sorts, pages and computes every amount; this page keeps the
 * choices in the URL and shows what each write answers.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { apiErrorMessage, useApiClient } from '@/lib/apiClient';
import { useGym } from '@/context/GymContext';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import type { ContextMenuItem } from '@/components/ContextMenu';
import { CrudModal } from '@/components/CrudModal';
import { NavPageTabs } from '@/components/NavPageTabs';
import { FilterBar, FilterField, filterButtonStyle, filterControlStyle } from '@/components/FilterBar';
import { MultiSelectFilter } from '@/components/MultiSelectFilter';
import { SortableHeaderLabel } from '@/components/SortableHeader';
import { StatusFilter } from '@/components/StatusFilter';
import { useToast } from '@/components/Toast';
import { ViewAuditLogButton } from '@/components/ViewAuditLogButton';
import { CardDetailRow } from '@/components/CardDetailRow';
import { cardMutedTextStyle, formErrorStyle, innerCardStyle, secondaryBtnSmall, secondaryBtnStyle } from '@/components/formChrome';
import { primaryBtnStyle, readOnlyStyle } from '@/components/ui';
import { formatGymDateTime } from '@/lib/gymFormat';
import { appendListSortParams, nextSort } from '@/lib/listSort';
import { useGymFormatSettings } from '@/lib/useGymFormatSettings';
import { useModuleAccess } from '@/lib/useModuleAccess';
import { ExpenseCard, type ExpenseSections, type LoadedExpense } from './ExpenseCard';
import { ExpenseCategoriesPanel } from './ExpenseCategoriesPanel';
import { ExpenseDocuments, type ExpenseUpload } from './ExpenseDocuments';
import { ExpenseForm } from './ExpenseForm';
import { ExpensePayments, type ExpenseWrite } from './ExpensePayments';
import {
  EMPTY_EXPENSE_FILTERS, EXPENSE_PAYMENT_STATUS_VALUES, EXPENSE_SORT_KEYS, EXPENSE_STATUS_VALUES, appendExpenseSortToUrl,
  expenseFilterParams, expenseFiltersFromUrl, expenseSortFromUrl, hasExpenseFilter,
  type ExpenseFilters, type ExpenseSort,
} from './expenseFilters';
import {
  canConfirmExpense, canEditExpense, canPayExpense, documentUploadPath, emptyExpenseForm, expenseFormFrom, expensePayload, hasPayments, heldSupplier,
  refusalKey, type ExpenseCategory, type ExpenseDetail, type ExpenseFormValues, type ExpenseRow, type ExpenseSupplier,
} from './expenseModel';

interface PageResult { items: ExpenseRow[]; total: number; limit: number; offset: number }
/** What is open on the page: one expense at a time, read, edited or taking a payment or a document. */
interface Open { id: number; mode: 'read' | 'edit' | 'pay' | 'document' }
interface Asking { expense: ExpenseRow; action: 'cancel' | 'delete' }

const PAGE_SIZE = 50;

export default function ExpensesPage() {
  const t = useTranslations('expenses_page');
  const locale = useLocale();
  const router = useRouter();
  const searchParams = useSearchParams();
  const { apiFetch, uploadFetch } = useApiClient();
  const { activeGymId, loading: gymLoading } = useGym();
  const { canWrite, readOnlyTitle } = useModuleAccess('FINANCIALS', 'finance.expenses.expenses');
  const { toast } = useToast();
  const gymFmt = useGymFormatSettings();

  const [filters, setFilters] = useState<ExpenseFilters>(() => expenseFiltersFromUrl(searchParams));
  const [sort, setSort] = useState<ExpenseSort>(() => expenseSortFromUrl(searchParams));
  // The search is committed after a pause.
  const [search, setSearch] = useState(filters.q);
  const [items, setItems] = useState<ExpenseRow[]>([]);
  const [total, setTotal] = useState(0);
  const [offset, setOffset] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [categories, setCategories] = useState<ExpenseCategory[]>([]);
  const [suppliers, setSuppliers] = useState<ExpenseSupplier[]>([]);
  const [categoriesOpen, setCategoriesOpen] = useState(false);

  const [adding, setAdding] = useState(false);
  const [open, setOpen] = useState<Open | null>(null);
  const [detail, setDetail] = useState<LoadedExpense>(null);
  const [openSections, setOpenSections] = useState<ExpenseSections>({ payments: false, documents: false });
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [asking, setAsking] = useState<Asking | null>(null);
  const [auditOf, setAuditOf] = useState<ExpenseDetail | null>(null);
  const latestList = useRef(0);
  const latestDetail = useRef(0);

  // ─── Filters ───────────────────────────────────────────────────────────────

  function replaceUrl(f: ExpenseFilters, s: ExpenseSort) {
    const p = expenseFilterParams(f);
    appendExpenseSortToUrl(p, s);
    router.replace(`/${locale}/finance/expenses${p.toString() ? `?${p}` : ''}`, { scroll: false });
  }
  function applyFilters(next: ExpenseFilters) {
    setFilters(next);
    replaceUrl(next, sort);
  }
  const patchFilters = (patch: Partial<ExpenseFilters>) => applyFilters({ ...filters, ...patch });

  useEffect(() => {
    if (search === filters.q) return;
    const timer = setTimeout(() => patchFilters({ q: search }), 400);
    return () => clearTimeout(timer);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search]);

  // ─── Reads ─────────────────────────────────────────────────────────────────

  const load = useCallback(async (off: number) => {
    if (!activeGymId) return;
    const request = ++latestList.current;
    setLoading(true);
    setLoadFailed(false);
    try {
      const p = expenseFilterParams(filters);
      p.set('limit', String(PAGE_SIZE));
      p.set('offset', String(off));
      appendListSortParams(p, sort);
      const data = await apiFetch<PageResult>(`/expenses?${p}`);
      // A slower answer to earlier filters never replaces the current ones'.
      if (request !== latestList.current) return;
      setItems(data.items);
      setTotal(data.total);
      setOffset(off);
    } catch {
      if (request === latestList.current) setLoadFailed(true);
    } finally {
      if (request === latestList.current) setLoading(false);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeGymId, filters, sort]);

  const loadCategories = useCallback(async () => {
    if (!activeGymId) return;
    try {
      setCategories(await apiFetch<ExpenseCategory[]>('/expense-categories'));
    } catch (err) {
      toast(apiErrorMessage(err) ?? t('error_generic'));
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeGymId]);

  useEffect(() => {
    if (gymLoading) return;
    close();
    load(0);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gymLoading, load]);
  const loadSuppliers = useCallback(async () => {
    if (!activeGymId) return;
    try {
      setSuppliers((await apiFetch<{ suppliers: ExpenseSupplier[] }>('/expenses/options')).suppliers);
    } catch (err) {
      toast(apiErrorMessage(err) ?? t('error_generic'));
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeGymId]);
  useEffect(() => { if (!gymLoading) { loadCategories(); loadSuppliers(); } }, [gymLoading, loadCategories, loadSuppliers]);

  async function loadDetail(id: number): Promise<ExpenseDetail | null> {
    const request = ++latestDetail.current;
    setDetail(null);
    try {
      const data = await apiFetch<ExpenseDetail>(`/expenses/${id}`);
      if (request !== latestDetail.current) return null;
      setDetail(data);
      return data;
    } catch {
      if (request === latestDetail.current) setDetail('error');
      return null;
    }
  }

  function close() {
    latestDetail.current++;
    setOpen(null);
    setDetail(null);
    setFormError(null);
  }
  /** Back from a form to the read card, unless another expense was opened meanwhile. */
  const backToRead = (id: number) => setOpen((o) => (o?.id === id ? { id, mode: 'read' } : o));
  function openExpense(id: number, mode: Open['mode']) {
    setAdding(false);
    setFormError(null);
    setOpenSections({ payments: mode === 'pay', documents: mode === 'document' });
    setOpen({ id, mode });
    loadDetail(id);
  }

  // ─── Writes ────────────────────────────────────────────────────────────────

  const messageOf = (err: unknown): string => {
    const key = refusalKey(err);
    return key ? t(key as any) : apiErrorMessage(err) ?? t('error_generic');
  };

  /** Every write but the delete answers with the expense as it is now: the card shows that. */
  function showSaved(saved: ExpenseDetail) {
    setItems((rows) => rows.map((r) => (r.id === saved.id ? saved : r)));
    // Another expense may have been opened while this one was being saved.
    setDetail((d) => (d && d !== 'error' && d.id === saved.id ? saved : d));
  }

  const writeExpense: ExpenseWrite = async (path, method, body) => {
    try {
      showSaved(await apiFetch<ExpenseDetail>(`/expenses${path}`, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }));
      return null;
    } catch (err) {
      return messageOf(err);
    }
  };

  const uploadDocument: ExpenseUpload = async (id, type, file) => {
    try {
      showSaved(await uploadFetch(documentUploadPath(id, type, file.name), file) as ExpenseDetail);
      return null;
    } catch (err) {
      return messageOf(err);
    }
  };

  const writeCategory: ExpenseWrite = async (path, method, body) => {
    try {
      await apiFetch(`/expense-categories${path}`, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      await loadCategories();
      return null;
    } catch (err) {
      return messageOf(err);
    }
  };

  async function create(values: ExpenseFormValues) {
    setSaving(true);
    setFormError(null);
    try {
      await apiFetch('/expenses', { method: 'POST', body: JSON.stringify(expensePayload(values)) });
      setAdding(false);
      toast(t('created'), 'success');
      load(0);
    } catch (err) {
      setFormError(messageOf(err));
    } finally {
      setSaving(false);
    }
  }

  async function saveEdit(id: number, values: ExpenseFormValues) {
    setSaving(true);
    setFormError(null);
    const refused = await writeExpense(`/${id}`, 'PUT', expensePayload(values));
    setSaving(false);
    if (refused) setFormError(refused);
    else backToRead(id);
  }

  async function confirmExpense(id: number) {
    const refused = await writeExpense(`/${id}/confirm`, 'POST');
    if (refused) toast(refused);
  }

  async function answerAsking() {
    if (!asking) return;
    const { expense, action } = asking;
    setSaving(true);
    try {
      if (action === 'cancel') {
        const refused = await writeExpense(`/${expense.id}/cancel`, 'POST');
        if (refused) toast(refused);
        // A cancelled expense is not edited, so a form left open would only be refused.
        else backToRead(expense.id);
      } else {
        await apiFetch(`/expenses/${expense.id}`, { method: 'DELETE' });
        if (open?.id === expense.id) close();
        // Deleting the last expense of a page goes back to the one before it.
        load(items.length === 1 ? Math.max(0, offset - PAGE_SIZE) : offset);
      }
    } catch (err) {
      toast(messageOf(err));
    } finally {
      setSaving(false);
      setAsking(null);
    }
  }

  async function showDetails(id: number) {
    try {
      setAuditOf(await apiFetch<ExpenseDetail>(`/expenses/${id}`));
    } catch (err) {
      toast(messageOf(err));
    }
  }

  // ─── Rendering ─────────────────────────────────────────────────────────────

  function menuFor(e: ExpenseRow): ContextMenuItem[] {
    const gate = { disabled: !canWrite, title: readOnlyTitle };
    /** Refused by the API until the payments are removed, so the item says why. */
    const paid = hasPayments(e) ? { disabled: true, title: readOnlyTitle ?? t('refused_expense_has_payments') } : gate;
    return [
      ...(canEditExpense(e) ? [{ kind: 'edit' as const, label: t('edit'), onClick: () => openExpense(e.id, 'edit'), ...gate }] : []),
      ...(canConfirmExpense(e) ? [{ label: t('confirm'), onClick: () => { confirmExpense(e.id); }, ...gate }] : []),
      ...(canPayExpense(e) ? [{ label: t('add_payment'), onClick: () => openExpense(e.id, 'pay'), ...gate }] : []),
      ...(canEditExpense(e) ? [{ label: t('add_document'), onClick: () => openExpense(e.id, 'document'), ...gate }] : []),
      ...(canEditExpense(e) ? [{ label: t('cancel_expense'), onClick: () => setAsking({ expense: e, action: 'cancel' }), danger: true, ...paid }] : []),
      { kind: 'delete' as const, label: t('delete'), onClick: () => setAsking({ expense: e, action: 'delete' }), danger: true, ...paid },
      { kind: 'details' as const, label: t('details'), onClick: () => { showDetails(e.id); } },
    ];
  }

  const pageEnd = Math.min(offset + PAGE_SIZE, total);
  const filtered = hasExpenseFilter(filters);

  return (
    <div>
      <NavPageTabs page="expenses" active="expenses" />
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 10, marginBottom: 16 }}>
        <h1 style={{ margin: 0 }}>{t('title')}</h1>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
          <button type="button" aria-expanded={categoriesOpen} onClick={() => setCategoriesOpen((o) => !o)} style={secondaryBtnStyle}>
            {t('categories')}
          </button>
          <button
            type="button" disabled={!canWrite} title={readOnlyTitle} style={readOnlyStyle(primaryBtnStyle(), !canWrite)}
            onClick={() => { close(); setAdding(true); }}
          >
            {t('add')}
          </button>
        </div>
      </div>

      {categoriesOpen && (
        <ExpenseCategoriesPanel categories={categories} canWrite={canWrite} write={writeCategory} onClose={() => setCategoriesOpen(false)} />
      )}

      {adding && (
        <div style={{ ...innerCardStyle, padding: 16, marginBottom: 16 }}>
          <ExpenseForm
            idPrefix="expense-new" initial={emptyExpenseForm()} categories={categories} suppliers={suppliers} saving={saving} error={formError}
            onSave={create} onCancel={() => { setAdding(false); setFormError(null); }}
          />
        </div>
      )}

      <FilterBar>
        <FilterField label={t('filter_search')} htmlFor="exp-filter-q">
          <input
            id="exp-filter-q" type="search" maxLength={100} value={search} placeholder={t('filter_search_placeholder')}
            onChange={(e) => setSearch(e.target.value)} style={{ ...filterControlStyle, width: 190 }}
          />
        </FilterField>
        <FilterField label={t('status')} htmlFor="exp-filter-status">
          <MultiSelectFilter
            id="exp-filter-status" label={t('status')} clearLabel={t('filter_clear')} style={filterControlStyle}
            options={EXPENSE_STATUS_VALUES.map((v) => ({ value: v, label: t(`status_${v}` as any) }))}
            selected={filters.status} onChange={(status) => patchFilters({ status })}
          />
        </FilterField>
        <FilterField label={t('payment_status')} htmlFor="exp-filter-payment">
          <MultiSelectFilter
            id="exp-filter-payment" label={t('payment_status')} clearLabel={t('filter_clear')} style={filterControlStyle}
            options={EXPENSE_PAYMENT_STATUS_VALUES.map((v) => ({ value: v, label: t(`payment_${v}` as any) }))}
            selected={filters.paymentStatus} onChange={(paymentStatus) => patchFilters({ paymentStatus })}
          />
        </FilterField>
        <FilterField label={t('col_category')} htmlFor="exp-filter-category">
          <StatusFilter
            id="exp-filter-category" value={filters.categoryId} onChange={(categoryId) => patchFilters({ categoryId })}
            options={categories.map((c) => ({ value: String(c.id), label: c.name }))} allLabel={t('all_categories')} style={filterControlStyle}
          />
        </FilterField>
        <FilterField label={t('filter_from')} htmlFor="exp-filter-from">
          <input
            id="exp-filter-from" type="date" value={filters.from} max={filters.to || undefined}
            onChange={(e) => patchFilters({ from: e.target.value })} style={filterControlStyle}
          />
        </FilterField>
        <FilterField label={t('filter_to')} htmlFor="exp-filter-to">
          <input
            id="exp-filter-to" type="date" value={filters.to} min={filters.from || undefined}
            onChange={(e) => patchFilters({ to: e.target.value })} style={filterControlStyle}
          />
        </FilterField>
        {filtered && (
          <button type="button" style={filterButtonStyle} onClick={() => { setSearch(''); applyFilters(EMPTY_EXPENSE_FILTERS); }}>
            {t('filter_clear')}
          </button>
        )}
      </FilterBar>

      {loadFailed ? (
        <div>
          <div role="alert" style={{ ...formErrorStyle, margin: '0 0 10px' }}>{t('load_error')}</div>
          <button type="button" style={secondaryBtnSmall} onClick={() => load(offset)}>{t('retry')}</button>
        </div>
      ) : loading ? (
        <p style={cardMutedTextStyle}>{t('loading')}</p>
      ) : items.length === 0 ? (
        <p style={cardMutedTextStyle}>{t(filtered ? 'empty_filtered' : 'empty')}</p>
      ) : (
        <>
          <div style={{ ...cardMutedTextStyle, display: 'flex', flexWrap: 'wrap', gap: 16, marginBottom: 10 }}>
            <span>{t('sort_by')}</span>
            {EXPENSE_SORT_KEYS.map((key) => (
              <SortableHeaderLabel
                key={key} label={t(`sort_${key}` as any)} sortKey={key} sort={sort}
                onSort={(k) => { const next = nextSort(sort, k); setSort(next); replaceUrl(filters, next); }}
              />
            ))}
          </div>
          {items.map((e) => {
            const mode = open?.id === e.id ? open.mode : null;
            return (
              <ExpenseCard
                key={e.id} expense={e} detail={mode ? detail : null} gymFmt={gymFmt} menuItems={menuFor(e)}
                expanded={mode !== null}
                // The form is closed by its own Cancel, never by a click on the card.
                onToggle={() => { if (mode === null) openExpense(e.id, 'read'); else if (mode !== 'edit') close(); }}
                onRetry={() => { loadDetail(e.id); }}
                openSections={openSections}
                onToggleSection={(section) => {
                  // Closing a section closes the form that was open in it.
                  if (openSections[section] && mode === (section === 'payments' ? 'pay' : 'document')) backToRead(e.id);
                  setOpenSections((s) => ({ ...s, [section]: !s[section] }));
                }}
                form={mode === 'edit' && detail && detail !== 'error' ? (
                  <ExpenseForm
                    idPrefix={`expense-${e.id}`} initial={expenseFormFrom(detail)} categories={categories}
                    suppliers={suppliers} supplier={heldSupplier(detail)} saving={saving} error={formError}
                    onSave={(values) => saveEdit(e.id, values)} onCancel={close}
                  />
                ) : null}
                renderPayments={(d) => (
                  <ExpensePayments
                    expense={d} gymFmt={gymFmt} canWrite={canWrite} write={writeExpense}
                    adding={mode === 'pay'} onAddingDone={() => backToRead(e.id)}
                  />
                )}
                renderDocuments={(d) => (
                  <ExpenseDocuments
                    expense={d} gymFmt={gymFmt} canWrite={canWrite} write={writeExpense} upload={uploadDocument}
                    adding={mode === 'document'} onAddingDone={() => backToRead(e.id)}
                  />
                )}
              />
            );
          })}
        </>
      )}

      {!loadFailed && !loading && total > 0 && (
        <div style={{ ...cardMutedTextStyle, display: 'flex', alignItems: 'center', gap: 12, marginTop: 16 }}>
          <button type="button" style={secondaryBtnSmall} disabled={offset === 0} onClick={() => { close(); load(Math.max(0, offset - PAGE_SIZE)); }}>
            ← {t('previous')}
          </button>
          <span>{offset + 1}–{pageEnd} / {total}</span>
          <button type="button" style={secondaryBtnSmall} disabled={pageEnd >= total} onClick={() => { close(); load(offset + PAGE_SIZE); }}>
            {t('next')} →
          </button>
        </div>
      )}

      <ConfirmDialog
        open={asking !== null} busy={saving}
        message={asking ? t(`confirm_${asking.action}` as any, { name: asking.expense.name }) : ''}
        confirmLabel={t(asking?.action === 'cancel' ? 'cancel_expense' : 'delete')} cancelLabel={t('back')}
        onConfirm={answerAsking} onCancel={() => setAsking(null)}
      />

      {auditOf && (
        <CrudModal
          open hideSave title={auditOf.name} cancelLabel={t('close')} saveLabel=""
          onCancel={() => setAuditOf(null)} onSave={() => setAuditOf(null)}
          extraFooter={<ViewAuditLogButton entityType="expense" entityId={auditOf.id} onNavigate={() => setAuditOf(null)} />}
        >
          <CardDetailRow label="ID" value={auditOf.id} />
          <CardDetailRow label={t('created_at')} value={formatGymDateTime(auditOf.created_at, gymFmt)} />
          <CardDetailRow label={t('created_by')} value={auditOf.created_by ?? '—'} />
          <CardDetailRow label={t('modified_at')} value={auditOf.modified_at ? formatGymDateTime(auditOf.modified_at, gymFmt) : '—'} />
          <CardDetailRow label={t('modified_by')} value={auditOf.modified_by ?? '—'} />
        </CrudModal>
      )}
    </div>
  );
}
