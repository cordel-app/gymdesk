// #4833 stage 2 — Finance → Expenses → Expenses: the filters survive the URL and reach the API under
// its names, the forms send what the API expects, and the section follows its own flag.
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_EXPENSE_SORT, EMPTY_EXPENSE_FILTERS, appendExpenseSortToUrl, expenseFilterParams, expenseFiltersFromUrl,
  expenseSortFromUrl, hasExpenseFilter, type ExpenseFilters,
} from '@/app/[locale]/finance/expenses/expenseFilters';
import {
  emptyPaymentForm, patchExpense, supplierDefaults,
  categoryOptions, emptyExpenseForm, expenseFormFrom, expenseFormProblem, expensePayload, paymentFormFrom, paymentFormProblem,
  EXPENSE_DOCUMENT_MAX_MB, documentFileProblem, documentUploadPath, paymentPayload, refusalKey, supplierOptions, type ExpenseDetail,
} from '@/app/[locale]/finance/expenses/expenseModel';
import {
  DEFAULT_RECURRING_SORT, EMPTY_RECURRING_FILTERS, canGenerate, emptyRecurringForm, recurringFilterParams,
  recurringFiltersFromUrl, recurringFormFrom, recurringFormProblem, recurringPayload, recurringRefusalKey, recurringSortFromUrl,
  recurringUrl, type RecurringExpenseDetail,
} from '@/app/[locale]/finance/expenses/recurring/recurringExpenseModel';
import { filterNavGroups, navigationGroups, visibleNavTabs } from '@/config/navigationGroups';
import { DEFAULT_GYM_FORMAT, formatGymAmount } from '@/lib/gymFormat';
import en from '../../locales/base/en.json';

const all: ExpenseFilters = {
  q: 'rent', status: ['draft', 'confirmed'], paymentStatus: ['unpaid'], categoryId: '4', from: '2026-01-01', to: '2026-01-31',
};

const noDefaults = { default_payment_method: null, payment_terms_days: null };

const saved: ExpenseDetail = {
  id: 7, number: null, name: 'Rent', supplier_id: 3, supplier_name: 'Landlord', recurring_expense_id: null, recurring_expense_name: null, status: 'confirmed', payment_status: 'unpaid', issue_date: '2026-01-01', due_date: null,
  occurrence_date: null, payment_date: null, payment_method: null, payment_terms_days: null,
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
      number: null, name: 'Rent', supplier_id: 3, issue_date: '2026-01-01', due_date: null, payment_method: null, payment_terms_days: null, notes: null,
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

  it('offers the active suppliers and the one it already has, even inactive or deleted', () => {
    const list = [{ id: 1, name: 'A', status: 'active' as const, ...noDefaults }, { id: 2, name: 'B', status: 'inactive' as const, ...noDefaults }];
    expect(supplierOptions(list, null).map((s) => s.id)).toEqual([1]);
    expect(supplierOptions(list, { id: 2, name: 'B' }).map((s) => s.id)).toEqual([1, 2]);
    expect(supplierOptions(list, { id: 9, name: 'Gone' }).map((s) => s.name)).toEqual(['Gone', 'A']);
  });

  it('takes a supplier\'s payment defaults, and keeps what it has none for', () => {
    const list = [
      { id: 1, name: 'A', status: 'active' as const, default_payment_method: 'direct_debit' as const, payment_terms_days: 0 },
      { id: 2, name: 'B', status: 'active' as const, ...noDefaults },
    ];
    expect(supplierDefaults(list, '1')).toEqual({ payment_method: 'direct_debit', payment_terms_days: '0' });
    expect(supplierDefaults(list, '2')).toEqual({});
    expect(supplierDefaults(list, '')).toEqual({});
  });

  it('leaves the due date to the API once the payment terms change, unless one is typed after', () => {
    const form = { ...expenseFormFrom(saved), payment_terms_days: '10', due_date: '2026-01-11' };
    expect(expensePayload(patchExpense(form, { payment_method: 'card', payment_terms_days: '10' }))).toMatchObject({ due_date: '2026-01-11' });
    const changed = patchExpense(form, { payment_terms_days: '30' });
    expect(expensePayload(changed)).toMatchObject({ payment_terms_days: 30 });
    expect(expensePayload(changed)).not.toHaveProperty('due_date');
    expect(expensePayload(patchExpense(changed, { due_date: '2026-02-05' }))).toMatchObject({ due_date: '2026-02-05', payment_terms_days: 30 });
    expect(expensePayload(patchExpense(form, { payment_terms_days: '' }))).toMatchObject({ due_date: null, payment_terms_days: null });
    expect(expenseFormProblem({ ...form, payment_terms_days: '366' })).toBe('error_terms');
  });

  it('seeds and checks a payment', () => {
    expect(emptyPaymentForm('2026-01-02', 'cash').payment_method).toBe('cash');
    expect(emptyPaymentForm('2026-01-02').payment_method).toBe('bank_transfer');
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

describe('#4833 stage 4 a recurring expense', () => {
  const template: RecurringExpenseDetail = {
    id: 5, number: null, name: 'Rent', status: 'active', supplier_id: 3, supplier_name: 'Landlord', frequency: 'monthly', interval_count: 2,
    start_date: '2026-01-31', next_occurrence_date: '2026-03-31', end_date: null, finished: false, payment_method: 'direct_debit', payment_terms_days: 0,
    base_amount: '100.00', tax_amount: '21.00', deductible_tax_amount: '10.50', total_amount: '121.00', total_paid: '0.00',
    categories: [], notes: null, lines: saved.lines, payments: [], documents: [],
    created_at: '2026-01-01T10:00:00Z', created_by: 'Ana', modified_at: null, modified_by: null,
  };

  it('sends back a saved one unchanged, zero days to pay included', () => {
    expect(recurringPayload(recurringFormFrom(template))).toEqual({
      number: null, name: 'Rent', supplier_id: 3, frequency: 'monthly', interval_count: 2, start_date: '2026-01-31',
      end_date: null, payment_method: 'direct_debit', payment_terms_days: 0, notes: null,
      lines: expensePayload(expenseFormFrom(saved)).lines,
    });
  });

  it('checks the schedule and the lines before sending', () => {
    const form = recurringFormFrom(template);
    expect(recurringFormProblem(form)).toBeNull();
    expect(recurringFormProblem(emptyRecurringForm())?.key).toBe('error_name');
    expect(recurringFormProblem({ ...form, interval_count: '1.5' })?.key).toBe('error_interval');
    expect(recurringFormProblem({ ...form, start_date: '' })?.key).toBe('error_start_date');
    expect(recurringFormProblem({ ...form, end_date: '2026-01-30' })?.key).toBe('refused_recurring_expense_end_before_start');
    expect(recurringFormProblem({ ...form, payment_terms_days: '366' })?.key).toBe('error_terms');
    expect(recurringFormProblem({ ...form, lines: [] })).toEqual({ page: 'expenses_page', key: 'error_no_lines' });
  });

  it('generates only while active and with occurrences left', () => {
    expect(canGenerate(template)).toBe(true);
    expect(canGenerate({ ...template, status: 'inactive' })).toBe(false);
    expect(canGenerate({ ...template, finished: true })).toBe(false);
  });

  it('keeps its filters and sort in the URL, clean by default', () => {
    const f = { q: 'rent', status: 'inactive', categoryId: '4' };
    expect(recurringFiltersFromUrl(recurringFilterParams(f))).toEqual(f);
    expect(recurringFiltersFromUrl(new URLSearchParams('status=draft&category_id=x'))).toEqual(EMPTY_RECURRING_FILTERS);
    expect(recurringUrl(EMPTY_RECURRING_FILTERS, DEFAULT_RECURRING_SORT)).toBe('');
    expect(recurringSortFromUrl(new URLSearchParams(recurringUrl(f, { key: 'total', direction: 'desc' })))).toEqual({ key: 'total', direction: 'desc' });
  });

  it('has a sentence for every refusal the API names', () => {
    const copy = en.recurring_expenses_page as Record<string, string>;
    for (const code of ['end_before_start', 'inactive', 'finished', 'moved', 'already_generated']) {
      expect(copy[recurringRefusalKey({ body: { code: `recurring_expense_${code}` } })!], code).toBeTruthy();
    }
  });

  it('is a tab of Expenses with a flag of its own', () => {
    const tabs = navigationGroups.flatMap((g) => g.items).find((i) => i.labelKey === 'nav.expenses')!.tabs!;
    const ids = (flags: Record<string, boolean>) => visibleNavTabs(tabs, 'admin', flags).map((tab) => tab.id);
    expect(ids({})).toEqual(['expenses', 'recurring_expenses']);
    expect(ids({ 'finance.expenses.expenses.recurring': false })).toEqual(['expenses']);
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
