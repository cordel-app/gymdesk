// #4833 stage 2 — Finance → Expenses → Expenses: the filters survive the URL and reach the API under
// its names, the forms send what the API expects, and the section follows its own flag.
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_EXPENSE_SORT, EMPTY_EXPENSE_FILTERS, appendExpenseSortToUrl, expenseFilterParams, expenseFiltersFromUrl,
  expenseSortFromUrl, hasExpenseFilter, type ExpenseFilters,
} from '@/app/[locale]/finance/expenses/expenseFilters';
import {
  categoryOptions, emptyExpenseForm, expenseFormFrom, expenseFormProblem, expensePayload, paymentFormFrom, paymentFormProblem,
  EXPENSE_DOCUMENT_MAX_MB, documentFileProblem, documentUploadPath, paymentPayload, refusalKey, type ExpenseDetail,
} from '@/app/[locale]/finance/expenses/expenseModel';
import { filterNavGroups, navigationGroups } from '@/config/navigationGroups';
import { DEFAULT_GYM_FORMAT, formatGymAmount } from '@/lib/gymFormat';
import en from '../../locales/base/en.json';

const all: ExpenseFilters = {
  q: 'rent', status: ['draft', 'confirmed'], paymentStatus: ['unpaid'], categoryId: '4', from: '2026-01-01', to: '2026-01-31',
};

const saved: ExpenseDetail = {
  id: 7, number: null, name: 'Rent', status: 'confirmed', payment_status: 'unpaid', issue_date: '2026-01-01', due_date: null,
  base_amount: '100.00', tax_amount: '21.00', deductible_tax_amount: '10.50', total_amount: '121.00', total_paid: '0.00',
  categories: ['Rent & Lease'], notes: null, payments: [], documents: [],
  created_at: '2026-01-01T10:00:00Z', created_by: 'Ana', modified_at: null, modified_by: null,
  lines: [{
    id: 9, description: 'Premises', category_id: 4, category_name: 'Rent & Lease', quantity: '100.000', unit_price: '1.2500',
    discount_percent: '20.00', base_amount: '100.00', tax_rate: '21.00', tax_amount: '21.00', deductible_tax_rate: '50.00', deductible_tax_amount: '10.50',
  }],
};

describe('#4833 Expenses filters', () => {
  it('read back from the URL what they wrote, under the API\'s names', () => {
    expect(Object.fromEntries(expenseFilterParams(all))).toEqual({
      q: 'rent', status: 'draft,confirmed', payment_status: 'unpaid', category_id: '4', from: '2026-01-01', to: '2026-01-31',
    });
    expect(expenseFiltersFromUrl(expenseFilterParams(all))).toEqual(all);
    expect(hasExpenseFilter(EMPTY_EXPENSE_FILTERS)).toBe(false);
  });

  it('drop what the API would refuse', () => {
    const f = expenseFiltersFromUrl(new URLSearchParams('status=draft,nope&payment_status=x&category_id=-1&from=yesterday'));
    expect(f).toEqual({ ...EMPTY_EXPENSE_FILTERS, status: ['draft'] });
  });

  it('start newest first with a clean URL', () => {
    const p = new URLSearchParams();
    appendExpenseSortToUrl(p, DEFAULT_EXPENSE_SORT);
    expect(p.toString()).toBe('');
    appendExpenseSortToUrl(p, { key: 'total', direction: 'asc' });
    expect(expenseSortFromUrl(p)).toEqual({ key: 'total', direction: 'asc' });
    expect(expenseSortFromUrl(new URLSearchParams('sort=nope'))).toEqual(DEFAULT_EXPENSE_SORT);
  });
});

describe('#4833 the expense form', () => {
  it('sends back a saved expense unchanged, its lines with their ids', () => {
    expect(expensePayload(expenseFormFrom(saved))).toEqual({
      number: null, name: 'Rent', issue_date: '2026-01-01', due_date: null, notes: null,
      lines: [{
        id: 9, description: 'Premises', category_id: 4, quantity: '100', unit_price: '1.25', discount_percent: '20', tax_rate: '21', deductible_tax_rate: '50',
      }],
    });
  });

  it('never assumes the VAT is deductible: a line with VAT must say how much', () => {
    const form = { ...emptyExpenseForm(), name: 'Rent', issue_date: '2026-01-01' };
    const line = { ...form.lines[0], description: 'Premises', unit_price: '10' };
    expect(expenseFormProblem({ ...form, lines: [line] })).toBe('error_line_fields');
    expect(expenseFormProblem({ ...form, lines: [{ ...line, tax_rate: '21' }] })).toBe('error_deductible');
    expect(expenseFormProblem({ ...form, lines: [{ ...line, tax_rate: '21', deductible_tax_rate: '0' }] })).toBeNull();
    expect(expenseFormProblem({ ...form, lines: [{ ...line, tax_rate: '0' }] })).toBeNull();
    expect(expensePayload({ ...form, lines: [{ ...line, tax_rate: '0' }] }).lines[0]).not.toHaveProperty('deductible_tax_rate');
  });

  it('offers an inactive category only to the line that already has it', () => {
    const list = [{ id: 1, name: 'A', status: 'active' as const }, { id: 2, name: 'B', status: 'inactive' as const }];
    expect(categoryOptions(list, null).map((c) => c.id)).toEqual([1]);
    expect(categoryOptions(list, 2).map((c) => c.id)).toEqual([1, 2]);
  });

  it('seeds and checks a payment', () => {
    const form = paymentFormFrom({ id: 1, payment_date: '2026-01-02', amount: '60.50', payment_method: 'card', reference: null });
    expect(paymentPayload(form)).toEqual({ payment_date: '2026-01-02', amount: '60.5', payment_method: 'card', reference: null });
    expect(paymentFormProblem({ ...form, amount: '0' })).toBe('error_payment_amount');
    expect(paymentFormProblem({ ...form, payment_date: '' })).toBe('error_payment_date');
  });

  it('names a document in the URL whatever its characters, and stops a file the API would refuse for its size', () => {
    const url = new URL(documentUploadPath(7, 'payment_proof', 'Factura nº 7 & «març»?.pdf'), 'http://x');
    expect(url.pathname).toBe('/expenses/7/documents');
    expect(Object.fromEntries(url.searchParams)).toEqual({ document_type: 'payment_proof', file_name: 'Factura nº 7 & «març»?.pdf' });
    expect(documentFileProblem(null)).toBe('error_document_file');
    expect(documentFileProblem({ size: EXPENSE_DOCUMENT_MAX_MB * 1024 * 1024 })).toBeNull();
    expect(documentFileProblem({ size: EXPENSE_DOCUMENT_MAX_MB * 1024 * 1024 + 1 })).toBe('error_document_size');
  });

  it('has a sentence for every refusal it names', () => {
    const copy = en.expenses_page as Record<string, string>;
    for (const code of ['expense_cancelled', 'expense_not_draft', 'expense_not_confirmed', 'expense_has_payments', 'expense_overpaid', 'expense_total_below_paid', 'expense_category_in_use',
      'expense_document_format', 'expense_document_limit', 'expense_documents_unavailable']) {
      expect(copy[refusalKey({ body: { code } })!], code).toBeTruthy();
    }
    expect(refusalKey({ body: { error: 'x' } })).toBeNull();
  });
});

describe('#4833 a unit price', () => {
  it('keeps the decimals past the cents, and only those', () => {
    expect(formatGymAmount(0.1234, DEFAULT_GYM_FORMAT, 4)).toBe('0,1234 €');
    expect(formatGymAmount(1000, DEFAULT_GYM_FORMAT, 4)).toBe('1.000,00 €');
    expect(formatGymAmount(1.25, DEFAULT_GYM_FORMAT, 4)).toBe('1,25 €');
  });
});

describe('#4833 Expenses in the sidebar', () => {
  const items = (flags: Record<string, boolean>, role: 'admin' | 'nutritionist' = 'admin') => filterNavGroups(navigationGroups, role, flags)
    .find((g) => g.id === 'finance_expenses')?.items.map((i) => i.labelKey);

  it('follows its own flag, its group\'s and the role', () => {
    expect(items({})).toEqual(['nav.suppliers', 'nav.expenses']);
    expect(items({ 'finance.expenses.expenses': false })).toEqual(['nav.suppliers']);
    expect(items({ 'finance.expenses.suppliers': false })).toEqual(['nav.expenses']);
    expect(items({ 'finance.expenses': false })).toBeUndefined();
    expect(items({}, 'nutritionist')).toBeUndefined();
  });
});
