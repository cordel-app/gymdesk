/**
 * #4833 stage 4 — a recurring expense as `/recurring-expenses` answers it, its form and its list's
 * filters. The API works out every amount and every date of the schedule; nothing is computed here.
 */
import { appendListSortParams, type ListSort } from '@/lib/listSort';
import {
  emptyExpenseLine, expenseLineForms, expenseLinesPayload, expenseLinesProblem,
  type ExpenseDocument, type ExpenseLine, type ExpenseLineForm, type ExpensePayment,
} from '../expenseModel';

export const RECURRING_STATUS_VALUES = ['active', 'inactive'] as const;
export type RecurringStatus = (typeof RECURRING_STATUS_VALUES)[number];
/** As the API's `RECURRING_EXPENSE_FREQUENCIES`. */
export const RECURRING_FREQUENCY_VALUES = ['weekly', 'monthly', 'yearly'] as const;
export type RecurringFrequency = (typeof RECURRING_FREQUENCY_VALUES)[number];
/** Each one's name on screen is the shared label of its unit (`lib/billingFrequency.ts`). */
export const RECURRING_FREQUENCY_UNIT = { weekly: 'week', monthly: 'month', yearly: 'year' } as const;
export const RECURRING_MAX_INTERVAL = 99;
export const RECURRING_MAX_TERMS = 365;

/** The amounts are what one occurrence costs; `total_paid` is what the generated expenses have been paid. */
export interface RecurringExpenseRow {
  id: number;
  number: string | null;
  name: string;
  status: RecurringStatus;
  supplier_id: number | null;
  supplier_name: string | null;
  frequency: RecurringFrequency;
  interval_count: number;
  start_date: string;
  next_occurrence_date: string;
  end_date: string | null;
  /** The next occurrence is past the end date: nothing is left to generate. */
  finished: boolean;
  payment_terms_days: number | null;
  due_date: string | null;
  base_amount: string;
  tax_amount: string;
  deductible_tax_amount: string;
  total_amount: string;
  total_paid: string;
  categories: string[];
}

/** Of an expense generated from the template, which it names. */
interface OfGenerated { expense_id: number; occurrence_date: string }
export type GeneratedPayment = ExpensePayment & OfGenerated;
export type GeneratedDocument = ExpenseDocument & OfGenerated;

export interface RecurringExpenseDetail extends RecurringExpenseRow {
  notes: string | null;
  lines: ExpenseLine[];
  payments: GeneratedPayment[];
  documents: GeneratedDocument[];
  created_at: string;
  created_by: string | null;
  modified_at: string | null;
  modified_by: string | null;
}

export const canGenerate = (r: RecurringExpenseRow) => r.status === 'active' && !r.finished;

// ─── The form ────────────────────────────────────────────────────────────────

export interface RecurringFormValues {
  number: string;
  name: string;
  supplier_id: string;
  frequency: string;
  interval_count: string;
  start_date: string;
  next_occurrence_date: string;
  end_date: string;
  payment_terms_days: string;
  notes: string;
  lines: ExpenseLineForm[];
}

export const emptyRecurringForm = (): RecurringFormValues => ({
  number: '', name: '', supplier_id: '', frequency: 'monthly', interval_count: '1', start_date: '', next_occurrence_date: '', end_date: '',
  payment_terms_days: '', notes: '', lines: [emptyExpenseLine('new-0')],
});

export const recurringFormFrom = (r: RecurringExpenseDetail): RecurringFormValues => ({
  number: r.number ?? '',
  name: r.name,
  supplier_id: r.supplier_id === null ? '' : String(r.supplier_id),
  frequency: r.frequency,
  interval_count: String(r.interval_count),
  start_date: r.start_date,
  next_occurrence_date: r.next_occurrence_date,
  end_date: r.end_date ?? '',
  payment_terms_days: r.payment_terms_days === null ? '' : String(r.payment_terms_days),
  notes: r.notes ?? '',
  lines: expenseLineForms(r.lines),
});

/** A change of the schedule empties the next occurrence, which belonged to the old one: the API then works it out. */
export function patchSchedule(f: RecurringFormValues, patch: Partial<Pick<RecurringFormValues, 'frequency' | 'interval_count' | 'start_date'>>): RecurringFormValues {
  return { ...f, ...patch, next_occurrence_date: '' };
}

const wholeBetween = (value: string, min: number, max: number) => /^\d+$/.test(value) && Number(value) >= min && Number(value) <= max;

export type FormProblem = { page: 'expenses_page' | 'recurring_expenses_page'; key: string };

/** The first thing missing or wrong, or null when the form can be sent. */
export function recurringFormProblem(f: RecurringFormValues): FormProblem | null {
  if (!f.name.trim()) return { page: 'expenses_page', key: 'error_name' };
  if (!wholeBetween(f.interval_count, 1, RECURRING_MAX_INTERVAL)) return { page: 'recurring_expenses_page', key: 'error_interval' };
  if (!f.start_date) return { page: 'recurring_expenses_page', key: 'error_start_date' };
  if (f.end_date && f.end_date < f.start_date) return { page: 'recurring_expenses_page', key: 'refused_recurring_expense_end_before_start' };
  if (f.payment_terms_days && !wholeBetween(f.payment_terms_days, 0, RECURRING_MAX_TERMS)) return { page: 'recurring_expenses_page', key: 'error_terms' };
  const line = expenseLinesProblem(f.lines);
  return line ? { page: 'expenses_page', key: line } : null;
}

export const recurringPayload = (f: RecurringFormValues) => ({
  number: f.number.trim() || null,
  name: f.name.trim(),
  supplier_id: f.supplier_id ? Number(f.supplier_id) : null,
  frequency: f.frequency,
  interval_count: Number(f.interval_count),
  start_date: f.start_date,
  next_occurrence_date: f.next_occurrence_date || null,
  end_date: f.end_date || null,
  payment_terms_days: f.payment_terms_days ? Number(f.payment_terms_days) : null,
  notes: f.notes.trim() || null,
  lines: expenseLinesPayload(f.lines),
});

// ─── The list ────────────────────────────────────────────────────────────────

export interface RecurringFilters { q: string; status: string; categoryId: string }
export const EMPTY_RECURRING_FILTERS: RecurringFilters = { q: '', status: '', categoryId: '' };

interface ParamReader { get(name: string): string | null }

export function recurringFiltersFromUrl(p: ParamReader): RecurringFilters {
  const status = p.get('status') ?? '';
  const category = p.get('category_id') ?? '';
  return {
    q: p.get('q') ?? '',
    status: (RECURRING_STATUS_VALUES as readonly string[]).includes(status) ? status : '',
    categoryId: /^[1-9]\d*$/.test(category) ? category : '',
  };
}

/** The page's URL and `GET /recurring-expenses` use the same names. */
export function recurringFilterParams(f: RecurringFilters): URLSearchParams {
  const p = new URLSearchParams();
  if (f.q.trim()) p.set('q', f.q.trim());
  if (f.status) p.set('status', f.status);
  if (f.categoryId) p.set('category_id', f.categoryId);
  return p;
}

/** The columns the API sorts by (`RECURRING_EXPENSE_SORT`), and its default: what comes next first. */
export const RECURRING_SORT_KEYS = ['next_occurrence_date', 'name', 'total'] as const;
export type RecurringSort = ListSort<(typeof RECURRING_SORT_KEYS)[number]>;
export const DEFAULT_RECURRING_SORT: RecurringSort = { key: 'next_occurrence_date', direction: 'asc' };

export function recurringSortFromUrl(p: ParamReader): RecurringSort {
  const key = RECURRING_SORT_KEYS.find((k) => k === p.get('sort'));
  return key ? { key, direction: p.get('order') === 'desc' ? 'desc' : 'asc' } : DEFAULT_RECURRING_SORT;
}

/** The default sort writes nothing, so a plain open keeps a clean URL. */
export function recurringUrl(f: RecurringFilters, sort: RecurringSort): string {
  const p = recurringFilterParams(f);
  if (sort.key !== DEFAULT_RECURRING_SORT.key || sort.direction !== DEFAULT_RECURRING_SORT.direction) appendListSortParams(p, sort);
  return p.toString() ? `?${p}` : '';
}

// ─── Refusals ────────────────────────────────────────────────────────────────

const REFUSAL_CODES = [
  'recurring_expense_end_before_start', 'recurring_expense_off_schedule', 'recurring_expense_inactive', 'recurring_expense_finished',
  'recurring_expense_moved', 'recurring_expense_already_generated',
];

/** The locale key (`recurring_expenses_page.*`) of a refusal the API names by code; null for any other error. */
export function recurringRefusalKey(err: unknown): string | null {
  const code = (err as { body?: { code?: unknown } } | null)?.body?.code;
  return typeof code === 'string' && REFUSAL_CODES.includes(code) ? `refused_${code}` : null;
}
