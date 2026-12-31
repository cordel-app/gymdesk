/**
 * #4833 — the figures of an expense and the filters of `GET /expenses`, spelled once as SQL over
 * `expenses e`.
 *
 * Nothing here is stored: the totals are the sums of the expense's live lines and payments, and
 * the payment status follows from them, so they cannot disagree with the rows they describe.
 *
 *  - `paid`: the payments cover the total (an expense of 0 € owes nothing);
 *  - `partially_paid`: some of it is paid;
 *  - `unpaid`: nothing is.
 *
 * `payment_date` is the day it was paid in full: that of its last payment, null until then (#4886).
 */
import { likeContains } from './billingEventListFilters';
import type { ListSortSpec } from './listSort';

export const EXPENSE_STATUSES = ['draft', 'confirmed', 'cancelled'] as const;
export const EXPENSE_PAYMENT_STATUSES = ['unpaid', 'partially_paid', 'paid'] as const;
/**
 * Mirrored by `chk_expense_payments_payment_method` (migration 602) and, for the method of a
 * supplier, a recurring expense and an expense, by the CHECKs of migration 612.
 */
export const EXPENSE_PAYMENT_METHODS = ['bank_transfer', 'direct_debit', 'card', 'cash', 'other'] as const;

/** Takes the gym id twice, before the parameters of the WHERE clause. */
export const EXPENSE_FROM_SQL = `FROM expenses e
  LEFT JOIN (SELECT expense_id, SUM(base_amount) AS base, SUM(tax_amount) AS tax,
                    SUM(deductible_tax_amount) AS deductible_tax
               FROM expense_lines WHERE gym_id = ? AND deleted_at IS NULL GROUP BY expense_id) l ON l.expense_id = e.id
  LEFT JOIN (SELECT expense_id, SUM(amount) AS paid, MAX(payment_date) AS last_payment_date
               FROM expense_payments WHERE gym_id = ? AND deleted_at IS NULL GROUP BY expense_id) p ON p.expense_id = e.id
  LEFT JOIN suppliers s ON s.id = e.supplier_id AND s.gym_id = e.gym_id
  LEFT JOIN recurring_expenses r ON r.id = e.recurring_expense_id AND r.gym_id = e.gym_id`;

const TOTAL_SQL = '(COALESCE(l.base, 0) + COALESCE(l.tax, 0))';
const PAID_SQL = 'COALESCE(p.paid, 0)';

export const EXPENSE_PAYMENT_STATUS_SQL = `CASE
  WHEN ${PAID_SQL} >= ${TOTAL_SQL} THEN 'paid'
  WHEN ${PAID_SQL} > 0 THEN 'partially_paid'
  ELSE 'unpaid' END`;

export const EXPENSE_COLUMNS_SQL = `e.id, e.number, e.name, e.status, e.supplier_id, s.name AS supplier_name,
  e.recurring_expense_id, r.name AS recurring_expense_name,
  DATE_FORMAT(e.issue_date, '%Y-%m-%d') AS issue_date, DATE_FORMAT(e.due_date, '%Y-%m-%d') AS due_date,
  DATE_FORMAT(e.occurrence_date, '%Y-%m-%d') AS occurrence_date, e.payment_method, e.payment_terms_days,
  COALESCE(l.base, 0.00) AS base_amount, COALESCE(l.tax, 0.00) AS tax_amount,
  COALESCE(l.deductible_tax, 0.00) AS deductible_tax_amount, ${TOTAL_SQL} AS total_amount,
  COALESCE(p.paid, 0.00) AS total_paid, ${EXPENSE_PAYMENT_STATUS_SQL} AS payment_status,
  IF(${PAID_SQL} >= ${TOTAL_SQL}, DATE_FORMAT(p.last_payment_date, '%Y-%m-%d'), NULL) AS payment_date`;

export const EXPENSE_SORT: ListSortSpec<'issue_date' | 'due_date' | 'name' | 'total'> = {
  columns: { issue_date: 'e.issue_date', due_date: 'e.due_date', name: 'e.name', total: TOTAL_SQL },
  defaultKey: 'issue_date',
  defaultDirection: 'desc',
  tiebreaker: 'e.id',
};

export interface ExpenseListFilter {
  /** Part of the number or of the name. */
  q?: string;
  status?: readonly string[];
  payment_status?: readonly string[];
  /** Expenses with at least one line in this category. */
  category_id?: number;
  /** Issue date, inclusive. */
  from?: string;
  to?: string;
}

export function expenseListFilterSql(f: ExpenseListFilter): { clauses: string[]; params: unknown[] } {
  const clauses: string[] = [];
  const params: unknown[] = [];
  const anyOf = (sql: string, values: readonly string[] | undefined) => {
    if (!values?.length) return;
    clauses.push(`${sql} IN (${values.map(() => '?').join(', ')})`);
    params.push(...values);
  };
  if (f.q) {
    clauses.push('(e.number LIKE ? OR e.name LIKE ?)');
    params.push(likeContains(f.q), likeContains(f.q));
  }
  anyOf('e.status', f.status);
  anyOf(`(${EXPENSE_PAYMENT_STATUS_SQL})`, f.payment_status);
  if (f.category_id) {
    clauses.push(`EXISTS (SELECT 1 FROM expense_lines cl
                           WHERE cl.gym_id = e.gym_id AND cl.expense_id = e.id AND cl.category_id = ? AND cl.deleted_at IS NULL)`);
    params.push(f.category_id);
  }
  if (f.from) { clauses.push('e.issue_date >= ?'); params.push(f.from); }
  if (f.to) { clauses.push('e.issue_date <= ?'); params.push(f.to); }
  return { clauses, params };
}
