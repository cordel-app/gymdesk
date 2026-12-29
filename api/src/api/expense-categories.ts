// #4833 stage 1 — the categories a gym files its expenses under. Each gym owns its list.
import { Router } from 'express';
import { resolveRequestActor } from '../domain/auditActor';
import { EXPENSE_CATEGORY_STATUSES } from '../domain/expenseCategories';
import { recordAudit } from '../infra/audit';
import { db } from '../infra/db';
import { handleDupEntry } from '../infra/db-helpers';
import { getTenantContext, requireModuleWrite } from '../infra/tenantContext';
import { parseBody, parseQuery, z } from '../infra/validate';

export const expenseCategoriesRouter = Router();

const canWrite = requireModuleWrite('FINANCIALS');
const DUPLICATE = 'An expense category with this name already exists.';

const statusField = z.enum(EXPENSE_CATEGORY_STATUSES, { message: `status must be one of: ${EXPENSE_CATEGORY_STATUSES.join(', ')}` });
const nameField = z.string({ message: 'name is required' }).trim()
  .min(1, 'name is required').max(100, 'name must be at most 100 characters');

const createBody = z.object({ name: nameField, status: statusField.default('active') });
const updateBody = z.object({ name: nameField.optional(), status: statusField.optional() });

const SELECT = `SELECT id, gym_id, name, status, created_at, created_by, modified_at, modified_by
  FROM expense_categories`;

async function findCategory(gymId: string, id: unknown) {
  const { rows } = await db.query<any>(`${SELECT} WHERE id = ? AND gym_id = ? AND deleted_at IS NULL`, [id, gymId]);
  return rows[0] ?? null;
}

expenseCategoriesRouter.get('/', async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  const q = parseQuery(req, res, z.object({ status: statusField.optional() }));
  if (!q) return;
  try {
    const { rows } = await db.query(
      `${SELECT} WHERE gym_id = ? AND deleted_at IS NULL${q.status ? ' AND status = ?' : ''} ORDER BY name, id`,
      q.status ? [gymId, q.status] : [gymId]);
    res.json(rows);
  } catch (err) { next(err); }
});

expenseCategoriesRouter.post('/', canWrite, async (req, res, next) => {
  const ctx = getTenantContext(req);
  const body = parseBody(req, res, createBody);
  if (!body) return;
  try {
    const { insertId } = await db.query(
      'INSERT INTO expense_categories (gym_id, name, status, created_by) VALUES (?, ?, ?, ?)',
      [ctx.gymId, body.name, body.status, resolveRequestActor(ctx)]);
    recordAudit(req, { action: 'create', entityType: 'expense_category', entityId: insertId, entityName: body.name, next: body });
    res.status(201).json(await findCategory(ctx.gymId, insertId));
  } catch (err) { handleDupEntry(err, res, next, DUPLICATE); }
});

expenseCategoriesRouter.put('/:id', canWrite, async (req, res, next) => {
  const ctx = getTenantContext(req);
  const body = parseBody(req, res, updateBody);
  if (!body) return;
  try {
    const before = await findCategory(ctx.gymId, req.params.id);
    if (!before) return res.status(404).json({ error: 'Not found' });
    const after = { name: body.name ?? before.name, status: body.status ?? before.status };
    await db.query(
      `UPDATE expense_categories SET name = ?, status = ?, modified_at = UTC_TIMESTAMP(), modified_by = ?
        WHERE id = ? AND gym_id = ? AND deleted_at IS NULL`,
      [after.name, after.status, resolveRequestActor(ctx), before.id, ctx.gymId]);
    recordAudit(req, {
      action: 'update', entityType: 'expense_category', entityId: before.id, entityName: after.name,
      previous: { name: before.name, status: before.status }, next: after,
    });
    res.json(await findCategory(ctx.gymId, before.id));
  } catch (err) { handleDupEntry(err, res, next, DUPLICATE); }
});

// A category an expense, a recurring expense or a supplier uses is made inactive instead: they keep reading it.
expenseCategoriesRouter.delete('/:id', canWrite, async (req, res, next) => {
  const ctx = getTenantContext(req);
  const actor = resolveRequestActor(ctx);
  try {
    const outcome = await db.transaction(async (tx) => {
      const { rows } = await tx.query<{ id: number; name: string }>(
        'SELECT id, name FROM expense_categories WHERE id = ? AND gym_id = ? AND deleted_at IS NULL FOR UPDATE',
        [req.params.id, ctx.gymId]);
      if (!rows[0]) return { status: 404 as const };
      const { rows: used } = await tx.query(
        `SELECT 1 FROM expense_lines l JOIN expenses e ON e.id = l.expense_id AND e.gym_id = l.gym_id
          WHERE l.gym_id = ? AND l.category_id = ? AND l.deleted_at IS NULL AND e.deleted_at IS NULL LIMIT 1`,
        [ctx.gymId, rows[0].id]);
      const { rows: recurring } = await tx.query(
        `SELECT 1 FROM recurring_expense_lines l JOIN recurring_expenses r ON r.id = l.recurring_expense_id AND r.gym_id = l.gym_id
          WHERE l.gym_id = ? AND l.category_id = ? AND l.deleted_at IS NULL AND r.deleted_at IS NULL LIMIT 1`,
        [ctx.gymId, rows[0].id]);
      const { rows: suppliers } = await tx.query(
        'SELECT 1 FROM suppliers WHERE gym_id = ? AND category_id = ? AND deleted_at IS NULL LIMIT 1', [ctx.gymId, rows[0].id]);
      if (used.length > 0 || recurring.length > 0 || suppliers.length > 0) return { status: 409 as const };
      await tx.query(
        'UPDATE expense_categories SET deleted_at = UTC_TIMESTAMP(), deleted_by = ? WHERE id = ? AND gym_id = ?',
        [actor, rows[0].id, ctx.gymId]);
      return { status: 204 as const, category: rows[0] };
    });
    if (outcome.status === 404) return res.status(404).json({ error: 'Not found' });
    if (outcome.status === 409) {
      return res.status(409).json({ error: 'This category is used by an expense, a recurring expense or a supplier. Make it inactive instead.', code: 'expense_category_in_use' });
    }
    recordAudit(req, { action: 'delete', entityType: 'expense_category', entityId: outcome.category.id, entityName: outcome.category.name });
    res.status(204).send();
  } catch (err) { next(err); }
});
