/**
 * #4828 stage 4 — a supplier's bank accounts, under `/suppliers/:supplierId/bank-accounts`.
 *
 * The full IBAN is stored encrypted and leaves the API only through `POST /:id/reveal`; every other
 * answer, the audit log included, has its last four digits. Each action writes its audit row in its
 * own transaction, so none happens without one. Deletes are physical.
 */
import { Router, type Request } from 'express';
import { resolveRequestActor } from '../domain/auditActor';
import { isValidBic, isValidIban, normalizeIban } from '../domain/iban';
import { recordAuditIn } from '../infra/audit';
import { db, type Tx } from '../infra/db';
import { holdGymKey, openIban, sealIban } from '../infra/gym-encryption-keys';
import { getTenantContext, requireModuleWrite, requireRole } from '../infra/tenantContext';
import { parseBody, z } from '../infra/validate';

export const supplierBankAccountsRouter = Router({ mergeParams: true });

const canWrite = requireModuleWrite('FINANCIALS');
const canReveal = requireRole('admin', 'accountant');

// ─── Request shapes ──────────────────────────────────────────────────────────

const ibanField = z.string({ message: 'iban is required' }).max(64, 'The IBAN is not valid. Check its digits.')
  .transform(normalizeIban).refine(isValidIban, 'The IBAN is not valid. Check its digits.');
const updateBody = z.object({
  account_holder: z.string({ message: 'account_holder is required' }).trim()
    .min(1, 'account_holder is required').max(255, 'account_holder must be at most 255 characters').optional(),
  iban: ibanField.optional(),
  bic: z.string({ message: 'bic must be text' }).max(20, 'The BIC is not valid.').nullish()
    .transform((v) => (v ? v.replace(/\s+/g, '').toUpperCase() || null : v === undefined ? undefined : null))
    .refine((v) => !v || isValidBic(v), 'The BIC is not valid.'),
  notes: z.string({ message: 'notes must be text' }).trim().max(500, 'notes must be at most 500 characters').nullish()
    .transform((v) => (v === undefined ? undefined : v || null)),
  is_primary: z.boolean({ message: 'is_primary must be true or false' }).optional(),
});
const createBody = updateBody.required({ account_holder: true, iban: true });
const verifyBody = z.object({ iban: ibanField });

// ─── Rows ────────────────────────────────────────────────────────────────────

interface AccountRow {
  id: number;
  gym_id: string;
  supplier_id: number;
  account_holder: string;
  iban_encrypted: string;
  iban_key_version: number;
  iban_last4: string;
  bic: string | null;
  notes: string | null;
  is_primary: number;
  verification_status: 'not_verified' | 'verified' | 'failed';
}

/** What an answer carries: never the encrypted IBAN. */
const SELECT = `SELECT id, supplier_id, account_holder, iban_last4, bic, notes, is_primary, verification_status, verification_checked_at,
    verification_checked_by, last_viewed_at, last_viewed_by, created_at, created_by, modified_at, modified_by
  FROM supplier_bank_accounts`;

const present = (row: any) => ({ ...row, is_primary: !!row.is_primary });

async function readAccount(on: Pick<Tx, 'query'>, gymId: string, id: number) {
  const { rows } = await on.query<any>(`${SELECT} WHERE id = ? AND gym_id = ?`, [id, gymId]);
  return present(rows[0]);
}

class NotFound extends Error {
  readonly status = 404;
  constructor() { super('Not found'); }
}

async function findSupplierId(on: Pick<Tx, 'query'>, req: Request, lock: '' | 'FOR UPDATE' = ''): Promise<number> {
  const { rows } = await on.query<{ id: number }>(
    `SELECT id FROM suppliers WHERE id = ? AND gym_id = ? AND deleted_at IS NULL ${lock}`,
    [req.params.supplierId, getTenantContext(req).gymId]);
  if (!rows[0]) throw new NotFound();
  return rows[0].id;
}

/** The account, with its supplier locked first: every write of one supplier's accounts goes one after another. */
async function lockAccount(tx: Tx, req: Request): Promise<AccountRow> {
  const supplierId = await findSupplierId(tx, req, 'FOR UPDATE');
  const { rows } = await tx.query<AccountRow>(
    'SELECT * FROM supplier_bank_accounts WHERE id = ? AND supplier_id = ? AND gym_id = ? FOR UPDATE',
    [req.params.id, supplierId, getTenantContext(req).gymId]);
  if (!rows[0]) throw new NotFound();
  return rows[0];
}

/** Notes are free text, so the audit log only says whether there are any (#4883). */
const auditNotes = (notes: string | null) => (notes ? '[hidden]' : null);

const readIban = (tx: Tx, row: AccountRow) => openIban(
  tx, { gymId: row.gym_id, supplierId: row.supplier_id, last4: row.iban_last4 },
  { encrypted: row.iban_encrypted, version: row.iban_key_version });

const audit = (tx: Tx, req: Request, action: string, row: Pick<AccountRow, 'id' | 'account_holder' | 'iban_last4'>, values: { previous?: object; next?: object } = {}) =>
  recordAuditIn(tx, req, {
    action, entityType: 'supplier_bank_account', entityId: row.id, ...values,
    // `audit_logs.entity_name` holds 255 characters, as the account holder does.
    entityName: `${row.account_holder.slice(0, 240)} ····${row.iban_last4}`,
  });

/** Takes the primary mark off the supplier's other account, which the unique index requires first. */
async function clearPrimary(tx: Tx, req: Request, supplierId: number): Promise<void> {
  const { gymId } = getTenantContext(req);
  const { rows } = await tx.query<AccountRow>(
    'SELECT * FROM supplier_bank_accounts WHERE supplier_id = ? AND gym_id = ? AND is_primary = 1 FOR UPDATE', [supplierId, gymId]);
  if (!rows[0]) return;
  await tx.query(
    'UPDATE supplier_bank_accounts SET is_primary = 0, modified_at = UTC_TIMESTAMP(), modified_by = ? WHERE id = ? AND gym_id = ?',
    [resolveRequestActor(getTenantContext(req)), rows[0].id, gymId]);
  await audit(tx, req, 'update', rows[0], { previous: { is_primary: true }, next: { is_primary: false } });
}

// ─── Routes ──────────────────────────────────────────────────────────────────

supplierBankAccountsRouter.get('/', async (req, res, next) => {
  try {
    const supplierId = await findSupplierId(db, req);
    const { rows } = await db.query(
      `${SELECT} WHERE supplier_id = ? AND gym_id = ? ORDER BY is_primary DESC, id`, [supplierId, getTenantContext(req).gymId]);
    res.json({ items: rows.map(present) });
  } catch (err) { next(err); }
});

supplierBankAccountsRouter.post('/', canWrite, async (req, res, next) => {
  const ctx = getTenantContext(req);
  const body = parseBody(req, res, createBody);
  if (!body) return;
  try {
    const account = await db.transaction(async (tx) => {
      const supplierId = await findSupplierId(tx, req, 'FOR UPDATE');
      const actor = resolveRequestActor(ctx);
      const last4 = body.iban.slice(-4);
      const iban = await sealIban(tx, { gymId: ctx.gymId, supplierId, last4 }, body.iban, actor);
      if (body.is_primary) await clearPrimary(tx, req, supplierId);
      const values = { account_holder: body.account_holder, bic: body.bic ?? null, is_primary: !!body.is_primary };
      const notes = body.notes ?? null;
      const { insertId } = await tx.query(
        `INSERT INTO supplier_bank_accounts
           (gym_id, supplier_id, account_holder, iban_encrypted, iban_key_version, iban_last4, bic, notes, is_primary, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [ctx.gymId, supplierId, values.account_holder, iban.encrypted, iban.version, last4, values.bic, notes, values.is_primary ? 1 : 0, actor]);
      await audit(tx, req, 'create', { id: insertId, account_holder: values.account_holder, iban_last4: last4 },
        { next: { ...values, notes: auditNotes(notes), iban_last4: last4 } });
      return readAccount(tx, ctx.gymId, insertId);
    });
    res.status(201).json(account);
  } catch (err) { next(err); }
});

// A field the request leaves out keeps its value. Changing whose account it is, or which one,
// takes its verification away.
supplierBankAccountsRouter.put('/:id', canWrite, async (req, res, next) => {
  const ctx = getTenantContext(req);
  const body = parseBody(req, res, updateBody);
  if (!body) return;
  try {
    const account = await db.transaction(async (tx) => {
      // The key before any account: see the lock order in infra/gym-encryption-keys.ts.
      await findSupplierId(tx, req, 'FOR UPDATE');
      await holdGymKey(tx, ctx.gymId);
      const row = await lockAccount(tx, req);
      const actor = resolveRequestActor(ctx);
      const previous: Record<string, unknown> = {};
      const changed: Record<string, unknown> = {};
      const set: Record<string, unknown> = {};
      const change = (key: 'account_holder' | 'bic' | 'iban_last4' | 'verification_status', value: unknown) => {
        previous[key] = row[key];
        changed[key] = value;
        set[key] = value;
      };
      if (body.account_holder !== undefined && body.account_holder !== row.account_holder) change('account_holder', body.account_holder);
      if (body.bic !== undefined && body.bic !== row.bic) change('bic', body.bic);
      if (body.iban !== undefined && body.iban !== await readIban(tx, row)) {
        const last4 = body.iban.slice(-4);
        const iban = await sealIban(tx, { gymId: ctx.gymId, supplierId: row.supplier_id, last4 }, body.iban, actor);
        change('iban_last4', last4);
        // The last four digits may be the same ones, so the log says it in words.
        changed.iban = '[changed]';
        set.iban_encrypted = iban.encrypted;
        set.iban_key_version = iban.version;
      }
      if (Object.keys(set).length > 0 && row.verification_status !== 'not_verified') {
        change('verification_status', 'not_verified');
        set.verification_checked_at = null;
        set.verification_checked_by = null;
      }
      // After the verification check: notes say nothing about whose account it is.
      if (body.notes !== undefined && body.notes !== row.notes) {
        previous.notes = auditNotes(row.notes);
        changed.notes = body.notes && row.notes ? '[changed]' : auditNotes(body.notes);
        set.notes = body.notes;
      }
      if (body.is_primary !== undefined && body.is_primary !== !!row.is_primary) {
        if (body.is_primary) await clearPrimary(tx, req, row.supplier_id);
        previous.is_primary = !!row.is_primary;
        changed.is_primary = body.is_primary;
        set.is_primary = body.is_primary ? 1 : 0;
      }
      if (Object.keys(set).length > 0) {
        // The column names are the ones written above, never the request's.
        await tx.query(
          `UPDATE supplier_bank_accounts SET ${Object.keys(set).map((k) => `${k} = ?, `).join('')}modified_at = UTC_TIMESTAMP(), modified_by = ?
            WHERE id = ? AND gym_id = ?`, [...Object.values(set), actor, row.id, ctx.gymId]);
        await audit(tx, req, 'update', {
          id: row.id, account_holder: body.account_holder ?? row.account_holder, iban_last4: String(set.iban_last4 ?? row.iban_last4),
        }, { previous, next: changed });
      }
      return readAccount(tx, ctx.gymId, row.id);
    });
    res.json(account);
  } catch (err) { next(err); }
});

/**
 * Compares the IBAN typed from a document of the supplier's with the stored one, and keeps the
 * outcome: `verified` or `failed`. A mistyped IBAN fails its check digits first and is a 400.
 */
supplierBankAccountsRouter.post('/:id/verify', canWrite, async (req, res, next) => {
  const ctx = getTenantContext(req);
  const body = parseBody(req, res, verifyBody);
  if (!body) return;
  try {
    const account = await db.transaction(async (tx) => {
      const row = await lockAccount(tx, req);
      const actor = resolveRequestActor(ctx);
      const status = body.iban === await readIban(tx, row) ? 'verified' : 'failed';
      await tx.query(
        `UPDATE supplier_bank_accounts SET verification_status = ?, verification_checked_at = UTC_TIMESTAMP(), verification_checked_by = ?,
            modified_at = UTC_TIMESTAMP(), modified_by = ? WHERE id = ? AND gym_id = ?`, [status, actor, actor, row.id, ctx.gymId]);
      await audit(tx, req, 'verify', row, { previous: { verification_status: row.verification_status }, next: { verification_status: status } });
      return readAccount(tx, ctx.gymId, row.id);
    });
    res.json(account);
  } catch (err) { next(err); }
});

/** The full IBAN. It is answered only once its audit row and `last_viewed_*` are committed. */
supplierBankAccountsRouter.post('/:id/reveal', canReveal, async (req, res, next) => {
  const ctx = getTenantContext(req);
  try {
    const revealed = await db.transaction(async (tx) => {
      const row = await lockAccount(tx, req);
      const iban = await readIban(tx, row);
      await tx.query(
        'UPDATE supplier_bank_accounts SET last_viewed_at = UTC_TIMESTAMP(), last_viewed_by = ? WHERE id = ? AND gym_id = ?',
        [resolveRequestActor(ctx), row.id, ctx.gymId]);
      await audit(tx, req, 'reveal_iban', row);
      return { iban, account: await readAccount(tx, ctx.gymId, row.id) };
    });
    res.set('Cache-Control', 'no-store').json(revealed);
  } catch (err) { next(err); }
});

supplierBankAccountsRouter.delete('/:id', canWrite, async (req, res, next) => {
  const ctx = getTenantContext(req);
  try {
    await db.transaction(async (tx) => {
      const row = await lockAccount(tx, req);
      await tx.query('DELETE FROM supplier_bank_accounts WHERE id = ? AND gym_id = ?', [row.id, ctx.gymId]);
      await audit(tx, req, 'delete', row, {
        previous: {
          account_holder: row.account_holder, iban_last4: row.iban_last4, bic: row.bic, notes: auditNotes(row.notes), is_primary: !!row.is_primary,
          verification_status: row.verification_status,
        },
      });
    });
    res.status(204).send();
  } catch (err) { next(err); }
});
