/**
 * #4833 stage 2 — Finance → Expenses → Expenses' filters and sort, kept in the page's URL and sent
 * to `GET /expenses`, which does all the narrowing and ordering (`api/src/domain/expenseList.ts`).
 * This module filters nothing.
 */
import { appendListSortParams, type ListSort } from '@/lib/listSort';

/** An expense's own status, as the API's `EXPENSE_STATUSES`. */
export const EXPENSE_STATUS_VALUES = ['draft', 'confirmed', 'cancelled'] as const;
export type ExpenseStatus = (typeof EXPENSE_STATUS_VALUES)[number];

/** How much of it is paid, as the API's `EXPENSE_PAYMENT_STATUSES`. */
export const EXPENSE_PAYMENT_STATUS_VALUES = ['unpaid', 'partially_paid', 'paid'] as const;
export type ExpensePaymentStatus = (typeof EXPENSE_PAYMENT_STATUS_VALUES)[number];

export interface ExpenseFilters {
  q: string;
  status: string[];
  paymentStatus: string[];
  /** An expense category's id, or '' for all of them. */
  categoryId: string;
  from: string;
  to: string;
}

export const EMPTY_EXPENSE_FILTERS: ExpenseFilters = {
  q: '', status: [], paymentStatus: [], categoryId: '', from: '', to: '',
};

interface ParamReader { get(name: string): string | null }

/** The values of a comma-separated parameter the API knows (it answers 400 to any other). */
function known(raw: string | null, values: readonly string[]): string[] {
  return (raw ?? '').split(',').filter((v) => values.includes(v));
}

const matching = (raw: string | null, pattern: RegExp): string => (raw && pattern.test(raw) ? raw : '');
const DAY = /^\d{4}-\d{2}-\d{2}$/;

export function expenseFiltersFromUrl(p: ParamReader): ExpenseFilters {
  return {
    q: p.get('q') ?? '',
    status: known(p.get('status'), EXPENSE_STATUS_VALUES),
    paymentStatus: known(p.get('payment_status'), EXPENSE_PAYMENT_STATUS_VALUES),
    categoryId: matching(p.get('category_id'), /^[1-9]\d*$/),
    from: matching(p.get('from'), DAY),
    to: matching(p.get('to'), DAY),
  };
}

/** The filters as the page's URL and as `GET /expenses`' query string: both use the same names. */
export function expenseFilterParams(f: ExpenseFilters): URLSearchParams {
  const p = new URLSearchParams();
  if (f.q.trim()) p.set('q', f.q.trim());
  if (f.status.length > 0) p.set('status', f.status.join(','));
  if (f.paymentStatus.length > 0) p.set('payment_status', f.paymentStatus.join(','));
  if (f.categoryId) p.set('category_id', f.categoryId);
  if (f.from) p.set('from', f.from);
  if (f.to) p.set('to', f.to);
  return p;
}

export const hasExpenseFilter = (f: ExpenseFilters): boolean => expenseFilterParams(f).toString() !== '';

/** The columns `GET /expenses` sorts by (`EXPENSE_SORT`). */
export const EXPENSE_SORT_KEYS = ['issue_date', 'due_date', 'name', 'total'] as const;
export type ExpenseSortKey = (typeof EXPENSE_SORT_KEYS)[number];
export type ExpenseSort = ListSort<ExpenseSortKey>;

/** Newest expense first, the API's own default. */
export const DEFAULT_EXPENSE_SORT: ExpenseSort = { key: 'issue_date', direction: 'desc' };

export function expenseSortFromUrl(p: ParamReader): ExpenseSort {
  const key = p.get('sort');
  if (!(EXPENSE_SORT_KEYS as readonly string[]).includes(key ?? '')) return DEFAULT_EXPENSE_SORT;
  return { key: key as ExpenseSortKey, direction: p.get('order') === 'desc' ? 'desc' : 'asc' };
}

/** The default sort writes nothing, so a plain open keeps a clean URL. */
export function appendExpenseSortToUrl(p: URLSearchParams, sort: ExpenseSort): void {
  if (sort.key === DEFAULT_EXPENSE_SORT.key && sort.direction === DEFAULT_EXPENSE_SORT.direction) return;
  appendListSortParams(p, sort);
}
