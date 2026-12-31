// #4833 — Finance → Expenses → Expenses: the gym's expenses and received invoices, with their
// lines, payments and documents. The rules:
//  - an expense is created as a draft, then confirmed; only a confirmed one takes payments;
//  - its payments never add up to more than its total, whichever of the two is changed;
//  - one with payments is neither cancelled nor deleted until they are removed;
//  - a cancelled one is not edited again, nor are its documents.
// Every write locks the expense row first, so two of them cannot both pass a check.
import { Router } from 'express';
import type { Request, Response } from 'express';
import { resolveRequestActor } from '../domain/auditActor';
import { addDays } from '../domain/recurringExpenses';
import { amountToCents, centsToAmount, expenseTotalCents } from '../domain/expenseAmounts';
import {
  EXPENSE_COLUMNS_SQL, EXPENSE_FROM_SQL, EXPENSE_PAYMENT_STATUSES,
  EXPENSE_SORT, EXPENSE_STATUSES, expenseListFilterSql,
} from '../domain/expenseList';
import {
  EXPENSE_DOCUMENT_TYPES, EXPENSE_MAX_DOCUMENTS, cleanDocumentFileName, inlineDisposition,
} from '../domain/expenseDocuments';
import { parseListSort } from '../domain/listSort';
import { recordAudit } from '../infra/audit';
import { db, type Tx } from '../infra/db';
import { getPrivateDocument, isPrivateStorageConfigured } from '../infra/private-storage';
import { getTenantContext, requireModuleWrite } from '../infra/tenantContext';
import { parseBody, parseQuery, z } from '../infra/validate';
import { dropUnrecordedExpenseFile, expenseDocumentBodyParser, storeExpenseFile } from './expense-document-storage';
import {
  EXPENSE_LINES, Refusal, checkCategories, checkSupplier, conflict, day, decimal, insertLine, lineFacts, linesField, loadCategoryNames,
  loadLines, notFound, optionalText, paymentMethodField, paymentTermsField, refuseOrNext, replaceLines, requiredText, supplierField,
} from './expense-lines';

export const expensesRouter = Router();

const canWrite = requireModuleWrite('FINANCIALS');

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

// ─── Request shapes ──────────────────────────────────────────────────────────

const createBody = z.object({
  number: optionalText('number', 100),
  name: requiredText('name', 255),
  supplier_id: supplierField,
  issue_date: day('issue_date'),
  // Left out, it is worked out from the payment terms.
  due_date: day('due_date').nullish(),
  payment_method: paymentMethodField.nullish(),
  payment_terms_days: paymentTermsField.nullish(),
  notes: optionalText('notes', 5000),
  lines: linesField,
});
const updateBody = createBody.partial();

const paymentBody = z.object({
  payment_date: day('payment_date'),
  amount: decimal('amount', 2).refine((v) => Number(v) > 0, 'amount must be greater than 0'),
  payment_method: paymentMethodField,
  reference: optionalText('reference', 255),
});

/** A document's file is the body of the request, so what describes it is in the query. */
const documentQuery = z.object({
  document_type: z.enum(EXPENSE_DOCUMENT_TYPES, { message: `document_type must be one of: ${EXPENSE_DOCUMENT_TYPES.join(', ')}` }),
  file_name: z.string({ message: 'file_name is required' }).transform(cleanDocumentFileName)
    .refine((v) => v.length > 0, 'file_name is required')
    .refine((v) => v.length <= 255, 'file_name must be at most 255 characters'),
});

const listParam = <T extends readonly [string, ...string[]]>(values: T) => z.preprocess((v) => {
  if (v === undefined) return undefined;
  return (Array.isArray(v) ? v : [v]).flatMap((s) => String(s).split(',').map((x) => x.trim())).filter(Boolean);
}, z.array(z.enum(values)).optional());
const blankIsAbsent = <T extends z.ZodTypeAny>(schema: T) => z.preprocess((v) => (v === '' ? undefined : v), schema.optional());

const listQuery = z.object({
  q: z.string().trim().max(100).optional(),
  status: listParam(EXPENSE_STATUSES),
  payment_status: listParam(EXPENSE_PAYMENT_STATUSES),
  category_id: blankIsAbsent(z.coerce.number().int().positive()),
  from: blankIsAbsent(day('from')),
  to: blankIsAbsent(day('to')),
  limit: z.coerce.number().int().min(1).max(MAX_LIMIT).default(DEFAULT_LIMIT),
  offset: z.coerce.number().int().min(0).default(0),
});

// ─── Reads ───────────────────────────────────────────────────────────────────

async function loadExpense(gymId: string, id: unknown) {
  const { rows } = await db.query<any>(
    `SELECT ${EXPENSE_COLUMNS_SQL}, e.notes, e.created_at, e.created_by, e.modified_at, e.modified_by
       ${EXPENSE_FROM_SQL} WHERE e.id = ? AND e.gym_id = ? AND e.deleted_at IS NULL`, [gymId, gymId, id, gymId]);
  const expense = rows[0];
  if (!expense) return null;
  const [names, lines, { rows: payments }, { rows: documents }] = await Promise.all([
    loadCategoryNames(EXPENSE_LINES, gymId, [expense.id]),
    loadLines(EXPENSE_LINES, gymId, expense.id),
    db.query<any>(
      `SELECT id, DATE_FORMAT(payment_date, '%Y-%m-%d') AS payment_date, amount, payment_method, reference,
              created_at, created_by, modified_at, modified_by
         FROM expense_payments
        WHERE gym_id = ? AND expense_id = ? AND deleted_at IS NULL ORDER BY payment_date, id`, [gymId, expense.id]),
    db.query<any>(
      `SELECT id, document_type, file_name, content_type, size_bytes, created_at, created_by, modified_at, modified_by
         FROM expense_documents
        WHERE gym_id = ? AND expense_id = ? AND deleted_at IS NULL ORDER BY id`, [gymId, expense.id]),
  ]);
  return { ...expense, categories: names.get(expense.id), lines, payments, documents };
}

expensesRouter.get('/', async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  const q = parseQuery(req, res, listQuery);
  if (!q) return;
  try {
    const filter = expenseListFilterSql(q);
    const where = ['e.gym_id = ?', 'e.deleted_at IS NULL', ...filter.clauses].join(' AND ');
    const params = [gymId, gymId, gymId, ...filter.params];
    const { orderBy } = parseListSort(req.query as Record<string, unknown>, EXPENSE_SORT);
    const [{ rows: count }, { rows }] = await Promise.all([
      db.query<{ n: number }>(`SELECT COUNT(*) AS n ${EXPENSE_FROM_SQL} WHERE ${where}`, params),
      // `limit` and `offset` are integers the schema validated.
      db.query<any>(
        `SELECT ${EXPENSE_COLUMNS_SQL} ${EXPENSE_FROM_SQL} WHERE ${where}
          ORDER BY ${orderBy} LIMIT ${q.limit} OFFSET ${q.offset}`, params),
    ]);
    const names = await loadCategoryNames(EXPENSE_LINES, gymId, rows.map((r) => r.id));
    res.json({
      items: rows.map((r) => ({ ...r, categories: names.get(r.id) })),
      total: Number(count[0].n), limit: q.limit, offset: q.offset,
    });
  } catch (err) { next(err); }
});

// What the forms offer as a supplier, answered here because `/suppliers` has a flag of its own.
expensesRouter.get('/options', async (req, res, next) => {
  try {
    const { rows } = await db.query(
      'SELECT id, name, status, default_payment_method, payment_terms_days FROM suppliers WHERE gym_id = ? AND deleted_at IS NULL ORDER BY name, id', [getTenantContext(req).gymId]);
    res.json({ suppliers: rows });
  } catch (err) { next(err); }
});

expensesRouter.get('/:id', async (req, res, next) => {
  try {
    const expense = await loadExpense(getTenantContext(req).gymId, req.params.id);
    if (!expense) return res.status(404).json({ error: 'Not found' });
    res.json(expense);
  } catch (err) { next(err); }
});

// ─── Writes ──────────────────────────────────────────────────────────────────

interface LockedExpense { id: number; name: string; status: string; supplier_id: number | null; issue_date: string; occurrence_date: string | null; totalCents: bigint; paidCents: bigint }

/** Locks the expense for the rest of the transaction, then reads what it totals and what is paid. */
async function lockExpense(tx: Tx, gymId: string, id: unknown): Promise<LockedExpense> {
  const { rows } = await tx.query<Omit<LockedExpense, 'totalCents' | 'paidCents'>>(
    `SELECT id, name, status, supplier_id, DATE_FORMAT(issue_date, '%Y-%m-%d') AS issue_date,
            DATE_FORMAT(occurrence_date, '%Y-%m-%d') AS occurrence_date
       FROM expenses WHERE id = ? AND gym_id = ? AND deleted_at IS NULL FOR UPDATE`, [id, gymId]);
  if (!rows[0]) throw notFound();
  const { rows: sums } = await tx.query<{ total: string; paid: string }>(
    `SELECT (SELECT COALESCE(SUM(base_amount + tax_amount), 0) FROM expense_lines
              WHERE gym_id = ? AND expense_id = ? AND deleted_at IS NULL) AS total,
            (SELECT COALESCE(SUM(amount), 0) FROM expense_payments
              WHERE gym_id = ? AND expense_id = ? AND deleted_at IS NULL) AS paid`,
    [gymId, rows[0].id, gymId, rows[0].id]);
  return { ...rows[0], totalCents: amountToCents(sums[0].total), paidCents: amountToCents(sums[0].paid) };
}

/** Runs a write on one locked expense and answers with the expense as it is afterwards. Resolves to whether it was saved. */
async function writeExpense(
  req: Request, res: Response, next: (err: unknown) => void, status: number, action: string,
  work: (tx: Tx, expense: LockedExpense, actor: string | null, gymId: string) => Promise<{ previous?: unknown; next?: unknown } | void>,
): Promise<boolean> {
  const ctx = getTenantContext(req);
  let saved = false;
  try {
    let locked!: LockedExpense;
    const change = await db.transaction(async (tx) => {
      locked = await lockExpense(tx, ctx.gymId, req.params.id);
      return work(tx, locked, resolveRequestActor(ctx), ctx.gymId);
    });
    saved = true;
    const expense = await loadExpense(ctx.gymId, locked.id);
    recordAudit(req, {
      action, entityType: 'expense', entityId: locked.id, entityName: expense?.name ?? locked.name, ...(change ?? {}),
    });
    if (status === 204) res.status(204).send();
    else res.status(status).json(expense);
  } catch (err) { refuseOrNext(err, res, next); }
  return saved;
}

/** The due date to save: the one sent or, when it is left out, `from` plus the payment terms sent. */
function dueDateOf(body: { due_date?: string | null; payment_terms_days?: number | null }, from: string): string | null | undefined {
  if (body.due_date !== undefined || typeof body.payment_terms_days !== 'number') return body.due_date;
  return addDays(from, body.payment_terms_days);
}

expensesRouter.post('/', canWrite, async (req, res, next) => {
  const ctx = getTenantContext(req);
  const actor = resolveRequestActor(ctx);
  const body = parseBody(req, res, createBody);
  if (!body) return;
  if (body.lines.some((l) => l.id !== undefined)) return res.status(400).json({ error: 'A new expense has no line ids' });
  const dueDate = dueDateOf(body, body.issue_date) ?? null;
  try {
    const id = await db.transaction(async (tx) => {
      await checkSupplier(tx, ctx.gymId, body.supplier_id, null);
      await checkCategories(tx, ctx.gymId, body.lines, new Map());
      const { insertId } = await tx.query(
        `INSERT INTO expenses (gym_id, number, name, supplier_id, issue_date, due_date, payment_method, payment_terms_days,
                               status, notes, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?)`,
        [ctx.gymId, body.number ?? null, body.name, body.supplier_id ?? null, body.issue_date, dueDate,
          body.payment_method ?? null, body.payment_terms_days ?? null, body.notes ?? null, actor]);
      for (const [position, line] of body.lines.entries()) await insertLine(tx, EXPENSE_LINES, ctx.gymId, insertId, line, position, actor);
      return insertId;
    });
    recordAudit(req, {
      action: 'create', entityType: 'expense', entityId: id, entityName: body.name,
      next: { ...body, due_date: dueDate, lines: body.lines.map(lineFacts) },
    });
    res.status(201).json(await loadExpense(ctx.gymId, id));
  } catch (err) { refuseOrNext(err, res, next); }
});

const refuseCancelled = (status: string) => {
  if (status === 'cancelled') throw conflict('expense_cancelled', 'A cancelled expense cannot be edited.');
};

// A field the request leaves out keeps its value; `lines`, when sent, is the whole list.
expensesRouter.put('/:id', canWrite, async (req, res, next) => {
  const body = parseBody(req, res, updateBody);
  if (!body) return;
  await writeExpense(req, res, next, 200, 'update', async (tx, expense, actor, gymId) => {
    refuseCancelled(expense.status);
    if (body.lines && expenseTotalCents(body.lines) < expense.paidCents) {
      throw conflict('expense_total_below_paid', `The total cannot be less than what is already paid (${centsToAmount(expense.paidCents)}).`);
    }
    await checkSupplier(tx, gymId, body.supplier_id, expense.supplier_id);
    const { lines, ...sent } = body;
    // The day the expense stands for is its occurrence, or its issue date when it repeats nothing.
    const header = { ...sent, due_date: dueDateOf(body, expense.occurrence_date ?? body.issue_date ?? expense.issue_date) };
    const fields = Object.entries(header).filter(([, v]) => v !== undefined);
    await tx.query(
      `UPDATE expenses SET ${fields.map(([k]) => `${k} = ?, `).join('')}modified_at = UTC_TIMESTAMP(), modified_by = ?
        WHERE id = ? AND gym_id = ?`, [...fields.map(([, v]) => v), actor, expense.id, gymId]);
    if (lines) await replaceLines(tx, EXPENSE_LINES, gymId, expense.id, lines, actor);
    return { next: { ...Object.fromEntries(fields), ...(lines ? { lines: lines.map(lineFacts) } : {}) } };
  });
});

async function setStatus(tx: Tx, gymId: string, expense: LockedExpense, status: string, actor: string | null) {
  await tx.query(
    'UPDATE expenses SET status = ?, modified_at = UTC_TIMESTAMP(), modified_by = ? WHERE id = ? AND gym_id = ?',
    [status, actor, expense.id, gymId]);
  return { previous: { status: expense.status }, next: { status } };
}

const refuseWithPayments = (expense: LockedExpense) => {
  if (expense.paidCents > 0n) throw conflict('expense_has_payments', 'This expense has payments. Remove them first.');
};

expensesRouter.post('/:id/confirm', canWrite, (req, res, next) => writeExpense(req, res, next, 200, 'confirm',
  async (tx, expense, actor, gymId) => {
    if (expense.status !== 'draft') throw conflict('expense_not_draft', 'Only a draft expense can be confirmed.');
    return setStatus(tx, gymId, expense, 'confirmed', actor);
  }));

expensesRouter.post('/:id/cancel', canWrite, (req, res, next) => writeExpense(req, res, next, 200, 'cancel',
  async (tx, expense, actor, gymId) => {
    if (expense.status === 'cancelled') throw conflict('expense_cancelled', 'This expense is already cancelled.');
    refuseWithPayments(expense);
    return setStatus(tx, gymId, expense, 'cancelled', actor);
  }));

expensesRouter.delete('/:id', canWrite, (req, res, next) => writeExpense(req, res, next, 204, 'delete',
  async (tx, expense, actor, gymId) => {
    refuseWithPayments(expense);
    await tx.query('UPDATE expenses SET deleted_at = UTC_TIMESTAMP(), deleted_by = ? WHERE id = ? AND gym_id = ?',
      [actor, expense.id, gymId]);
  }));

// ─── Payments ────────────────────────────────────────────────────────────────

const PAYMENT_COLUMNS = `DATE_FORMAT(payment_date, '%Y-%m-%d') AS payment_date, amount, payment_method, reference`;
interface PaymentRow { payment_date: string; amount: string; payment_method: string; reference: string | null }

async function findPayment(tx: Tx, gymId: string, expenseId: number, paymentId: unknown): Promise<PaymentRow & { id: number }> {
  const { rows } = await tx.query<PaymentRow & { id: number }>(
    `SELECT id, ${PAYMENT_COLUMNS} FROM expense_payments
      WHERE id = ? AND gym_id = ? AND expense_id = ? AND deleted_at IS NULL`, [paymentId, gymId, expenseId]);
  if (!rows[0]) throw notFound();
  return rows[0];
}

/** `otherPaidCents` is what the expense's other payments add up to. */
function checkPayable(expense: LockedExpense, amount: string, otherPaidCents: bigint): void {
  if (expense.status !== 'confirmed') throw conflict('expense_not_confirmed', 'Only a confirmed expense takes payments.');
  const pending = expense.totalCents - otherPaidCents;
  if (amountToCents(amount) > pending) {
    throw conflict('expense_overpaid', `The payment is more than what is left to pay (${centsToAmount(pending)}).`);
  }
}

expensesRouter.post('/:id/payments', canWrite, async (req, res, next) => {
  const body = parseBody(req, res, paymentBody);
  if (!body) return;
  await writeExpense(req, res, next, 201, 'add_payment', async (tx, expense, actor, gymId) => {
    checkPayable(expense, body.amount, expense.paidCents);
    const { insertId } = await tx.query(
      `INSERT INTO expense_payments (gym_id, expense_id, payment_date, amount, payment_method, reference, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [gymId, expense.id, body.payment_date, body.amount, body.payment_method, body.reference ?? null, actor]);
    return { next: { payment_id: insertId, ...body } };
  });
});

expensesRouter.put('/:id/payments/:paymentId', canWrite, async (req, res, next) => {
  const body = parseBody(req, res, paymentBody.partial());
  if (!body) return;
  await writeExpense(req, res, next, 200, 'update_payment', async (tx, expense, actor, gymId) => {
    const { id, ...before } = await findPayment(tx, gymId, expense.id, req.params.paymentId);
    const sent = Object.fromEntries(Object.entries(body).filter(([, v]) => v !== undefined));
    const after: PaymentRow = { ...before, ...sent };
    checkPayable(expense, after.amount, expense.paidCents - amountToCents(before.amount));
    await tx.query(
      `UPDATE expense_payments SET payment_date = ?, amount = ?, payment_method = ?, reference = ?,
              modified_at = UTC_TIMESTAMP(), modified_by = ?
        WHERE id = ? AND gym_id = ?`,
      [after.payment_date, after.amount, after.payment_method, after.reference, actor, id, gymId]);
    return { previous: { payment_id: id, ...before }, next: { payment_id: id, ...after } };
  });
});

expensesRouter.delete('/:id/payments/:paymentId', canWrite, (req, res, next) => writeExpense(req, res, next, 200, 'delete_payment',
  async (tx, expense, actor, gymId) => {
    const { id, ...before } = await findPayment(tx, gymId, expense.id, req.params.paymentId);
    await tx.query('UPDATE expense_payments SET deleted_at = UTC_TIMESTAMP(), deleted_by = ? WHERE id = ? AND gym_id = ?',
      [actor, id, gymId]);
    return { previous: { payment_id: id, ...before } };
  }));

// ─── Documents ───────────────────────────────────────────────────────────────

const STORAGE_UNAVAILABLE = { error: 'Document storage is not configured for this deployment', code: 'expense_documents_unavailable' };

// The body is the file itself. It is read only for a caller who may write, up to the size limit.
expensesRouter.post('/:id/documents', canWrite, expenseDocumentBodyParser, async (req, res, next) => {
  const q = parseQuery(req, res, documentQuery);
  if (!q) return;
  const file: unknown = req.body;
  if (!Buffer.isBuffer(file) || file.length === 0) return res.status(400).json({ error: 'The body must be the file' });
  if (!isPrivateStorageConfigured()) return res.status(503).json(STORAGE_UNAVAILABLE);
  const { gymId } = getTenantContext(req);
  try {
    // Nothing is stored for an expense that will refuse it; the write checks again under its lock.
    const { rows } = await db.query<{ status: string }>(
      'SELECT status FROM expenses WHERE id = ? AND gym_id = ? AND deleted_at IS NULL', [req.params.id, gymId]);
    if (!rows[0]) throw notFound();
    refuseCancelled(rows[0].status);
    const stored = await storeExpenseFile(gymId, file);
    if (!stored) throw new Refusal(415, 'The file must be a PDF, JPEG, PNG or WebP', 'expense_document_format');
    const saved = await writeExpense(req, res, next, 201, 'add_document', async (tx, expense, actor) => {
      refuseCancelled(expense.status);
      const { rows: count } = await tx.query<{ n: number }>(
        'SELECT COUNT(*) AS n FROM expense_documents WHERE gym_id = ? AND expense_id = ? AND deleted_at IS NULL', [gymId, expense.id]);
      if (Number(count[0].n) >= EXPENSE_MAX_DOCUMENTS) {
        throw conflict('expense_document_limit', `An expense has at most ${EXPENSE_MAX_DOCUMENTS} documents.`);
      }
      const { insertId } = await tx.query(
        `INSERT INTO expense_documents
           (gym_id, expense_id, document_type, file_name, content_type, size_bytes, storage_key, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [gymId, expense.id, q.document_type, q.file_name, stored.contentType, stored.size, stored.key, actor]);
      return { next: { document_id: insertId, ...q, content_type: stored.contentType, size_bytes: stored.size } };
    });
    if (!saved) await dropUnrecordedExpenseFile(gymId, stored.key);
  } catch (err) { refuseOrNext(err, res, next); }
});

// The one way to a document's file: there is no URL to it, and no answer carries its key.
expensesRouter.get('/:id/documents/:documentId/file', async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  try {
    const { rows } = await db.query<{ file_name: string; content_type: string; storage_key: string }>(
      `SELECT d.file_name, d.content_type, d.storage_key
         FROM expense_documents d JOIN expenses e ON e.id = d.expense_id AND e.gym_id = d.gym_id
        WHERE d.id = ? AND d.gym_id = ? AND d.expense_id = ? AND d.deleted_at IS NULL AND e.deleted_at IS NULL`,
      [req.params.documentId, gymId, req.params.id]);
    if (!rows[0]) throw notFound();
    if (!isPrivateStorageConfigured()) return res.status(503).json(STORAGE_UNAVAILABLE);
    const { body } = await getPrivateDocument(rows[0].storage_key);
    res.setHeader('Content-Type', rows[0].content_type);
    res.setHeader('Content-Disposition', inlineDisposition(rows[0].file_name));
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    res.send(body);
  } catch (err) { refuseOrNext(err, res, next); }
});

expensesRouter.delete('/:id/documents/:documentId', canWrite, (req, res, next) => writeExpense(req, res, next, 200, 'delete_document',
  async (tx, expense, actor, gymId) => {
    refuseCancelled(expense.status);
    const { rows } = await tx.query<{ id: number; document_type: string; file_name: string }>(
      `SELECT id, document_type, file_name FROM expense_documents
        WHERE id = ? AND gym_id = ? AND expense_id = ? AND deleted_at IS NULL`, [req.params.documentId, gymId, expense.id]);
    if (!rows[0]) throw notFound();
    const { id, ...before } = rows[0];
    await tx.query('UPDATE expense_documents SET deleted_at = UTC_TIMESTAMP(), deleted_by = ? WHERE id = ? AND gym_id = ?',
      [actor, id, gymId]);
    return { previous: { document_id: id, ...before } };
  }));
