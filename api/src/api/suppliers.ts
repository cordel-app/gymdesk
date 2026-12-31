// #4828 stage 3 — Finance → Expenses → Suppliers: who the gym buys from. Deletes are logical.
import { Router } from 'express';
import { resolveRequestActor } from '../domain/auditActor';
import { EXPENSE_PAYMENT_METHODS } from '../domain/expenseList';
import { parseListSort } from '../domain/listSort';
import {
  SUPPLIER_COUNTRIES, SUPPLIER_CURRENCIES, SUPPLIER_SORT, SUPPLIER_STATUSES, SUPPLIER_TYPES,
  normalizeSupplierTaxId, normalizeWebsite, supplierAuditValues, supplierListFilterSql,
} from '../domain/suppliers';
import { recordAudit } from '../infra/audit';
import { db, type Tx } from '../infra/db';
import { getTenantContext, requireModuleWrite } from '../infra/tenantContext';
import { parseBody, parseQuery, z } from '../infra/validate';
import { supplierBankAccountsRouter } from './supplier-bank-accounts';

export const suppliersRouter = Router();

suppliersRouter.use('/:supplierId/bank-accounts', supplierBankAccountsRouter);

const canWrite = requireModuleWrite('FINANCIALS');

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

// ─── Request shapes ──────────────────────────────────────────────────────────

/** Optional text: left out keeps the value, blank or null clears it. */
const optionalText = (field: string, max: number) => z.string({ message: `${field} must be text` }).trim()
  .max(max, `${field} must be at most ${max} characters`)
  .nullish().transform((v) => (v === undefined ? undefined : v || null));
const optionalCode = (field: string, codes: readonly string[]) => optionalText(field, 10)
  .transform((v) => (v ? v.toUpperCase() : v))
  .refine((v) => !v || codes.includes(v), `${field} is not a supported code`);
const typeField = z.enum(SUPPLIER_TYPES, { message: `supplier_type must be one of: ${SUPPLIER_TYPES.join(', ')}` });
const statusField = z.enum(SUPPLIER_STATUSES, { message: `status must be one of: ${SUPPLIER_STATUSES.join(', ')}` });

const updateBody = z.object({
  supplier_type: typeField.optional(),
  name: z.string({ message: 'name is required' }).trim()
    .min(1, 'name is required').max(255, 'name must be at most 255 characters').optional(),
  legal_name: optionalText('legal_name', 255),
  tax_id: optionalText('tax_id', 50).transform((v) => (v ? normalizeSupplierTaxId(v) || null : v)),
  tax_country_code: optionalCode('tax_country_code', SUPPLIER_COUNTRIES),
  email: optionalText('email', 255)
    .refine((v) => !v || z.string().email().safeParse(v).success, 'email must be a valid email address'),
  phone: optionalText('phone', 50),
  website: optionalText('website', 255)
    .transform((v, ctx) => {
      if (!v) return v;
      const url = normalizeWebsite(v);
      if (url && url.length <= 255) return url;
      ctx.addIssue({ code: 'custom', message: 'website must be a valid web address' });
      return z.NEVER;
    }),
  address_line_1: optionalText('address_line_1', 255),
  address_line_2: optionalText('address_line_2', 255),
  postal_code: optionalText('postal_code', 20),
  city: optionalText('city', 100),
  region: optionalText('region', 100),
  country_code: optionalCode('country_code', SUPPLIER_COUNTRIES),
  category_id: z.number({ message: 'category_id must be a category id' }).int().positive().nullish(),
  default_payment_method: z.preprocess((v) => (v === '' ? null : v), z.enum(EXPENSE_PAYMENT_METHODS, {
    message: `default_payment_method must be one of: ${EXPENSE_PAYMENT_METHODS.join(', ')}`,
  }).nullish()),
  payment_terms_days: z.number({ message: 'payment_terms_days must be a whole number of days' })
    .int('payment_terms_days must be a whole number of days')
    .min(0, 'payment_terms_days must be between 0 and 365').max(365, 'payment_terms_days must be between 0 and 365').nullish(),
  currency_code: optionalCode('currency_code', SUPPLIER_CURRENCIES),
  notes: optionalText('notes', 5000),
  status: statusField.optional(),
});
const createBody = updateBody.required({ supplier_type: true, name: true });

const blankIsAbsent = <T extends z.ZodTypeAny>(schema: T) => z.preprocess((v) => (v === '' ? undefined : v), schema.optional());
const listQuery = z.object({
  q: z.string().trim().max(100).optional(),
  status: blankIsAbsent(statusField),
  supplier_type: blankIsAbsent(typeField),
  limit: z.coerce.number().int().min(1).max(MAX_LIMIT).default(DEFAULT_LIMIT),
  offset: z.coerce.number().int().min(0).default(0),
});

// ─── Reads ───────────────────────────────────────────────────────────────────

const SELECT = `SELECT s.id, s.supplier_type, s.name, s.legal_name, s.tax_id, s.tax_country_code, s.email, s.phone, s.website,
    s.address_line_1, s.address_line_2, s.postal_code, s.city, s.region, s.country_code, s.category_id, c.name AS category_name,
    s.default_payment_method, s.payment_terms_days, s.currency_code, s.notes, s.status, s.created_at, s.created_by, s.modified_at, s.modified_by
  FROM suppliers s LEFT JOIN expense_categories c ON c.id = s.category_id AND c.gym_id = s.gym_id`;

async function findSupplier(gymId: string, id: unknown) {
  const { rows } = await db.query<any>(`${SELECT} WHERE s.id = ? AND s.gym_id = ? AND s.deleted_at IS NULL`, [id, gymId]);
  return rows[0] ?? null;
}

suppliersRouter.get('/', async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  const q = parseQuery(req, res, listQuery);
  if (!q) return;
  try {
    const filter = supplierListFilterSql(q);
    const where = ['s.gym_id = ?', 's.deleted_at IS NULL', ...filter.clauses].join(' AND ');
    const params = [gymId, ...filter.params];
    const { orderBy } = parseListSort(req.query as Record<string, unknown>, SUPPLIER_SORT);
    const [{ rows: count }, { rows }] = await Promise.all([
      db.query<{ n: number }>(`SELECT COUNT(*) AS n FROM suppliers s WHERE ${where}`, params),
      // `limit` and `offset` are integers the schema validated.
      db.query(`${SELECT} WHERE ${where} ORDER BY ${orderBy} LIMIT ${q.limit} OFFSET ${q.offset}`, params),
    ]);
    res.json({ items: rows, total: Number(count[0].n), limit: q.limit, offset: q.offset });
  } catch (err) { next(err); }
});

// What the form's lists offer. The categories are the gym's expense categories, answered here
// because their own routes belong to the Expenses section, which has a flag of its own.
suppliersRouter.get('/options', async (req, res, next) => {
  try {
    const { rows } = await db.query(
      'SELECT id, name, status FROM expense_categories WHERE gym_id = ? AND deleted_at IS NULL ORDER BY name, id',
      [getTenantContext(req).gymId]);
    res.json({ countries: SUPPLIER_COUNTRIES, currencies: SUPPLIER_CURRENCIES, categories: rows });
  } catch (err) { next(err); }
});

suppliersRouter.get('/:id', async (req, res, next) => {
  try {
    const supplier = await findSupplier(getTenantContext(req).gymId, req.params.id);
    if (!supplier) return res.status(404).json({ error: 'Not found' });
    res.json(supplier);
  } catch (err) { next(err); }
});

// ─── Writes ──────────────────────────────────────────────────────────────────

/** What is wrong with the category, or null. It must be the gym's and active; the row stays locked against a delete. */
async function categoryError(tx: Tx, gymId: string, categoryId: number): Promise<string | null> {
  const { rows } = await tx.query<{ status: string }>(
    'SELECT status FROM expense_categories WHERE id = ? AND gym_id = ? AND deleted_at IS NULL FOR SHARE', [categoryId, gymId]);
  if (!rows[0]) return `Category ${categoryId} does not exist`;
  return rows[0].status === 'active' ? null : `Category ${categoryId} is inactive`;
}

const sentFields = (body: object) => Object.entries(body).filter(([, v]) => v !== undefined);

suppliersRouter.post('/', canWrite, async (req, res, next) => {
  const ctx = getTenantContext(req);
  const body = parseBody(req, res, createBody);
  if (!body) return;
  try {
    // The column names are the schema's keys, never the request's.
    const fields = sentFields(body);
    const outcome = await db.transaction(async (tx) => {
      const error = body.category_id ? await categoryError(tx, ctx.gymId, body.category_id) : null;
      if (error) return { error };
      const { insertId } = await tx.query(
        `INSERT INTO suppliers (gym_id, created_by, ${fields.map(([k]) => k).join(', ')})
         VALUES (?, ?, ${fields.map(() => '?').join(', ')})`,
        [ctx.gymId, resolveRequestActor(ctx), ...fields.map(([, v]) => v)]);
      return { id: insertId };
    });
    if (outcome.error !== undefined) return res.status(400).json({ error: outcome.error });
    recordAudit(req, {
      action: 'create', entityType: 'supplier', entityId: outcome.id, entityName: body.name,
      next: supplierAuditValues(Object.fromEntries(fields), body.supplier_type),
    });
    res.status(201).json(await findSupplier(ctx.gymId, outcome.id));
  } catch (err) { next(err); }
});

// A field the request leaves out keeps its value.
suppliersRouter.put('/:id', canWrite, async (req, res, next) => {
  const ctx = getTenantContext(req);
  const body = parseBody(req, res, updateBody);
  if (!body) return;
  try {
    const outcome = await db.transaction(async (tx) => {
      const { rows } = await tx.query<any>(
        'SELECT * FROM suppliers WHERE id = ? AND gym_id = ? AND deleted_at IS NULL FOR UPDATE', [req.params.id, ctx.gymId]);
      const before = rows[0];
      if (!before) return { status: 404 as const, error: 'Not found' };
      // A category made inactive since stays on the supplier that already has it.
      if (body.category_id && body.category_id !== before.category_id) {
        const error = await categoryError(tx, ctx.gymId, body.category_id);
        if (error) return { status: 400 as const, error };
      }
      const changed = sentFields(body).filter(([k, v]) => v !== before[k]);
      if (changed.length > 0) {
        await tx.query(
          `UPDATE suppliers SET ${changed.map(([k]) => `${k} = ?, `).join('')}modified_at = UTC_TIMESTAMP(), modified_by = ?
            WHERE id = ? AND gym_id = ?`, [...changed.map(([, v]) => v), resolveRequestActor(ctx), before.id, ctx.gymId]);
      }
      return { status: 200 as const, before, changed };
    });
    if (outcome.status !== 200) return res.status(outcome.status).json({ error: outcome.error });
    const { before, changed } = outcome;
    const supplier = await findSupplier(ctx.gymId, before.id);
    if (changed.length > 0) {
      const next = Object.fromEntries(changed);
      // An individual on either side of the change hides the tax id on both.
      const type = [before.supplier_type, next.supplier_type].includes('individual') ? 'individual' : before.supplier_type;
      recordAudit(req, {
        action: 'update', entityType: 'supplier', entityId: before.id, entityName: String(next.name ?? before.name),
        previous: supplierAuditValues(Object.fromEntries(changed.map(([k]) => [k, before[k]])), type),
        next: supplierAuditValues(next, type),
      });
    }
    res.json(supplier);
  } catch (err) { next(err); }
});

suppliersRouter.delete('/:id', canWrite, async (req, res, next) => {
  const ctx = getTenantContext(req);
  try {
    const supplier = await findSupplier(ctx.gymId, req.params.id);
    if (!supplier) return res.status(404).json({ error: 'Not found' });
    const { rowCount } = await db.query(
      'UPDATE suppliers SET deleted_at = UTC_TIMESTAMP(), deleted_by = ? WHERE id = ? AND gym_id = ? AND deleted_at IS NULL',
      [resolveRequestActor(ctx), supplier.id, ctx.gymId]);
    if (!rowCount) return res.status(404).json({ error: 'Not found' });
    recordAudit(req, { action: 'delete', entityType: 'supplier', entityId: supplier.id, entityName: supplier.name });
    res.status(204).send();
  } catch (err) { next(err); }
});
