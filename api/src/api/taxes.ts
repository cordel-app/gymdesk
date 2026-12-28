import { Router } from 'express';
import { resolveRequestActor } from '../domain/auditActor';
import { db } from '../infra/db';
import { getTenantContext, requireRole } from '../infra/tenantContext';
import { recordAudit } from '../infra/audit';
import { handleDupEntry } from '../infra/db-helpers';
import { requireFeatureEnabled } from '../infra/featureFlags';

export const taxesRouter = Router();

const SELECT = `
  SELECT
    tr.id,
    tr.gym_id,
    tr.name,
    tr.description,
    tr.rate_percent,
    tr.is_system,
    tr.is_default,
    tr.status,
    tr.deleted_at,
    tr.created_at,
    tr.created_by,
    tr.modified_at,
    tr.modified_by,
    tr.deleted_by
  FROM tax_rates tr
`;

const VALID_STATUSES = ['active', 'inactive'] as const;

// #3615 — the gym's default rate can only be replaced, never left without one:
// it cannot be deactivated or deleted while it is the default.
const DEFAULT_LOCKED = {
  error: 'default_tax_rate',
  message: 'The default tax rate cannot be deactivated or deleted. Make another tax rate the default first.',
};

async function isDefaultRate(gymId: string, id: string): Promise<boolean> {
  const { rows } = await db.query(
    'SELECT is_default FROM tax_rates WHERE id = ? AND gym_id = ? AND deleted_at IS NULL',
    [id, gymId],
  );
  return rows.length > 0 && Number(rows[0].is_default) === 1;
}

// ─── GET / ────────────────────────────────────────────────────────────────────

taxesRouter.get('/', async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  const status = typeof req.query.status === 'string' ? req.query.status : null;
  if (status && !VALID_STATUSES.includes(status as any)) {
    return res.status(400).json({ error: `status must be one of: ${VALID_STATUSES.join(', ')}` });
  }
  try {
    const params: unknown[] = [gymId];
    let sql = `${SELECT} WHERE tr.gym_id = ? AND tr.deleted_at IS NULL`;
    if (status) { sql += ' AND tr.status = ?'; params.push(status); }
    // #3932: the Name filter. A tax rate's name is not translated, so the base
    // column is its name in every language.
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    if (q) { sql += ' AND tr.name LIKE ?'; params.push(`%${q}%`); }
    sql += ' ORDER BY tr.is_default DESC, tr.is_system DESC, tr.name ASC';
    const { rows } = await db.query(sql, params);
    res.json(rows);
  } catch (err) { next(err); }
});

// ─── GET /:id ─────────────────────────────────────────────────────────────────

taxesRouter.get('/:id', async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  try {
    const { rows } = await db.query(
      `${SELECT} WHERE tr.id = ? AND tr.gym_id = ? AND tr.deleted_at IS NULL`,
      [req.params.id, gymId],
    );
    if (rows.length === 0) return res.status(404).json({ error: 'Not found' });
    res.json(rows[0]);
  } catch (err) { next(err); }
});

// ─── POST / — create custom tax rate ─────────────────────────────────────────

taxesRouter.post('/', requireRole('admin'), requireFeatureEnabled('finance.tax.taxes'), async (req, res, next) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  const actor = resolveRequestActor(ctx);
  const { name, rate_percent, status, description } = req.body;

  if (!name?.trim()) return res.status(400).json({ error: 'name is required' });
  const rate = parseFloat(rate_percent);
  if (isNaN(rate) || rate < 0 || rate > 100) {
    return res.status(400).json({ error: 'rate_percent must be a number between 0 and 100' });
  }
  if (status && !VALID_STATUSES.includes(status)) {
    return res.status(400).json({ error: `status must be one of: ${VALID_STATUSES.join(', ')}` });
  }

  try {
    const { insertId } = await db.query(
      `INSERT INTO tax_rates
         (gym_id, name, description, rate_percent, is_system, status,
          created_by)
       VALUES (?, ?, ?, ?, 0, ?, ?)`,
      [
        gymId, name.trim(), description?.trim() || null, rate, status || 'active',
        actor,
      ],
    );
    const { rows } = await db.query(`${SELECT} WHERE tr.id = ?`, [insertId]);
    recordAudit(req, {
      action: 'create',
      entityType: 'tax_rate',
      entityId: String(insertId),
      entityName: name.trim(),
      next: { name: name.trim(), rate_percent: rate, status: status || 'active', description: description ?? null },
    });
    res.status(201).json(rows[0]);
  } catch (err: any) {
    handleDupEntry(err, res, next, 'A tax rate with this name already exists.');
  }
});

// ─── PUT /:id ─────────────────────────────────────────────────────────────────

// Products and Membership Plans currently referencing this tax rate. Taxes are never
// snapshotted onto a Membership at instantiation time, so this is the full set of entities an
// edit can affect — Membership instances are deliberately not counted (see #388).
async function getTaxImpact(gymId: string, taxRateId: string) {
  const { rows } = await db.query<{ products: number; membership_plans: number }>(
    `SELECT
       (SELECT COUNT(*) FROM products      WHERE tax_rate_id = ? AND gym_id = ? AND deleted_at IS NULL) AS products,
       (SELECT COUNT(*) FROM membership_plans WHERE tax_rate_id = ? AND gym_id = ? AND deleted_at IS NULL) AS membership_plans`,
    [taxRateId, gymId, taxRateId, gymId],
  );
  return {
    products: Number(rows[0].products),
    membership_plans: Number(rows[0].membership_plans),
  };
}

taxesRouter.put('/:id', requireRole('admin'), requireFeatureEnabled('finance.tax.taxes'), async (req, res, next) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  const actor = resolveRequestActor(ctx);
  const { name, rate_percent, status, description, confirmImpact } = req.body;

  if (rate_percent !== undefined) {
    const rate = parseFloat(rate_percent);
    if (isNaN(rate) || rate < 0 || rate > 100) {
      return res.status(400).json({ error: 'rate_percent must be a number between 0 and 100' });
    }
  }
  if (status && !VALID_STATUSES.includes(status)) {
    return res.status(400).json({ error: `status must be one of: ${VALID_STATUSES.join(', ')}` });
  }

  try {
    const { rows: existing } = await db.query(
      'SELECT id, is_system, is_default FROM tax_rates WHERE id = ? AND gym_id = ? AND deleted_at IS NULL',
      [req.params.id, gymId],
    );
    if (existing.length === 0) return res.status(404).json({ error: 'Not found' });
    if (status === 'inactive' && Number(existing[0].is_default) === 1) {
      return res.status(409).json(DEFAULT_LOCKED);
    }

    // Determine the impact before persisting anything. A caller must explicitly confirm
    // (confirmImpact: true) once the count is non-zero — this can't be bypassed by only
    // sending the update fields, since the check runs unconditionally on every PUT.
    if (!confirmImpact) {
      const impact = await getTaxImpact(gymId, String(req.params.id));
      if (impact.products > 0 || impact.membership_plans > 0) {
        return res.status(409).json({ error: 'confirmation_required', impact });
      }
    }

    const { rowCount } = await db.query(
      `UPDATE tax_rates SET
         name                      = COALESCE(?, name),
         description               = COALESCE(?, description),
         rate_percent              = COALESCE(?, rate_percent),
         status                    = COALESCE(?, status),
         modified_at               = UTC_TIMESTAMP(),
         modified_by               = ?
       WHERE id = ? AND gym_id = ? AND deleted_at IS NULL`,
      [
        name?.trim() ?? null,
        description ?? null,
        rate_percent != null ? parseFloat(rate_percent) : null,
        status ?? null,
        actor,
        req.params.id,
        gymId,
      ],
    );
    if ((rowCount ?? 0) === 0) return res.status(404).json({ error: 'Not found' });

    const { rows } = await db.query(`${SELECT} WHERE tr.id = ? AND tr.gym_id = ?`, [req.params.id, gymId]);
    recordAudit(req, {
      action: 'update',
      entityType: 'tax_rate',
      entityId: String(req.params.id),
      entityName: rows[0]?.name,
      next: { name, rate_percent, status, description },
    });
    res.json(rows[0]);
  } catch (err: any) {
    handleDupEntry(err, res, next, 'A tax rate with this name already exists.');
  }
});

// ─── POST /:id/activate ───────────────────────────────────────────────────────

taxesRouter.post('/:id/activate', requireRole('admin'), requireFeatureEnabled('finance.tax.taxes'), async (req, res, next) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  const actor = resolveRequestActor(ctx);
  try {
    const { rowCount } = await db.query(
      `UPDATE tax_rates SET status = 'active', modified_at = UTC_TIMESTAMP(),
         modified_by = ?
       WHERE id = ? AND gym_id = ? AND deleted_at IS NULL`,
      [actor, req.params.id, gymId],
    );
    if ((rowCount ?? 0) === 0) return res.status(404).json({ error: 'Not found' });
    const { rows } = await db.query(`${SELECT} WHERE tr.id = ? AND tr.gym_id = ?`, [req.params.id, gymId]);
    recordAudit(req, { action: 'activate', entityType: 'tax_rate', entityId: String(req.params.id), entityName: rows[0]?.name });
    res.json(rows[0]);
  } catch (err) { next(err); }
});

// ─── POST /:id/default — make this rate the gym's one default (#3615) ────────
//
// Replaces the previous default in one transaction under the gym's row lock, so
// the gym never holds zero or two (`tax_rates_one_default` backstops the second).
// Only an active rate may become the default.

taxesRouter.post('/:id/default', requireRole('admin'), requireFeatureEnabled('finance.tax.taxes'), async (req, res, next) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  const actor = resolveRequestActor(ctx);
  try {
    let previous: { id: number; name: string } | null = null;
    let target: { id: number; name: string; status: string; is_default: number } | undefined;
    await db.transaction(async (tx) => {
      await tx.query('SELECT id FROM gyms WHERE id = ? FOR UPDATE', [gymId]);
      const { rows } = await tx.query(
        `SELECT id, name, status, is_default FROM tax_rates
          WHERE id = ? AND gym_id = ? AND deleted_at IS NULL FOR UPDATE`,
        [req.params.id, gymId],
      );
      target = rows[0];
      if (!target || target.status !== 'active' || Number(target.is_default) === 1) return;
      const { rows: prev } = await tx.query(
        `SELECT id, name FROM tax_rates
          WHERE gym_id = ? AND is_default = 1 AND deleted_at IS NULL FOR UPDATE`,
        [gymId],
      );
      previous = prev[0] ?? null;
      await tx.query(
        `UPDATE tax_rates SET is_default = 0, modified_at = UTC_TIMESTAMP(), modified_by = ?
          WHERE gym_id = ? AND is_default = 1`,
        [actor, gymId],
      );
      await tx.query(
        `UPDATE tax_rates SET is_default = 1, modified_at = UTC_TIMESTAMP(), modified_by = ?
          WHERE id = ? AND gym_id = ?`,
        [actor, req.params.id, gymId],
      );
    });
    if (!target) return res.status(404).json({ error: 'Not found' });
    if (target.status !== 'active') {
      return res.status(409).json({ error: 'tax_rate_inactive', message: 'Only an active tax rate can be the default.' });
    }
    const { rows } = await db.query(`${SELECT} WHERE tr.id = ? AND tr.gym_id = ?`, [req.params.id, gymId]);
    if (Number(target.is_default) !== 1) {
      const prev = previous as { id: number; name: string } | null;
      recordAudit(req, {
        action: 'set_default',
        entityType: 'tax_rate',
        entityId: String(req.params.id),
        entityName: rows[0]?.name,
        previous: { default_tax_rate: prev?.name ?? null },
        next: { default_tax_rate: rows[0]?.name },
      });
    }
    res.json(rows[0]);
  } catch (err) { next(err); }
});

// ─── POST /:id/deactivate ─────────────────────────────────────────────────────

taxesRouter.post('/:id/deactivate', requireRole('admin'), requireFeatureEnabled('finance.tax.taxes'), async (req, res, next) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  const actor = resolveRequestActor(ctx);
  try {
    if (await isDefaultRate(gymId, String(req.params.id))) return res.status(409).json(DEFAULT_LOCKED);
    const { rowCount } = await db.query(
      `UPDATE tax_rates SET status = 'inactive', modified_at = UTC_TIMESTAMP(),
         modified_by = ?
       WHERE id = ? AND gym_id = ? AND deleted_at IS NULL`,
      [actor, req.params.id, gymId],
    );
    if ((rowCount ?? 0) === 0) return res.status(404).json({ error: 'Not found' });
    const { rows } = await db.query(`${SELECT} WHERE tr.id = ? AND tr.gym_id = ?`, [req.params.id, gymId]);
    recordAudit(req, { action: 'deactivate', entityType: 'tax_rate', entityId: String(req.params.id), entityName: rows[0]?.name });
    res.json(rows[0]);
  } catch (err) { next(err); }
});

// ─── DELETE /:id — soft-delete custom tax rates only ─────────────────────────

taxesRouter.delete('/:id', requireRole('admin'), requireFeatureEnabled('finance.tax.taxes'), async (req, res, next) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  const actor = resolveRequestActor(ctx);
  try {
    const { rows: existing } = await db.query(
      'SELECT id, is_system, is_default, name FROM tax_rates WHERE id = ? AND gym_id = ? AND deleted_at IS NULL',
      [req.params.id, gymId],
    );
    if (existing.length === 0) return res.status(404).json({ error: 'Not found' });
    if (Number(existing[0].is_default) === 1) return res.status(409).json(DEFAULT_LOCKED);
    if (existing[0].is_system) return res.status(403).json({ error: 'System tax rates cannot be deleted.' });

    await db.query(
      `UPDATE tax_rates SET deleted_at = UTC_TIMESTAMP(), deleted_by = ?,
         modified_at = UTC_TIMESTAMP(), modified_by = ?
       WHERE id = ? AND gym_id = ? AND deleted_at IS NULL`,
      [actor, actor, req.params.id, gymId],
    );
    recordAudit(req, {
      action: 'delete',
      entityType: 'tax_rate',
      entityId: String(req.params.id),
      entityName: existing[0].name,
    });
    res.status(204).send();
  } catch (err) { next(err); }
});
