'use client';

/**
 * #4833 stage 4 — Finance → Expenses → Expenses → **Recurring Expenses**: the templates of the
 * expenses that repeat (`GET /recurring-expenses`). The API creates each expense as a
 * draft when its day comes (#4886); `⋮ → Generate expense` asks first, and creates the next one earlier.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { CardDetailRow } from '@/components/CardDetailRow';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import type { ContextMenuItem } from '@/components/ContextMenu';
import { CrudModal } from '@/components/CrudModal';
import { FilterBar, FilterField, filterButtonStyle, filterControlStyle } from '@/components/FilterBar';
import { NavPageTabs } from '@/components/NavPageTabs';
import { SortableHeaderLabel } from '@/components/SortableHeader';
import { StatusFilter } from '@/components/StatusFilter';
import { useToast } from '@/components/Toast';
import { ViewAuditLogButton } from '@/components/ViewAuditLogButton';
import { cardMutedTextStyle, formErrorStyle, innerCardStyle, secondaryBtnSmall } from '@/components/formChrome';
import { primaryBtnStyle, readOnlyStyle } from '@/components/ui';
import { useGym } from '@/context/GymContext';
import { apiErrorMessage, useApiClient } from '@/lib/apiClient';
import { formatGymDateOnly, formatGymDateTime } from '@/lib/gymFormat';
import { appendListSortParams, nextSort } from '@/lib/listSort';
import { useGymFormatSettings } from '@/lib/useGymFormatSettings';
import { useModuleAccess } from '@/lib/useModuleAccess';
import { heldSupplier, type ExpenseCategory, type ExpenseSupplier } from '../expenseModel';
import { RecurringExpenseCard } from './RecurringExpenseCard';
import { RecurringExpenseForm } from './RecurringExpenseForm';
import {
  EMPTY_RECURRING_FILTERS, RECURRING_SORT_KEYS, RECURRING_STATUS_VALUES, canGenerate, emptyRecurringForm, recurringFilterParams,
  recurringFiltersFromUrl, recurringFormFrom, recurringPayload, recurringRefusalKey, recurringSortFromUrl, recurringUrl,
  type RecurringExpenseDetail, type RecurringExpenseRow, type RecurringFilters, type RecurringFormValues, type RecurringSort,
} from './recurringExpenseModel';

interface PageResult { items: RecurringExpenseRow[]; total: number; limit: number; offset: number }
interface Asking { recurring: RecurringExpenseRow; action: 'generate' | 'delete' }

const PAGE_SIZE = 50;

export default function RecurringExpensesPage() {
  const t = useTranslations('expenses_page');
  const tr = useTranslations('recurring_expenses_page');
  const locale = useLocale();
  const router = useRouter();
  const searchParams = useSearchParams();
  const { apiFetch } = useApiClient();
  const { activeGymId, loading: gymLoading } = useGym();
  const { canWrite, readOnlyTitle } = useModuleAccess('FINANCIALS', 'finance.expenses.expenses.recurring');
  const { toast } = useToast();
  const gymFmt = useGymFormatSettings();

  const [filters, setFilters] = useState<RecurringFilters>(() => recurringFiltersFromUrl(searchParams));
  const [sort, setSort] = useState<RecurringSort>(() => recurringSortFromUrl(searchParams));
  // The search is committed after a pause.
  const [search, setSearch] = useState(filters.q);
  const [items, setItems] = useState<RecurringExpenseRow[]>([]);
  const [total, setTotal] = useState(0);
  const [offset, setOffset] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [categories, setCategories] = useState<ExpenseCategory[]>([]);
  const [suppliers, setSuppliers] = useState<ExpenseSupplier[]>([]);

  const [adding, setAdding] = useState(false);
  const [open, setOpen] = useState<{ id: number; editing: boolean } | null>(null);
  const [detail, setDetail] = useState<RecurringExpenseDetail | 'error' | null>(null);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [asking, setAsking] = useState<Asking | null>(null);
  const [auditOf, setAuditOf] = useState<RecurringExpenseDetail | null>(null);
  const latestList = useRef(0);
  const latestDetail = useRef(0);

  // ─── Filters and reads ─────────────────────────────────────────────────────

  function choose(nextFilters: RecurringFilters, by: RecurringSort) {
    setFilters(nextFilters);
    setSort(by);
    router.replace(`/${locale}/finance/expenses/recurring${recurringUrl(nextFilters, by)}`, { scroll: false });
  }
  const patchFilters = (patch: Partial<RecurringFilters>) => choose({ ...filters, ...patch }, sort);

  useEffect(() => {
    if (search === filters.q) return;
    const timer = setTimeout(() => patchFilters({ q: search }), 400);
    return () => clearTimeout(timer);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search]);

  const load = useCallback(async (off: number) => {
    if (!activeGymId) return;
    const request = ++latestList.current;
    setLoading(true);
    setLoadFailed(false);
    try {
      const p = recurringFilterParams(filters);
      p.set('limit', String(PAGE_SIZE));
      p.set('offset', String(off));
      appendListSortParams(p, sort);
      const data = await apiFetch<PageResult>(`/recurring-expenses?${p}`);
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

  useEffect(() => {
    if (gymLoading) return;
    close();
    load(0);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gymLoading, load]);

  useEffect(() => {
    if (gymLoading || !activeGymId) return;
    Promise.all([apiFetch<ExpenseCategory[]>('/expense-categories'), apiFetch<{ suppliers: ExpenseSupplier[] }>('/expenses/options')])
      .then(([list, options]) => { setCategories(list); setSuppliers(options.suppliers); })
      .catch((err) => toast(apiErrorMessage(err) ?? t('error_generic')));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gymLoading, activeGymId]);

  async function loadDetail(id: number) {
    const request = ++latestDetail.current;
    setDetail(null);
    try {
      const data = await apiFetch<RecurringExpenseDetail>(`/recurring-expenses/${id}`);
      if (request === latestDetail.current) setDetail(data);
    } catch {
      if (request === latestDetail.current) setDetail('error');
    }
  }

  function close() {
    latestDetail.current++;
    setOpen(null);
    setDetail(null);
    setFormError(null);
  }
  function openRecurring(id: number, editing: boolean) {
    setAdding(false);
    setFormError(null);
    setOpen({ id, editing });
    loadDetail(id);
  }

  // ─── Writes ────────────────────────────────────────────────────────────────

  const messageOf = (err: unknown): string => {
    const key = recurringRefusalKey(err);
    return key ? tr(key as any) : apiErrorMessage(err) ?? t('error_generic');
  };

  function showSaved(saved: RecurringExpenseDetail) {
    setItems((rows) => rows.map((r) => (r.id === saved.id ? saved : r)));
    // Another one may have been opened while this one was being saved.
    setDetail((d) => (d && d !== 'error' && d.id === saved.id ? saved : d));
  }

  const put = async (id: number, body: object) =>
    showSaved(await apiFetch<RecurringExpenseDetail>(`/recurring-expenses/${id}`, { method: 'PUT', body: JSON.stringify(body) }));

  async function save(id: number | null, values: RecurringFormValues) {
    setSaving(true);
    setFormError(null);
    try {
      if (id === null) {
        await apiFetch('/recurring-expenses', { method: 'POST', body: JSON.stringify(recurringPayload(values)) });
        setAdding(false);
        toast(tr('created'), 'success');
        load(0);
      } else {
        await put(id, recurringPayload(values));
        setOpen((o) => (o?.id === id ? { id, editing: false } : o));
      }
    } catch (err) {
      setFormError(messageOf(err));
    } finally {
      setSaving(false);
    }
  }

  async function toggleStatus(r: RecurringExpenseRow) {
    try {
      await put(r.id, { status: r.status === 'active' ? 'inactive' : 'active' });
    } catch (err) {
      toast(messageOf(err));
    }
  }

  async function answerAsking() {
    if (!asking) return;
    const { recurring, action } = asking;
    setSaving(true);
    try {
      if (action === 'generate') {
        const date = recurring.next_occurrence_date;
        const done = await apiFetch<{ recurring_expense: RecurringExpenseDetail }>(
          `/recurring-expenses/${recurring.id}/generate`, { method: 'POST', body: JSON.stringify({ occurrence_date: date }) });
        showSaved(done.recurring_expense);
        toast(tr('generated', { date: formatGymDateOnly(date, gymFmt) }), 'success');
      } else {
        await apiFetch(`/recurring-expenses/${recurring.id}`, { method: 'DELETE' });
        if (open?.id === recurring.id) close();
        // Deleting the last one of a page goes back to the one before it.
        load(items.length === 1 ? Math.max(0, offset - PAGE_SIZE) : offset);
      }
    } catch (err) {
      toast(messageOf(err));
      // What was on screen is no longer what comes next.
      if (recurringRefusalKey(err) === 'refused_recurring_expense_moved') { close(); load(offset); }
    } finally {
      setSaving(false);
      setAsking(null);
    }
  }

  async function showDetails(id: number) {
    try {
      setAuditOf(await apiFetch<RecurringExpenseDetail>(`/recurring-expenses/${id}`));
    } catch (err) {
      toast(messageOf(err));
    }
  }

  // ─── Rendering ─────────────────────────────────────────────────────────────

  function menuFor(r: RecurringExpenseRow): ContextMenuItem[] {
    const gate = { disabled: !canWrite, title: readOnlyTitle };
    /** Refused by the API too, so the item says why. */
    const generation = canGenerate(r) ? gate : {
      disabled: true, title: readOnlyTitle ?? tr(r.finished ? 'refused_recurring_expense_finished' : 'refused_recurring_expense_inactive'),
    };
    // Generating while its form is open would leave the form with the date already used.
    const editing = open?.id === r.id && open.editing;
    return [
      { kind: 'edit' as const, label: t('edit'), onClick: () => openRecurring(r.id, true), ...gate },
      ...(editing ? [] : [
        { label: tr('generate'), onClick: () => setAsking({ recurring: r, action: 'generate' }), ...generation },
        { label: t(r.status === 'active' ? 'deactivate' : 'activate'), onClick: () => { toggleStatus(r); }, ...gate },
      ]),
      { kind: 'delete' as const, label: t('delete'), onClick: () => setAsking({ recurring: r, action: 'delete' }), danger: true, ...gate },
      { kind: 'details' as const, label: t('details'), onClick: () => { showDetails(r.id); } },
    ];
  }

  const pageEnd = Math.min(offset + PAGE_SIZE, total);
  const filtered = recurringFilterParams(filters).toString() !== '';

  return (
    <div>
      <NavPageTabs page="expenses" active="recurring_expenses" />
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 10, marginBottom: 8 }}>
        <h1 style={{ margin: 0 }}>{tr('title')}</h1>
        <button
          type="button" disabled={!canWrite} title={readOnlyTitle} style={readOnlyStyle(primaryBtnStyle(), !canWrite)}
          onClick={() => { close(); setAdding(true); }}
        >
          {tr('add')}
        </button>
      </div>
      <p style={{ ...cardMutedTextStyle, margin: '0 0 16px' }}>{tr('intro')}</p>

      {adding && (
        <div style={{ ...innerCardStyle, padding: 16, marginBottom: 16 }}>
          <RecurringExpenseForm
            idPrefix="recurring-new" initial={emptyRecurringForm()} categories={categories} suppliers={suppliers} saving={saving} error={formError}
            onSave={(values) => save(null, values)} onCancel={() => { setAdding(false); setFormError(null); }}
          />
        </div>
      )}

      <FilterBar>
        <FilterField label={t('filter_search')} htmlFor="rec-filter-q">
          <input
            id="rec-filter-q" type="search" maxLength={100} value={search} placeholder={t('filter_search_placeholder')}
            onChange={(e) => setSearch(e.target.value)} style={{ ...filterControlStyle, width: 190 }}
          />
        </FilterField>
        <FilterField label={t('status')} htmlFor="rec-filter-status">
          <StatusFilter
            id="rec-filter-status" value={filters.status} onChange={(status) => patchFilters({ status })} style={filterControlStyle}
            options={RECURRING_STATUS_VALUES.map((v) => ({ value: v, label: tr(`status_${v}` as any) }))} allLabel={tr('all_statuses')}
          />
        </FilterField>
        <FilterField label={t('col_category')} htmlFor="rec-filter-category">
          <StatusFilter
            id="rec-filter-category" value={filters.categoryId} onChange={(categoryId) => patchFilters({ categoryId })} style={filterControlStyle}
            options={categories.map((c) => ({ value: String(c.id), label: c.name }))} allLabel={t('all_categories')}
          />
        </FilterField>
        {filtered && (
          <button type="button" style={filterButtonStyle} onClick={() => { setSearch(''); choose(EMPTY_RECURRING_FILTERS, sort); }}>
            {t('filter_clear')}
          </button>
        )}
      </FilterBar>

      {loadFailed ? (
        <div>
          <div role="alert" style={{ ...formErrorStyle, margin: '0 0 10px' }}>{tr('load_error')}</div>
          <button type="button" style={secondaryBtnSmall} onClick={() => load(offset)}>{t('retry')}</button>
        </div>
      ) : loading ? (
        <p style={cardMutedTextStyle}>{t('loading')}</p>
      ) : items.length === 0 ? (
        <p style={cardMutedTextStyle}>{tr(filtered ? 'empty_filtered' : 'empty')}</p>
      ) : (
        <>
          <div style={{ ...cardMutedTextStyle, display: 'flex', flexWrap: 'wrap', gap: 16, marginBottom: 10 }}>
            <span>{t('sort_by')}</span>
            {RECURRING_SORT_KEYS.map((key) => (
              <SortableHeaderLabel
                key={key} label={t(`sort_${key}`)} sortKey={key} sort={sort}
                onSort={(k) => choose(filters, nextSort(sort, k))}
              />
            ))}
          </div>
          {items.map((r) => {
            const mine = open?.id === r.id ? open : null;
            return (
              <RecurringExpenseCard
                key={r.id} recurring={r} detail={mine ? detail : null} gymFmt={gymFmt} menuItems={menuFor(r)} expanded={mine !== null}
                // The form is closed by its own Cancel, never by a click on the card.
                onToggle={() => { if (!mine) openRecurring(r.id, false); else if (!mine.editing) close(); }}
                onRetry={() => { loadDetail(r.id); }}
                form={mine?.editing && detail && detail !== 'error' ? (
                  <RecurringExpenseForm
                    idPrefix={`recurring-${r.id}`} initial={recurringFormFrom(detail)} categories={categories} suppliers={suppliers}
                    supplier={heldSupplier(detail)} saving={saving} error={formError}
                    onSave={(values) => save(r.id, values)} onCancel={close}
                  />
                ) : null}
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
        open={asking !== null} busy={saving} tone={asking?.action === 'generate' ? 'primary' : 'destructive'}
        message={asking ? tr(`confirm_${asking.action}` as any, {
          name: asking.recurring.name, date: formatGymDateOnly(asking.recurring.next_occurrence_date, gymFmt),
        }) : ''}
        confirmLabel={asking?.action === 'generate' ? tr('generate') : t('delete')} cancelLabel={t('back')}
        onConfirm={answerAsking} onCancel={() => setAsking(null)}
      />

      {auditOf && (
        <CrudModal
          open hideSave title={auditOf.name} cancelLabel={t('close')} saveLabel=""
          onCancel={() => setAuditOf(null)} onSave={() => setAuditOf(null)}
          extraFooter={<ViewAuditLogButton entityType="recurring_expense" entityId={auditOf.id} onNavigate={() => setAuditOf(null)} />}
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
