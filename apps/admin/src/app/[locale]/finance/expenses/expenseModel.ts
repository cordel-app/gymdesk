/**
 * #4833 stage 2 — an expense as `/expenses` answers it, and its forms: what they are seeded with,
 * what stops them from being sent and the bodies they send. No amount is computed here: the API
 * works out every base, tax and total (`api/src/domain/expenseAmounts.ts`).
 */
import type { ExpensePaymentStatus, ExpenseStatus } from './expenseFilters';

/** Amounts are decimals sent as text. */
export interface ExpenseRow {
  id: number;
  number: string | null;
  name: string;
  supplier_id: number | null;
  supplier_name: string | null;
  /** The recurring expense it was generated from. */
  recurring_expense_id: number | null;
  recurring_expense_name: string | null;
  status: ExpenseStatus;
  payment_status: ExpensePaymentStatus;
  issue_date: string;
  /** The date of its recurring expense it stands for. */
  occurrence_date: string | null;
  due_date: string | null;
  /** The day it was paid in full. */
  payment_date: string | null;
  /** How it is to be paid; each payment has its own. */
  payment_method: ExpensePaymentMethod | null;
  payment_terms_days: number | null;
  base_amount: string;
  tax_amount: string;
  deductible_tax_amount: string;
  total_amount: string;
  total_paid: string;
  categories: string[];
}

export interface ExpenseLine {
  id: number;
  description: string;
  category_id: number | null;
  category_name: string | null;
  quantity: string;
  unit_price: string;
  discount_percent: string;
  base_amount: string;
  tax_rate: string;
  tax_amount: string;
  deductible_tax_rate: string;
  deductible_tax_amount: string;
}

/** As the API's `EXPENSE_PAYMENT_METHODS`. */
export const EXPENSE_PAYMENT_METHOD_VALUES = ['bank_transfer', 'direct_debit', 'card', 'cash', 'other'] as const;
export type ExpensePaymentMethod = (typeof EXPENSE_PAYMENT_METHOD_VALUES)[number];

export interface ExpensePayment {
  id: number;
  payment_date: string;
  amount: string;
  payment_method: ExpensePaymentMethod;
  reference: string | null;
}

/** As the API's `EXPENSE_DOCUMENT_TYPES`. */
export const EXPENSE_DOCUMENT_TYPE_VALUES = ['invoice', 'receipt', 'payment_proof', 'other'] as const;
export type ExpenseDocumentType = (typeof EXPENSE_DOCUMENT_TYPE_VALUES)[number];

/** A document's metadata; its file is read apart, from {@link documentFilePath}. */
export interface ExpenseDocument {
  id: number;
  document_type: ExpenseDocumentType;
  file_name: string;
  content_type: string;
  size_bytes: number;
  created_at: string;
  created_by: string | null;
}

/** `GET /expenses/:id`, and what every write but the delete answers. */
export interface ExpenseDetail extends ExpenseRow {
  notes: string | null;
  lines: ExpenseLine[];
  payments: ExpensePayment[];
  documents: ExpenseDocument[];
  created_at: string;
  created_by: string | null;
  modified_at: string | null;
  modified_by: string | null;
}

/** `GET /expenses/options`. */
export interface ExpenseSupplier {
  id: number;
  name: string;
  status: 'active' | 'inactive';
  default_payment_method: ExpensePaymentMethod | null;
  payment_terms_days: number | null;
}
export interface ExpenseCategory { id: number; name: string; status: 'active' | 'inactive' }

/** What each status allows, as the API enforces it. */
export const canEditExpense = (e: ExpenseRow) => e.status !== 'cancelled';
export const canConfirmExpense = (e: ExpenseRow) => e.status === 'draft';
export const canPayExpense = (e: ExpenseRow) => e.status === 'confirmed' && e.payment_status !== 'paid';
export const hasPayments = (e: ExpenseRow) => Number(e.total_paid) > 0;

/** `'12.5000'` → `'12.5'`, for a control. */
const plainDecimal = (value: string) => (value.includes('.') ? value.replace(/\.?0+$/, '') : value);

// ─── The expense form ────────────────────────────────────────────────────────

export interface ExpenseLineForm {
  /** Tells the rows apart on screen; never sent. */
  key: string;
  id?: number;
  description: string;
  category_id: string;
  quantity: string;
  unit_price: string;
  discount_percent: string;
  tax_rate: string;
  deductible_tax_rate: string;
}

export interface ExpenseFormValues {
  number: string;
  name: string;
  supplier_id: string;
  issue_date: string;
  payment_method: string;
  payment_terms_days: string;
  /** Empty, the API works it out from the payment terms. */
  due_date: string;
  notes: string;
  lines: ExpenseLineForm[];
}

/** The deductible share starts empty: nothing is assumed to be deductible. */
export const emptyExpenseLine = (key: string): ExpenseLineForm => ({
  key, description: '', category_id: '', quantity: '1', unit_price: '', discount_percent: '0', tax_rate: '', deductible_tax_rate: '',
});

export const emptyExpenseForm = (): ExpenseFormValues => ({
  number: '', name: '', supplier_id: '', issue_date: '', payment_method: '', payment_terms_days: '', due_date: '', notes: '', lines: [emptyExpenseLine('new-0')],
});

export const expenseLineForms = (lines: readonly ExpenseLine[]): ExpenseLineForm[] => lines.map((l) => ({
  key: `line-${l.id}`,
  id: l.id,
  description: l.description,
  category_id: l.category_id === null ? '' : String(l.category_id),
  quantity: plainDecimal(l.quantity),
  unit_price: plainDecimal(l.unit_price),
  discount_percent: plainDecimal(l.discount_percent),
  tax_rate: plainDecimal(l.tax_rate),
  deductible_tax_rate: plainDecimal(l.deductible_tax_rate),
}));

export function expenseFormFrom(e: ExpenseDetail): ExpenseFormValues {
  return {
    number: e.number ?? '',
    name: e.name,
    supplier_id: e.supplier_id === null ? '' : String(e.supplier_id),
    issue_date: e.issue_date,
    payment_method: e.payment_method ?? '',
    payment_terms_days: e.payment_terms_days === null ? '' : String(e.payment_terms_days),
    due_date: e.due_date ?? '',
    notes: e.notes ?? '',
    lines: expenseLineForms(e.lines),
  };
}

/** What choosing a supplier fills in: its defaults, leaving alone what it has none for. */
export function supplierDefaults(suppliers: readonly ExpenseSupplier[], id: string): { payment_method?: string; payment_terms_days?: string } {
  const s = suppliers.find((x) => String(x.id) === id);
  return {
    ...(s?.default_payment_method ? { payment_method: s.default_payment_method } : {}),
    ...(typeof s?.payment_terms_days === 'number' ? { payment_terms_days: String(s.payment_terms_days) } : {}),
  };
}

/** Other payment terms empty the due date, which belonged to the old ones: the API then works it out. */
export function patchExpense(f: ExpenseFormValues, patch: Partial<ExpenseFormValues>): ExpenseFormValues {
  const terms = patch.payment_terms_days;
  return { ...f, ...(terms !== undefined && terms !== f.payment_terms_days ? { due_date: '' } : {}), ...patch };
}

export const EXPENSE_MAX_TERMS = 365;
export const validTerms = (value: string) => value === '' || (/^\d+$/.test(value) && Number(value) <= EXPENSE_MAX_TERMS);

/** The locale key (`expenses_page.*`) of the first thing missing, or null when the form can be sent. */
export function expenseFormProblem(f: ExpenseFormValues): string | null {
  if (!f.name.trim()) return 'error_name';
  if (!f.issue_date) return 'error_issue_date';
  if (!validTerms(f.payment_terms_days)) return 'error_terms';
  return expenseLinesProblem(f.lines);
}

export function expenseLinesProblem(lines: readonly ExpenseLineForm[]): string | null {
  if (lines.length === 0) return 'error_no_lines';
  for (const l of lines) {
    if (!l.description.trim() || !l.quantity || !l.unit_price || !l.tax_rate) return 'error_line_fields';
    if (Number(l.tax_rate) > 0 && !l.deductible_tax_rate) return 'error_deductible';
  }
  return null;
}

/** The body of `POST /expenses` and of `PUT /expenses/:id`. A line left out of it is removed. */
export function expensePayload(f: ExpenseFormValues) {
  return {
    number: f.number.trim() || null,
    name: f.name.trim(),
    supplier_id: f.supplier_id ? Number(f.supplier_id) : null,
    issue_date: f.issue_date,
    payment_method: f.payment_method || null,
    payment_terms_days: f.payment_terms_days ? Number(f.payment_terms_days) : null,
    ...(f.due_date || !f.payment_terms_days ? { due_date: f.due_date || null } : {}),
    notes: f.notes.trim() || null,
    lines: expenseLinesPayload(f.lines),
  };
}

export const expenseLinesPayload = (lines: readonly ExpenseLineForm[]) => lines.map((l) => ({
  ...(l.id === undefined ? {} : { id: l.id }),
  description: l.description.trim(),
  category_id: l.category_id ? Number(l.category_id) : null,
  quantity: l.quantity,
  unit_price: l.unit_price,
  discount_percent: l.discount_percent || '0',
  tax_rate: l.tax_rate,
  ...(l.deductible_tax_rate ? { deductible_tax_rate: l.deductible_tax_rate } : {}),
}));

/** The categories a line may take: the active ones, and an inactive one it already has. */
export function categoryOptions(categories: readonly ExpenseCategory[], heldId: number | null): ExpenseCategory[] {
  return categories.filter((c) => c.status === 'active' || c.id === heldId);
}

/** The suppliers to choose from: the active ones, and the one already there, even if it is inactive or deleted. */
export function supplierOptions(suppliers: readonly ExpenseSupplier[], held: { id: number; name: string } | null): { id: number; name: string }[] {
  const offered = suppliers.filter((s) => s.status === 'active' || s.id === held?.id);
  return held && !offered.some((s) => s.id === held.id) ? [held, ...offered] : offered;
}
export const heldSupplier = (e: { supplier_id: number | null; supplier_name: string | null }) =>
  (e.supplier_id === null ? null : { id: e.supplier_id, name: e.supplier_name ?? '' });

// ─── The payment form ────────────────────────────────────────────────────────

export interface PaymentFormValues { payment_date: string; amount: string; payment_method: string; reference: string }

export const emptyPaymentForm = (today: string, method: ExpensePaymentMethod | null = null): PaymentFormValues => ({
  payment_date: today, amount: '', payment_method: method ?? 'bank_transfer', reference: '',
});

export const paymentFormFrom = (p: ExpensePayment): PaymentFormValues => ({
  payment_date: p.payment_date, amount: plainDecimal(p.amount), payment_method: p.payment_method, reference: p.reference ?? '',
});

export function paymentFormProblem(f: PaymentFormValues): string | null {
  if (!f.payment_date) return 'error_payment_date';
  return Number(f.amount) > 0 ? null : 'error_payment_amount';
}

export const paymentPayload = (f: PaymentFormValues) => ({ ...f, reference: f.reference.trim() || null });

// ─── The document form ───────────────────────────────────────────────────────

/** What the file picker offers; the API decides by the file's own bytes. */
export const EXPENSE_DOCUMENT_ACCEPT = 'application/pdf,image/jpeg,image/png,image/webp';
/** As the API's `EXPENSE_DOCUMENT_MAX_MB`. */
export const EXPENSE_DOCUMENT_MAX_MB = 10;

export function documentFileProblem(file: Pick<File, 'size'> | null): string | null {
  if (!file || file.size === 0) return 'error_document_file';
  return file.size > EXPENSE_DOCUMENT_MAX_MB * 1024 * 1024 ? 'error_document_size' : null;
}

/** The file is the body of this POST, so its name and type go in the URL. */
export const documentUploadPath = (expenseId: number, type: ExpenseDocumentType, fileName: string) =>
  `/expenses/${expenseId}/documents?${new URLSearchParams({ document_type: type, file_name: fileName })}`;
export const documentFilePath = (expenseId: number, documentId: number) => `/expenses/${expenseId}/documents/${documentId}/file`;

// ─── Refusals ────────────────────────────────────────────────────────────────

const REFUSAL_CODES = [
  'expense_cancelled', 'expense_not_draft', 'expense_not_confirmed', 'expense_has_payments',
  'expense_overpaid', 'expense_total_below_paid', 'expense_category_in_use',
  'expense_document_format', 'expense_document_limit', 'expense_documents_unavailable',
];

/** The locale key (`expenses_page.*`) of a refusal the API names by code; null for any other error. */
export function refusalKey(err: unknown): string | null {
  const code = (err as { body?: { code?: unknown } } | null)?.body?.code;
  return typeof code === 'string' && REFUSAL_CODES.includes(code) ? `refused_${code}` : null;
}
