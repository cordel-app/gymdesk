// #4833 stage 4 — Finance → Expenses → Expenses → Recurring Expenses: the templates of the
// expenses that repeat. The rules:
//  - a template is not an expense: it has no payments or documents of its own, and shows the ones
//    of the expenses generated from it;
//  - nothing generates an expense by itself: a person asks for the next occurrence, which is
//    created as a draft with a copy of the lines, and the template moves to the one after it;
//  - an occurrence is generated once, unless that expense was cancelled or deleted;
//  - an expense already generated never changes with its template.
// Every write locks the template row first, so two of them cannot both generate one occurrence.
import { Router } from 'express';
import type { Request, Response } from 'express';
import { resolveRequestActor } from '../domain/auditActor';
import { parseListSort } from '../domain/listSort';
import {
  RECURRING_EXPENSE_COLUMNS_SQL, RECURRING_EXPENSE_FREQUENCIES, RECURRING_EXPENSE_FROM_SQL, RECURRING_EXPENSE_MAX_DATE,
  RECURRING_EXPENSE_MAX_INTERVAL, RECURRING_EXPENSE_MIN_DATE, RECURRING_EXPENSE_SORT, RECURRING_EXPENSE_STATUSES,
  addDays, isOccurrence, occurrenceAfter, occurrenceFrom, recurringExpenseListFilterSql,
  type RecurringSchedule,
} from '../domain/recurringExpenses';
import { recordAudit } from '../infra/audit';
import { db, type Tx } from '../infra/db';
import { getTenantContext, requireModuleWrite } from '../infra/tenantContext';
import { parseBody, parseQuery, z } from '../infra/validate';
import {
  RECURRING_EXPENSE_LINES, Refusal, checkCategories, checkSupplier, conflict, day, insertLine, lineFacts, linesField, loadCategoryNames,
  loadLines, notFound, optionalText, refuseOrNext, replaceLines, requiredText, supplierField,
} from './expense-lines';

export const recurringExpensesRouter = Router();

const canWrite = requireModuleWrite('FINANCIALS');

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

// ─── Request shapes ──────────────────────────────────────────────────────────

const scheduleDay = (field: string) => day(field).refine(
  (v) => v >= RECURRING_EXPENSE_MIN_DATE && v <= RECURRING_EXPENSE_MAX_DATE,
  `${field} must be between ${RECURRING_EXPENSE_MIN_DATE} and ${RECURRING_EXPENSE_MAX_DATE}`);
const wholeNumber = (field: string, min: number, max: number) => {
  const message = `${field} must be a whole number between ${min} and ${max}`;
  return z.number({ message }).int(message).min(min, message).max(max, message);
};
const statusField = z.enum(RECURRING_EXPENSE_STATUSES, { message: `status must be one of: ${RECURRING_EXPENSE_STATUSES.join(', ')}` });

const updateBody = z.object({
  number: optionalText('number', 100),
  name: requiredText('name', 255).optional(),
  supplier_id: supplierField,
  status: statusField.optional(),
  frequency: z.enum(RECURRING_EXPENSE_FREQUENCIES, { message: `frequency must be one of: ${RECURRING_EXPENSE_FREQUENCIES.join(', ')}` }).optional(),
  interval_count: wholeNumber('interval_count', 1, RECURRING_EXPENSE_MAX_INTERVAL).optional(),
  start_date: scheduleDay('start_date').optional(),
  // Left out or null, it is worked out from the schedule.
  next_occurrence_date: scheduleDay('next_occurrence_date').nullish(),
  end_date: scheduleDay('end_date').nullish(),
  payment_terms_days: wholeNumber('payment_terms_days', 0, 365).nullish(),
  notes: optionalText('notes', 5000),
  lines: linesField.optional(),
});
const createBody = updateBody.required({ name: true, frequency: true, start_date: true, lines: true });

const generateBody = z.object({ occurrence_date: day('occurrence_date') });

const blankIsAbsent = <T extends z.ZodTypeAny>(schema: T) => z.preprocess((v) => (v === '' ? undefined : v), schema.optional());
const listQuery = z.object({
  q: z.string().trim().max(100).optional(),
  status: blankIsAbsent(statusField),
  category_id: blankIsAbsent(z.coerce.number().int().positive()),
  limit: z.coerce.number().int().min(1).max(MAX_LIMIT).default(DEFAULT_LIMIT),
  offset: z.coerce.number().int().min(0).default(0),
});

// ─── Reads ───────────────────────────────────────────────────────────────────

const shown = (row: any) => ({ ...row, finished: Boolean(row.finished) });

/** Its payments and documents are those of the live expenses generated from it, each naming its expense. */
async function loadRecurringExpense(gymId: string, id: unknown) {
  const { rows } = await db.query<any>(
    `SELECT ${RECURRING_EXPENSE_COLUMNS_SQL}, r.notes, r.created_at, r.created_by, r.modified_at, r.modified_by
       ${RECURRING_EXPENSE_FROM_SQL} WHERE r.id = ? AND r.gym_id = ? AND r.deleted_at IS NULL`, [gymId, gymId, id, gymId]);
  if (!rows[0]) return null;
  const recurring = shown(rows[0]);
  const ofGenerated = 'e.gym_id = ? AND e.recurring_expense_id = ? AND e.deleted_at IS NULL';
  const [names, lines, { rows: payments }, { rows: documents }] = await Promise.all([
    loadCategoryNames(RECURRING_EXPENSE_LINES, gymId, [recurring.id]),
    loadLines(RECURRING_EXPENSE_LINES, gymId, recurring.id),
    db.query<any>(
      `SELECT p.id, p.expense_id, DATE_FORMAT(e.occurrence_date, '%Y-%m-%d') AS occurrence_date,
              DATE_FORMAT(p.payment_date, '%Y-%m-%d') AS payment_date, p.amount, p.payment_method, p.reference
         FROM expense_payments p JOIN expenses e ON e.id = p.expense_id AND e.gym_id = p.gym_id
        WHERE ${ofGenerated} AND p.deleted_at IS NULL ORDER BY p.payment_date DESC, p.id DESC`, [gymId, recurring.id]),
    db.query<any>(
      `SELECT d.id, d.expense_id, DATE_FORMAT(e.occurrence_date, '%Y-%m-%d') AS occurrence_date,
              d.document_type, d.file_name, d.content_type, d.size_bytes, d.created_at, d.created_by
         FROM expense_documents d JOIN expenses e ON e.id = d.expense_id AND e.gym_id = d.gym_id
        WHERE ${ofGenerated} AND d.deleted_at IS NULL ORDER BY d.id DESC`, [gymId, recurring.id]),
  ]);
  return { ...recurring, categories: names.get(recurring.id), lines, payments, documents };
}

recurringExpensesRouter.get('/', async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  const q = parseQuery(req, res, listQuery);
  if (!q) return;
  try {
    const filter = recurringExpenseListFilterSql(q);
    const where = ['r.gym_id = ?', 'r.deleted_at IS NULL', ...filter.clauses].join(' AND ');
    const params = [gymId, ...filter.params];
    const { orderBy } = parseListSort(req.query as Record<string, unknown>, RECURRING_EXPENSE_SORT);
    const [{ rows: count }, { rows }] = await Promise.all([
      db.query<{ n: number }>(`SELECT COUNT(*) AS n FROM recurring_expenses r WHERE ${where}`, params),
      // `limit` and `offset` are integers the schema validated.
      db.query<any>(
        `SELECT ${RECURRING_EXPENSE_COLUMNS_SQL} ${RECURRING_EXPENSE_FROM_SQL} WHERE ${where}
          ORDER BY ${orderBy} LIMIT ${q.limit} OFFSET ${q.offset}`, [gymId, gymId, ...params]),
    ]);
    const names = await loadCategoryNames(RECURRING_EXPENSE_LINES, gymId, rows.map((r) => r.id));
    res.json({
      items: rows.map((r) => ({ ...shown(r), categories: names.get(r.id) })),
      total: Number(count[0].n), limit: q.limit, offset: q.offset,
    });
  } catch (err) { next(err); }
});

recurringExpensesRouter.get('/:id', async (req, res, next) => {
  try {
    const recurring = await loadRecurringExpense(getTenantContext(req).gymId, req.params.id);
    if (!recurring) return res.status(404).json({ error: 'Not found' });
    res.json(recurring);
  } catch (err) { next(err); }
});

// ─── Writes ──────────────────────────────────────────────────────────────────

interface LockedTemplate extends RecurringSchedule {
  id: number;
  name: string;
  status: string;
  supplier_id: number | null;
  next_occurrence_date: string;
  end_date: string | null;
  payment_terms_days: number | null;
}

async function lockTemplate(tx: Tx, gymId: string, id: unknown): Promise<LockedTemplate> {
  const { rows } = await tx.query<LockedTemplate>(
    `SELECT id, name, status, supplier_id, frequency, interval_count, DATE_FORMAT(start_date, '%Y-%m-%d') AS start_date,
            DATE_FORMAT(next_occurrence_date, '%Y-%m-%d') AS next_occurrence_date, DATE_FORMAT(end_date, '%Y-%m-%d') AS end_date,
            payment_terms_days
       FROM recurring_expenses WHERE id = ? AND gym_id = ? AND deleted_at IS NULL FOR UPDATE`, [id, gymId]);
  if (!rows[0]) throw notFound();
  return rows[0];
}

/**
 * The next occurrence of a schedule about to be saved: the date asked for, which must be one of
 * its own, or else the first one from `from` on.
 */
function resolveNext(schedule: RecurringSchedule, endDate: string | null, asked: string | null | undefined, from: string): string {
  if (endDate !== null && endDate < schedule.start_date) throw new Refusal(400, 'end_date cannot be before start_date', 'recurring_expense_end_before_start');
  if (!asked) return occurrenceFrom(schedule, from);
  if (!isOccurrence(schedule, asked)) {
    throw new Refusal(400, 'next_occurrence_date is not one of the dates of the schedule', 'recurring_expense_off_schedule');
  }
  return asked;
}

const auditOf = (recurring: { id: number; name: string }) => ({
  entityType: 'recurring_expense' as const, entityId: recurring.id, entityName: recurring.name,
});

recurringExpensesRouter.post('/', canWrite, async (req, res, next) => {
  const ctx = getTenantContext(req);
  const actor = resolveRequestActor(ctx);
  const body = parseBody(req, res, createBody);
  if (!body) return;
  if (body.lines.some((l) => l.id !== undefined)) return res.status(400).json({ error: 'A new recurring expense has no line ids' });
  try {
    const schedule: RecurringSchedule = { start_date: body.start_date, frequency: body.frequency, interval_count: body.interval_count ?? 1 };
    const nextDate = resolveNext(schedule, body.end_date ?? null, body.next_occurrence_date, body.start_date);
    const id = await db.transaction(async (tx) => {
      await checkSupplier(tx, ctx.gymId, body.supplier_id, null);
      await checkCategories(tx, ctx.gymId, body.lines, new Map());
      const { insertId } = await tx.query(
        `INSERT INTO recurring_expenses
           (gym_id, number, name, supplier_id, status, frequency, interval_count, start_date, next_occurrence_date, end_date,
            payment_terms_days, notes, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [ctx.gymId, body.number ?? null, body.name, body.supplier_id ?? null, body.status ?? 'active', schedule.frequency,
          schedule.interval_count, schedule.start_date, nextDate, body.end_date ?? null, body.payment_terms_days ?? null, body.notes ?? null, actor]);
      for (const [position, line] of body.lines.entries()) {
        await insertLine(tx, RECURRING_EXPENSE_LINES, ctx.gymId, insertId, line, position, actor);
      }
      return insertId;
    });
    recordAudit(req, {
      action: 'create', ...auditOf({ id, name: body.name }),
      next: { ...body, next_occurrence_date: nextDate, lines: body.lines.map(lineFacts) },
    });
    res.status(201).json(await loadRecurringExpense(ctx.gymId, id));
  } catch (err) { refuseOrNext(err, res, next); }
});

// A field the request leaves out keeps its value; `lines`, when sent, is the whole list.
recurringExpensesRouter.put('/:id', canWrite, async (req, res, next) => {
  const ctx = getTenantContext(req);
  const actor = resolveRequestActor(ctx);
  const body = parseBody(req, res, updateBody);
  if (!body) return;
  try {
    const saved = await db.transaction(async (tx) => {
      const before = await lockTemplate(tx, ctx.gymId, req.params.id);
      const schedule: RecurringSchedule = {
        start_date: body.start_date ?? before.start_date,
        frequency: body.frequency ?? before.frequency,
        interval_count: body.interval_count ?? before.interval_count,
      };
      const endDate = body.end_date === undefined ? before.end_date : body.end_date;
      const { lines, ...rest } = body;
      const header = { ...rest, next_occurrence_date: resolveNext(schedule, endDate, body.next_occurrence_date, before.next_occurrence_date) };
      await checkSupplier(tx, ctx.gymId, body.supplier_id, before.supplier_id);
      // The column names are the schema's keys, never the request's.
      const fields = Object.entries(header).filter(([, v]) => v !== undefined);
      await tx.query(
        `UPDATE recurring_expenses SET ${fields.map(([k]) => `${k} = ?, `).join('')}modified_at = UTC_TIMESTAMP(), modified_by = ?
          WHERE id = ? AND gym_id = ?`, [...fields.map(([, v]) => v), actor, before.id, ctx.gymId]);
      if (lines) await replaceLines(tx, RECURRING_EXPENSE_LINES, ctx.gymId, before.id, lines, actor);
      const previous = Object.fromEntries(fields.filter(([k]) => k in before).map(([k]) => [k, before[k as keyof LockedTemplate]]));
      return { id: before.id, name: body.name ?? before.name, previous, next: { ...Object.fromEntries(fields), ...(lines ? { lines: lines.map(lineFacts) } : {}) } };
    });
    recordAudit(req, { action: 'update', ...auditOf(saved), previous: saved.previous, next: saved.next });
    res.json(await loadRecurringExpense(ctx.gymId, saved.id));
  } catch (err) { refuseOrNext(err, res, next); }
});

// The expenses generated from it stay as they are.
recurringExpensesRouter.delete('/:id', canWrite, async (req, res, next) => {
  const ctx = getTenantContext(req);
  try {
    const deleted = await db.transaction(async (tx) => {
      const template = await lockTemplate(tx, ctx.gymId, req.params.id);
      await tx.query(
        'UPDATE recurring_expenses SET deleted_at = UTC_TIMESTAMP(), deleted_by = ? WHERE id = ? AND gym_id = ?',
        [resolveRequestActor(ctx), template.id, ctx.gymId]);
      return template;
    });
    recordAudit(req, { action: 'delete', ...auditOf(deleted) });
    res.status(204).send();
  } catch (err) { refuseOrNext(err, res, next); }
});

/** Creates the draft of one occurrence, with the amounts the template's lines have now. */
async function generateExpense(tx: Tx, gymId: string, template: LockedTemplate, actor: string | null): Promise<number> {
  const date = template.next_occurrence_date;
  const dueDate = template.payment_terms_days === null ? null : addDays(date, template.payment_terms_days);
  const { insertId } = await tx.query(
    `INSERT INTO expenses (gym_id, name, supplier_id, recurring_expense_id, occurrence_date, issue_date, due_date, status, created_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'draft', ?)`,
    [gymId, template.name, template.supplier_id, template.id, date, date, dueDate, actor]);
  await tx.query(
    `INSERT INTO expense_lines
       (gym_id, expense_id, created_by, category_id, position, description, quantity, unit_price, discount_percent,
        base_amount, tax_rate, tax_amount, deductible_tax_rate, deductible_tax_amount)
     SELECT gym_id, ?, ?, category_id, position, description, quantity, unit_price, discount_percent,
            base_amount, tax_rate, tax_amount, deductible_tax_rate, deductible_tax_amount
       FROM recurring_expense_lines
      WHERE gym_id = ? AND recurring_expense_id = ? AND deleted_at IS NULL ORDER BY position, id`,
    [insertId, actor, gymId, template.id]);
  return insertId;
}

// The request names the occurrence it was shown, so asking twice never generates the next one too.
recurringExpensesRouter.post('/:id/generate', canWrite, async (req: Request, res: Response, next) => {
  const ctx = getTenantContext(req);
  const actor = resolveRequestActor(ctx);
  const body = parseBody(req, res, generateBody);
  if (!body) return;
  try {
    const done = await db.transaction(async (tx) => {
      const template = await lockTemplate(tx, ctx.gymId, req.params.id);
      const date = template.next_occurrence_date;
      if (template.status !== 'active') throw conflict('recurring_expense_inactive', 'An inactive recurring expense generates nothing.');
      if (template.end_date !== null && date > template.end_date) {
        throw conflict('recurring_expense_finished', 'This recurring expense has no occurrences left.');
      }
      if (body.occurrence_date !== date) throw conflict('recurring_expense_moved', `The next occurrence is now ${date}.`);
      const { rows: generated } = await tx.query(
        `SELECT 1 FROM expenses WHERE gym_id = ? AND recurring_expense_id = ? AND occurrence_date = ?
            AND deleted_at IS NULL AND status <> 'cancelled' LIMIT 1`, [ctx.gymId, template.id, date]);
      if (generated.length > 0) throw conflict('recurring_expense_already_generated', `The expense of ${date} already exists.`);
      const expenseId = await generateExpense(tx, ctx.gymId, template, actor);
      const nextDate = occurrenceAfter(template, date);
      await tx.query(
        `UPDATE recurring_expenses SET next_occurrence_date = ?, modified_at = UTC_TIMESTAMP(), modified_by = ?
          WHERE id = ? AND gym_id = ?`, [nextDate, actor, template.id, ctx.gymId]);
      return { template, expenseId, date, nextDate };
    });
    const { template, expenseId, date, nextDate } = done;
    recordAudit(req, {
      action: 'generate', ...auditOf(template),
      previous: { next_occurrence_date: date }, next: { next_occurrence_date: nextDate, expense_id: expenseId },
    });
    recordAudit(req, {
      action: 'create', entityType: 'expense', entityId: expenseId, entityName: template.name,
      next: { recurring_expense_id: template.id, occurrence_date: date, status: 'draft' },
    });
    res.status(201).json({ expense_id: expenseId, recurring_expense: await loadRecurringExpense(ctx.gymId, template.id) });
  } catch (err) { refuseOrNext(err, res, next); }
});
