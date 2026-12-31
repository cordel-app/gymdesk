// #4833 — the lines of an expense and of a recurring expense's template: one shape, one set of
// rules and one writer for both tables, plus the supplier either of them may name.
import type { Response } from 'express';
import { MAX_AMOUNT_CENTS, expenseLineAmounts, expenseTotalCents, type ExpenseLineAmounts } from '../domain/expenseAmounts';
import { EXPENSE_PAYMENT_METHODS } from '../domain/expenseList';
import { db, type Tx } from '../infra/db';
import { z } from '../infra/validate';

/** Which table the lines are in, and the column that names what they belong to. Never a request's text. */
export interface ExpenseLineTable {
  readonly table: 'expense_lines' | 'recurring_expense_lines';
  readonly owner: 'expense_id' | 'recurring_expense_id';
}
export const EXPENSE_LINES: ExpenseLineTable = { table: 'expense_lines', owner: 'expense_id' };
export const RECURRING_EXPENSE_LINES: ExpenseLineTable = { table: 'recurring_expense_lines', owner: 'recurring_expense_id' };

// ─── Request shapes ──────────────────────────────────────────────────────────

/** A number, or its text, with at most `decimals` decimals: refused when it has more, never rounded. */
export const decimal = (field: string, decimals: number, digits = 10) => {
  const message = `${field} must be a number from 0 with at most ${decimals} decimals`;
  return z.union([z.string(), z.number()], { message })
    .transform((v) => String(v).trim())
    .refine((v) => new RegExp(`^\\d{1,${digits}}(\\.\\d{1,${decimals}})?$`).test(v), message);
};
const percent = (field: string) => decimal(field, 2, 3).refine((v) => Number(v) <= 100, `${field} must be between 0 and 100`);
export const day = (field: string) => z.string({ message: `${field} must be a date (YYYY-MM-DD)` }).date(`${field} must be a date (YYYY-MM-DD)`);
const text = (field: string, max: number) => z.string({ message: `${field} must be text` }).trim()
  .max(max, `${field} must be at most ${max} characters`);
export const optionalText = (field: string, max: number) => text(field, max).nullish()
  .transform((v) => (v === undefined ? undefined : v || null));
export const requiredText = (field: string, max: number) => z.string({ message: `${field} is required` }).trim()
  .min(1, `${field} is required`).max(max, `${field} must be at most ${max} characters`);

const lineShape = z.object({
  id: z.number().int().positive().optional(),
  description: requiredText('description', 500),
  category_id: z.number({ message: 'category_id must be a category id' }).int().positive().nullish(),
  quantity: decimal('quantity', 3, 9).refine((v) => Number(v) > 0, 'quantity must be greater than 0').default('1'),
  unit_price: decimal('unit_price', 4),
  discount_percent: percent('discount_percent').default('0'),
  tax_rate: percent('tax_rate'),
  // Never assumed: a line with tax says how much of it is deductible.
  deductible_tax_rate: percent('deductible_tax_rate').optional(),
}).superRefine((line, ctx) => {
  if (line.deductible_tax_rate === undefined && Number(line.tax_rate) > 0) {
    ctx.addIssue({ code: 'custom', message: 'deductible_tax_rate is required on a line with tax' });
  }
}).transform((line) => {
  const input = { ...line, deductible_tax_rate: line.deductible_tax_rate ?? '0' };
  return { ...input, category_id: line.category_id ?? null, ...expenseLineAmounts(input) };
});
export type ExpenseLineBody = z.infer<typeof lineShape>;

export const linesField = z.array(lineShape, { message: 'lines must be a list' })
  .min(1, 'An expense needs at least one line').max(200, 'An expense has at most 200 lines')
  .refine((lines) => expenseTotalCents(lines) <= MAX_AMOUNT_CENTS, 'The total of the expense is too large');

// ─── Reads ───────────────────────────────────────────────────────────────────

/** The names of the categories of each owner's lines, in line order. */
export async function loadCategoryNames(lines: ExpenseLineTable, gymId: string, ids: number[]): Promise<Map<number, string[]>> {
  const names = new Map<number, string[]>(ids.map((id) => [id, []]));
  if (ids.length === 0) return names;
  const { rows } = await db.query<{ owner_id: number; name: string }>(
    `SELECT l.${lines.owner} AS owner_id, c.name FROM ${lines.table} l
       JOIN expense_categories c ON c.id = l.category_id AND c.gym_id = l.gym_id
      WHERE l.gym_id = ? AND l.deleted_at IS NULL AND l.${lines.owner} IN (${ids.map(() => '?').join(', ')})
      ORDER BY l.${lines.owner}, l.position, l.id`, [gymId, ...ids]);
  for (const r of rows) {
    const list = names.get(r.owner_id)!;
    if (!list.includes(r.name)) list.push(r.name);
  }
  return names;
}

export async function loadLines(lines: ExpenseLineTable, gymId: string, ownerId: number): Promise<any[]> {
  const { rows } = await db.query<any>(
    `SELECT l.id, l.description, l.category_id, c.name AS category_name, l.quantity, l.unit_price, l.discount_percent,
            l.base_amount, l.tax_rate, l.tax_amount, l.deductible_tax_rate, l.deductible_tax_amount,
            l.created_at, l.created_by, l.modified_at, l.modified_by
       FROM ${lines.table} l LEFT JOIN expense_categories c ON c.id = l.category_id AND c.gym_id = l.gym_id
      WHERE l.gym_id = ? AND l.${lines.owner} = ? AND l.deleted_at IS NULL ORDER BY l.position, l.id`, [gymId, ownerId]);
  return rows;
}

// ─── Writes ──────────────────────────────────────────────────────────────────

/** A refused write: thrown inside the transaction, so nothing of it stays. */
export class Refusal extends Error {
  constructor(readonly status: number, message: string, readonly code?: string) { super(message); }
}
export const conflict = (code: string, message: string) => new Refusal(409, message, code);
export const notFound = () => new Refusal(404, 'Not found');

export function refuseOrNext(err: unknown, res: Response, next: (err: unknown) => void): void {
  if (err instanceof Refusal) res.status(err.status).json({ error: err.message, ...(err.code ? { code: err.code } : {}) });
  else next(err);
}

/** A supplier must be the gym's and active, unless it was already there. The row stays locked against a delete. */
export async function checkSupplier(tx: Tx, gymId: string, supplierId: number | null | undefined, held: number | null): Promise<void> {
  if (!supplierId || supplierId === held) return;
  const { rows } = await tx.query<{ status: string }>(
    'SELECT status FROM suppliers WHERE id = ? AND gym_id = ? AND deleted_at IS NULL FOR SHARE', [supplierId, gymId]);
  if (!rows[0]) throw new Refusal(400, `Supplier ${supplierId} does not exist`);
  if (rows[0].status !== 'active') throw new Refusal(400, `Supplier ${supplierId} is inactive`);
}
export const supplierField = z.number({ message: 'supplier_id must be a supplier id' }).int().positive().nullish();

export const paymentMethodField = z.enum(EXPENSE_PAYMENT_METHODS, { message: `payment_method must be one of: ${EXPENSE_PAYMENT_METHODS.join(', ')}` });
const TERMS_MESSAGE = 'payment_terms_days must be a whole number between 0 and 365';
export const paymentTermsField = z.number({ message: TERMS_MESSAGE }).int(TERMS_MESSAGE).min(0, TERMS_MESSAGE).max(365, TERMS_MESSAGE);

/** A category must be the gym's and active, unless the line already had it. The rows stay locked against a delete. */
export async function checkCategories(tx: Tx, gymId: string, lines: readonly ExpenseLineBody[], held: ReadonlyMap<number, number | null>): Promise<void> {
  const ids = [...new Set(lines.map((l) => l.category_id).filter((id): id is number => id !== null))];
  if (ids.length === 0) return;
  const { rows } = await tx.query<{ id: number; status: string }>(
    `SELECT id, status FROM expense_categories
      WHERE gym_id = ? AND deleted_at IS NULL AND id IN (${ids.map(() => '?').join(', ')}) ORDER BY id FOR SHARE`, [gymId, ...ids]);
  const status = new Map(rows.map((r) => [r.id, r.status]));
  for (const line of lines) {
    if (line.category_id === null) continue;
    const found = status.get(line.category_id);
    if (!found) throw new Refusal(400, `Expense category ${line.category_id} does not exist`);
    const kept = line.id !== undefined && held.get(line.id) === line.category_id;
    if (found !== 'active' && !kept) throw new Refusal(400, `Expense category ${line.category_id} is inactive`);
  }
}

const lineValues = (l: ExpenseLineBody, position: number) => [
  l.category_id, position, l.description, l.quantity, l.unit_price, l.discount_percent, l.base_amount,
  l.tax_rate, l.tax_amount, l.deductible_tax_rate, l.deductible_tax_amount,
];

export async function insertLine(tx: Tx, lines: ExpenseLineTable, gymId: string, ownerId: number, line: ExpenseLineBody, position: number, actor: string | null): Promise<void> {
  await tx.query(
    `INSERT INTO ${lines.table}
       (gym_id, ${lines.owner}, created_by, category_id, position, description, quantity, unit_price, discount_percent,
        base_amount, tax_rate, tax_amount, deductible_tax_rate, deductible_tax_amount)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [gymId, ownerId, actor, ...lineValues(line, position)]);
}

/** The request's list becomes its owner's lines: one with an id is updated, a new one added, a missing one removed. */
export async function replaceLines(tx: Tx, table: ExpenseLineTable, gymId: string, ownerId: number, lines: readonly ExpenseLineBody[], actor: string | null): Promise<void> {
  const { rows } = await tx.query<{ id: number; category_id: number | null }>(
    `SELECT id, category_id FROM ${table.table} WHERE gym_id = ? AND ${table.owner} = ? AND deleted_at IS NULL`, [gymId, ownerId]);
  const held = new Map(rows.map((r) => [r.id, r.category_id]));
  const kept = lines.flatMap((l) => (l.id === undefined ? [] : [l.id]));
  if (new Set(kept).size !== kept.length || kept.some((id) => !held.has(id))) {
    throw new Refusal(400, 'A line id is not one of this expense, or is repeated');
  }
  await checkCategories(tx, gymId, lines, held);
  const removed = rows.map((r) => r.id).filter((id) => !kept.includes(id));
  if (removed.length > 0) {
    await tx.query(
      `UPDATE ${table.table} SET deleted_at = UTC_TIMESTAMP(), deleted_by = ?
        WHERE gym_id = ? AND ${table.owner} = ? AND id IN (${removed.map(() => '?').join(', ')})`, [actor, gymId, ownerId, ...removed]);
  }
  for (const [position, line] of lines.entries()) {
    if (line.id === undefined) {
      await insertLine(tx, table, gymId, ownerId, line, position, actor);
    } else {
      await tx.query(
        `UPDATE ${table.table} SET category_id = ?, position = ?, description = ?, quantity = ?, unit_price = ?,
                discount_percent = ?, base_amount = ?, tax_rate = ?, tax_amount = ?, deductible_tax_rate = ?,
                deductible_tax_amount = ?, modified_at = UTC_TIMESTAMP(), modified_by = ?
          WHERE id = ? AND gym_id = ? AND ${table.owner} = ?`, [...lineValues(line, position), actor, line.id, gymId, ownerId]);
    }
  }
}

export const lineFacts = (l: ExpenseLineBody & ExpenseLineAmounts) => ({
  description: l.description, category_id: l.category_id, base_amount: l.base_amount, tax_amount: l.tax_amount,
  deductible_tax_amount: l.deductible_tax_amount,
});
