/**
 * #4833 stage 4 — a recurring expense's template: its schedule, and its figures as SQL over
 * `recurring_expenses r`.
 *
 * Every occurrence is counted from the start date, never from the one before it, so a template
 * that starts on the 31st falls on the last day of a short month and goes back to the 31st.
 * (`advanceBillingDate()` steps from the previous date and overflows; it is the billing run's own
 * rule and is not used here.) Dates are `YYYY-MM-DD` text throughout.
 *
 * A template is not an expense: `base`, `tax` and `total` are what one occurrence would cost, and
 * `total_paid` is what the expenses generated from it have been paid.
 */
import { likeContains } from './billingEventListFilters';
import type { ListSortSpec } from './listSort';

/** Mirrored by `chk_recurring_expenses_status` and `chk_recurring_expenses_frequency` (migration 608). */
export const RECURRING_EXPENSE_STATUSES = ['active', 'inactive'] as const;
export const RECURRING_EXPENSE_FREQUENCIES = ['weekly', 'monthly', 'yearly'] as const;
export type RecurringExpenseFrequency = (typeof RECURRING_EXPENSE_FREQUENCIES)[number];
export const RECURRING_EXPENSE_MAX_INTERVAL = 99;
/** The years a template's dates may be in, so that no step leaves what a DATE holds. */
export const RECURRING_EXPENSE_MIN_DATE = '2000-01-01';
export const RECURRING_EXPENSE_MAX_DATE = '2199-12-31';

export interface RecurringSchedule {
  start_date: string;
  frequency: RecurringExpenseFrequency;
  /** Every how many weeks, months or years. */
  interval_count: number;
}

const DAY_MS = 86_400_000;
const utc = (date: string) => new Date(`${date}T00:00:00Z`);
const iso = (d: Date) => d.toISOString().slice(0, 10);

/** The `n`-th occurrence; the 0th is the start date. */
export function occurrenceAt(s: RecurringSchedule, n: number): string {
  const start = utc(s.start_date);
  const steps = n * s.interval_count;
  if (s.frequency === 'weekly') return iso(new Date(start.getTime() + steps * 7 * DAY_MS));
  const months = start.getUTCMonth() + steps * (s.frequency === 'yearly' ? 12 : 1);
  const lastDay = new Date(Date.UTC(start.getUTCFullYear(), months + 1, 0)).getUTCDate();
  return iso(new Date(Date.UTC(start.getUTCFullYear(), months, Math.min(start.getUTCDate(), lastDay))));
}

/** The first occurrence on `date` or after it. */
export function occurrenceFrom(s: RecurringSchedule, date: string): string {
  if (date <= s.start_date) return s.start_date;
  const start = utc(s.start_date);
  const to = utc(date);
  const elapsed = s.frequency === 'weekly'
    ? Math.floor((to.getTime() - start.getTime()) / (7 * DAY_MS))
    : ((to.getUTCFullYear() - start.getUTCFullYear()) * 12 + to.getUTCMonth() - start.getUTCMonth()) / (s.frequency === 'yearly' ? 12 : 1);
  // Never past the answer, and at most two steps short of it.
  let n = Math.max(0, Math.floor(elapsed / s.interval_count));
  while (occurrenceAt(s, n) < date) n++;
  return occurrenceAt(s, n);
}

export const isOccurrence = (s: RecurringSchedule, date: string): boolean => occurrenceFrom(s, date) === date;

export function occurrenceAfter(s: RecurringSchedule, date: string): string {
  return occurrenceFrom(s, iso(new Date(utc(date).getTime() + DAY_MS)));
}

/** How many days back the daily job still generates an occurrence it missed (#4886). */
export const RECURRING_EXPENSE_CATCH_UP_DAYS = 7;
/** The oldest occurrence the daily job generates on `today`. */
export const catchUpFrom = (today: string): string => addDays(today, -RECURRING_EXPENSE_CATCH_UP_DAYS);

/** The schedule has run past its end: nothing is left to generate. */
export const recurringExpenseIsFinished = (r: { next_occurrence_date: string; end_date: string | null }): boolean =>
  r.end_date !== null && r.next_occurrence_date > r.end_date;

export function addDays(date: string, days: number): string {
  return iso(new Date(utc(date).getTime() + days * DAY_MS));
}

/** Takes the gym id twice, before the parameters of the WHERE clause. */
export const RECURRING_EXPENSE_FROM_SQL = `FROM recurring_expenses r
  LEFT JOIN (SELECT recurring_expense_id, SUM(base_amount) AS base, SUM(tax_amount) AS tax,
                    SUM(deductible_tax_amount) AS deductible_tax
               FROM recurring_expense_lines WHERE gym_id = ? AND deleted_at IS NULL
              GROUP BY recurring_expense_id) l ON l.recurring_expense_id = r.id
  LEFT JOIN (SELECT e.recurring_expense_id, SUM(ep.amount) AS paid
               FROM expense_payments ep JOIN expenses e ON e.id = ep.expense_id AND e.gym_id = ep.gym_id
              WHERE ep.gym_id = ? AND ep.deleted_at IS NULL AND e.deleted_at IS NULL AND e.recurring_expense_id IS NOT NULL
              GROUP BY e.recurring_expense_id) p ON p.recurring_expense_id = r.id
  LEFT JOIN suppliers s ON s.id = r.supplier_id AND s.gym_id = r.gym_id`;

const TOTAL_SQL = '(COALESCE(l.base, 0) + COALESCE(l.tax, 0))';
/** As `recurringExpenseIsFinished()`. */
const FINISHED_SQL = '(r.end_date IS NOT NULL AND r.next_occurrence_date > r.end_date)';

export const RECURRING_EXPENSE_COLUMNS_SQL = `r.id, r.number, r.name, r.status, r.supplier_id, s.name AS supplier_name,
  r.frequency, r.interval_count, DATE_FORMAT(r.start_date, '%Y-%m-%d') AS start_date,
  DATE_FORMAT(r.next_occurrence_date, '%Y-%m-%d') AS next_occurrence_date, DATE_FORMAT(r.end_date, '%Y-%m-%d') AS end_date,
  ${FINISHED_SQL} AS finished, r.payment_method, r.payment_terms_days,
  COALESCE(l.base, 0.00) AS base_amount, COALESCE(l.tax, 0.00) AS tax_amount,
  COALESCE(l.deductible_tax, 0.00) AS deductible_tax_amount, ${TOTAL_SQL} AS total_amount,
  COALESCE(p.paid, 0.00) AS total_paid`;

export const RECURRING_EXPENSE_SORT: ListSortSpec<'name' | 'total'> = {
  columns: { name: 'r.name', total: TOTAL_SQL },
  defaultKey: 'name',
  tiebreaker: 'r.id',
};

export interface RecurringExpenseListFilter {
  /** Part of the number or of the name. */
  q?: string;
  status?: string;
  /** Templates with at least one line in this category. */
  category_id?: number;
}

export function recurringExpenseListFilterSql(f: RecurringExpenseListFilter): { clauses: string[]; params: unknown[] } {
  const clauses: string[] = [];
  const params: unknown[] = [];
  if (f.q) {
    clauses.push('(r.number LIKE ? OR r.name LIKE ?)');
    params.push(likeContains(f.q), likeContains(f.q));
  }
  if (f.status) { clauses.push('r.status = ?'); params.push(f.status); }
  if (f.category_id) {
    clauses.push(`EXISTS (SELECT 1 FROM recurring_expense_lines cl WHERE cl.gym_id = r.gym_id
                           AND cl.recurring_expense_id = r.id AND cl.category_id = ? AND cl.deleted_at IS NULL)`);
    params.push(f.category_id);
  }
  return { clauses, params };
}
