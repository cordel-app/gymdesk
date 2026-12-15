import { Request, Router } from 'express';
import { allocateGlobalSlug } from './entity-slugs';
import { resolvePlatformActor } from '../domain/auditActor';
import { db, Tx } from '../infra/db';
import { requireSuperadmin } from '../infra/tenantContext';
import { recordAudit } from '../infra/audit';
import {
  SUPPORTED_PAYMENT_PROVIDER_KEYS,
  describePaymentDeployment,
  isSupportedPaymentProviderKey,
} from '../payments';

/**
 * #636: Payment Providers as Cordel-level (platform-wide) configuration.
 *
 * Superadmin-only CRUD over the `payment_providers` catalogue (migration 175).
 * A row says *which* adapter a gym transacts through (`provider_key`, the key
 * `getPaymentProvider()` switches on) and never how to authenticate as it —
 * credentials stay in the API's environment, so nothing here is a secret.
 *
 * The catalogue has no `gym_id`: the tenant-scoped end of the relation is
 * `gyms.payment_provider_id` (NOT NULL), which `api/src/api/gyms.ts` sets from
 * `resolveDefaultPaymentProviderId()` when a gym is created and validates on
 * update. That is why deleting a provider gyms still point at is a 409 rather
 * than a soft-delete: the gym's field cannot be left empty.
 */
export const paymentProvidersRouter = Router();

/** Gym names listed in the edit warning / delete error — the dialog shows 20. */
const GYM_SAMPLE_LIMIT = 20;

const MAX_NAME_LENGTH = 120;
const MAX_DESCRIPTION_LENGTH = 500;
const STATUSES = ['active', 'inactive'] as const;

export interface ProviderRow {
  id: number;
  name: string;
  slug: string;
  provider_key: string;
  description: string | null;
  is_default: number;
  status: string;
  provider_fixed_fee: string | number;
  provider_percentage_fee: string | number;
  cordel_percentage_fee: string | number;
  created_at: string;
  created_by: string | null;
  modified_at: string | null;
  modified_by: string | null;
  deleted_at: string | null;
  deleted_by: string | null;
  gym_count: number;
}

export function shapeProvider(row: ProviderRow) {
  const { default_provider_key: _d, active_name_key: _n, ...rest } = row as any;
  return {
    ...rest,
    is_default: !!row.is_default,
    gym_count: Number(row.gym_count),
    // mysql2 answers a DECIMAL as a string; the API answers numbers.
    provider_fixed_fee: Number(row.provider_fixed_fee),
    provider_percentage_fee: Number(row.provider_percentage_fee),
    cordel_percentage_fee: Number(row.cordel_percentage_fee),
  };
}

/**
 * `gyms` rows are never hard-deleted, so a soft-deleted gym still holds the FK
 * and still blocks a provider delete. It is counted here for the same reason.
 */
const SELECT_PROVIDER = `
  SELECT p.*,
    (SELECT COUNT(*) FROM gyms g WHERE g.payment_provider_id = p.id) AS gym_count
  FROM payment_providers p
`;

// Express 5 types a route param as `string | string[]`; it is passed straight
// into the query's params, which is how every other router handles it.
export async function loadProvider(id: unknown) {
  const { rows } = await db.query<ProviderRow>(`${SELECT_PROVIDER} WHERE p.id = ?`, [id]);
  return rows[0] ?? null;
}

/** Gyms pointing at a provider — the count is exact, the names are capped. */
async function gymsUsingProvider(id: unknown) {
  const { rows: countRows } = await db.query<{ total: number }>(
    'SELECT COUNT(*) AS total FROM gyms WHERE payment_provider_id = ?',
    [id],
  );
  const { rows: names } = await db.query<{ id: string; name: string }>(
    // Constant limit, interpolated: mysql2's prepared statements make LIMIT a
    // placeholder-hostile position (same as domain/references.ts).
    `SELECT id, name FROM gyms WHERE payment_provider_id = ? ORDER BY name ASC LIMIT ${GYM_SAMPLE_LIMIT}`,
    [id],
  );
  return { usageCount: Number(countRows[0].total), references: names };
}

/** Trim + length-check a string field. Returns the value or an error message. */
function readName(value: unknown): { value: string } | { error: string } {
  if (typeof value !== 'string' || !value.trim()) return { error: 'name is required' };
  const trimmed = value.trim();
  if (trimmed.length > MAX_NAME_LENGTH) return { error: `name must be at most ${MAX_NAME_LENGTH} characters` };
  return { value: trimmed };
}

function readDescription(value: unknown): { value: string | null } | { error: string } {
  if (value === null || value === undefined || value === '') return { value: null };
  if (typeof value !== 'string') return { error: 'description must be a string' };
  const trimmed = value.trim();
  if (!trimmed) return { value: null };
  if (trimmed.length > MAX_DESCRIPTION_LENGTH) {
    return { error: `description must be at most ${MAX_DESCRIPTION_LENGTH} characters` };
  }
  return { value: trimmed };
}

// ─── Commissions (#4455) ─────────────────────────────────────────────────────

/**
 * #4455: the three commission settings a provider carries — configuration only,
 * read by no payment, charge, refund, settlement or report. Each is a number
 * (or a numeric string) with at most two decimals, the precision its DECIMAL
 * column stores: a value with more is refused rather than rounded. The fee is a
 * non-negative amount in euros, each percentage lies within 0–100.
 */
export const COMMISSION_FIELDS = {
  provider_fixed_fee: { max: 99_999_999.99, kind: 'amount' },
  provider_percentage_fee: { max: 100, kind: 'percentage' },
  cordel_percentage_fee: { max: 100, kind: 'percentage' },
} as const;
export type CommissionField = keyof typeof COMMISSION_FIELDS;
const COMMISSION_FIELD_NAMES = Object.keys(COMMISSION_FIELDS) as CommissionField[];

const TWO_DECIMALS = /^\d+(\.\d{1,2})?$/;

export function readCommission(field: CommissionField, value: unknown): { value: number } | { error: string } {
  const { max, kind } = COMMISSION_FIELDS[field];
  const range = kind === 'amount' ? 'a non-negative amount' : 'a percentage between 0 and 100';
  const text = typeof value === 'number' ? String(value) : typeof value === 'string' ? value.trim() : null;
  if (text === null || text === '' || (typeof value === 'number' && !Number.isFinite(value))) {
    return { error: `${field} must be ${range}` };
  }
  if (text.startsWith('-')) return { error: `${field} must be ${range}` };
  if (!TWO_DECIMALS.test(text)) return { error: `${field} must be ${range} with at most 2 decimals` };
  const parsed = Number(text);
  if (parsed > max) return { error: `${field} must be ${range}` };
  return { value: parsed };
}

/** The commission fields present in `input`, validated; absent ones are left out. */
function readCommissions(input: Record<string, any>):
  { values: Partial<Record<CommissionField, number>> } | { error: string } {
  const values: Partial<Record<CommissionField, number>> = {};
  for (const field of COMMISSION_FIELD_NAMES) {
    if (input[field] === undefined) continue;
    const result = readCommission(field, input[field]);
    if ('error' in result) return { error: result.error };
    values[field] = result.value;
  }
  return { values };
}

function hasAnyProviderField(input: Record<string, any>): boolean {
  return ['name', 'provider_key', 'description', 'status', 'is_default', ...COMMISSION_FIELD_NAMES]
    .some((field) => input[field] !== undefined);
}

// ─── Deployment status (replaces the retired Finance page's env panel) ───────

paymentProvidersRouter.get('/deployment', requireSuperadmin, (_req, res) => {
  res.json(describePaymentDeployment());
});

// ─── List ────────────────────────────────────────────────────────────────────

paymentProvidersRouter.get('/', requireSuperadmin, async (req, res) => {
  const status = req.query.status as string | undefined;
  const params: any[] = [];
  let where = 'p.deleted_at IS NULL';
  if (status && (STATUSES as readonly string[]).includes(status)) {
    where += ' AND p.status = ?';
    params.push(status);
  }
  const { rows } = await db.query<ProviderRow>(
    `${SELECT_PROVIDER} WHERE ${where} ORDER BY p.is_default DESC, p.name ASC`,
    params,
  );
  res.json(rows.map(shapeProvider));
});

// ─── Get single ──────────────────────────────────────────────────────────────

paymentProvidersRouter.get('/:id', requireSuperadmin, async (req, res) => {
  const row = await loadProvider(req.params.id);
  if (!row || row.deleted_at) return res.status(404).json({ error: 'Payment provider not found' });
  res.json(shapeProvider(row));
});

// ─── Gyms using a provider (edit warning + delete error) ─────────────────────

paymentProvidersRouter.get('/:id/references', requireSuperadmin, async (req, res) => {
  const row = await loadProvider(req.params.id);
  if (!row || row.deleted_at) return res.status(404).json({ error: 'Payment provider not found' });
  const { usageCount, references } = await gymsUsingProvider(row.id);
  res.json({ entityId: row.id, usageCount, references });
});

// ─── Create ──────────────────────────────────────────────────────────────────

/** What a write answered: the row's id, or the HTTP refusal a route returns as is. */
export type PaymentProviderWriteResult =
  | { ok: true; id: number }
  | { ok: false; status: number; body: Record<string, unknown> };

type AuditRequest = Request & { superadminName?: string | null };

/**
 * Creates a provider. The route lets the slug be generated from the name;
 * #2952's import passes the slug its archive carries, so an exported provider
 * keeps its identity in the database it is imported into.
 */
export async function createPaymentProvider(
  req: AuditRequest,
  input: Record<string, any>,
  opts: { slug?: string } = {},
): Promise<PaymentProviderWriteResult> {
  const { name, provider_key, description, status, is_default } = input ?? {};

  const nameResult = readName(name);
  if ('error' in nameResult) return refusal(400, { error: nameResult.error });

  if (typeof provider_key !== 'string' || !isSupportedPaymentProviderKey(provider_key)) {
    return refusal(400, {
      error: `provider_key must be one of: ${SUPPORTED_PAYMENT_PROVIDER_KEYS.join(', ')}`,
    });
  }

  const descriptionResult = readDescription(description);
  if ('error' in descriptionResult) return refusal(400, { error: descriptionResult.error });

  if (status !== undefined && !(STATUSES as readonly string[]).includes(status)) {
    return refusal(400, { error: `status must be one of: ${STATUSES.join(', ')}` });
  }

  // #4455: an omitted commission is the column's own default, 0.
  const commissions = readCommissions(input ?? {});
  if ('error' in commissions) return refusal(400, { error: commissions.error });
  const fees = commissions.values;

  // An inactive provider must not be the default: every new gym is
  // pre-populated with it, and a gym's provider has to be one staff can
  // transact through.
  const wantsDefault = is_default === true;
  const nextStatus: string = status ?? 'active';
  if (wantsDefault && nextStatus !== 'active') {
    return refusal(400, { error: 'Only an active payment provider can be the default' });
  }

  const actor = resolvePlatformActor(req.superadminName ?? null);

  try {
    const id = await db.transaction(async (tx) => {
      if (wantsDefault) await clearDefault(tx, actor);
      // #2951: generated once from the name; PUT never touches it.
      const slug = opts.slug ?? await allocateGlobalSlug('payment_providers', nameResult.value, tx);
      const { insertId } = await tx.query(
        `INSERT INTO payment_providers
           (name, slug, provider_key, description, is_default, status,
            provider_fixed_fee, provider_percentage_fee, cordel_percentage_fee, created_at, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP(), ?)`,
        [
          nameResult.value, slug, provider_key, descriptionResult.value, wantsDefault ? 1 : 0, nextStatus,
          fees.provider_fixed_fee ?? 0, fees.provider_percentage_fee ?? 0, fees.cordel_percentage_fee ?? 0,
          actor,
        ],
      );
      return insertId;
    });

    const row = await loadProvider(String(id));
    recordAudit(req, { action: 'create', entityType: 'payment_provider', entityId: id, next: row });
    return { ok: true, id };
  } catch (err: any) {
    if (err.code === 'ER_DUP_ENTRY') return duplicateRefusal(err);
    throw err;
  }
}

paymentProvidersRouter.post('/', requireSuperadmin, async (req, res) => {
  const result = await createPaymentProvider(req, req.body ?? {});
  if (!result.ok) return res.status(result.status).json(result.body);
  res.status(201).json(shapeProvider((await loadProvider(String(result.id)))!));
});

// ─── Update ──────────────────────────────────────────────────────────────────

/**
 * Writes a provider's own fields. The slug never moves, and the rules the route
 * has always applied (the default must be active, a provider gyms use cannot go
 * inactive) hold for #2952's import exactly as for the editor.
 */
export async function updatePaymentProvider(
  req: AuditRequest,
  existing: ProviderRow,
  input: Record<string, any>,
): Promise<PaymentProviderWriteResult> {
  const { name, provider_key, description, status, is_default } = input ?? {};
  if (!hasAnyProviderField(input ?? {})) {
    return { ok: false, status: 400, body: { error: 'At least one field must be provided' } };
  }

  let nextName = existing.name;
  if (name !== undefined) {
    const nameResult = readName(name);
    if ('error' in nameResult) return refusal(400, { error: nameResult.error });
    nextName = nameResult.value;
  }

  let nextProviderKey = existing.provider_key;
  if (provider_key !== undefined) {
    if (typeof provider_key !== 'string' || !isSupportedPaymentProviderKey(provider_key)) {
      return refusal(400, {
        error: `provider_key must be one of: ${SUPPORTED_PAYMENT_PROVIDER_KEYS.join(', ')}`,
      });
    }
    nextProviderKey = provider_key;
  }

  let nextDescription = existing.description;
  if (description !== undefined) {
    const descriptionResult = readDescription(description);
    if ('error' in descriptionResult) return refusal(400, { error: descriptionResult.error });
    nextDescription = descriptionResult.value;
  }

  let nextStatus = existing.status;
  if (status !== undefined) {
    if (!(STATUSES as readonly string[]).includes(status)) {
      return refusal(400, { error: `status must be one of: ${STATUSES.join(', ')}` });
    }
    nextStatus = status;
  }

  let nextIsDefault = !!existing.is_default;
  if (is_default !== undefined) {
    if (typeof is_default !== 'boolean') return refusal(400, { error: 'is_default must be a boolean' });
    // Clearing the flag directly would leave the platform with no default for
    // the next gym — make another provider the default instead.
    if (!is_default && existing.is_default) {
      return refusal(400, { error: 'Set another payment provider as the default instead of clearing this one' });
    }
    nextIsDefault = is_default;
  }

  if (nextIsDefault && nextStatus !== 'active') {
    return refusal(400, { error: 'Only an active payment provider can be the default' });
  }

  // #4455: a commission the request leaves out keeps its stored value, so
  // editing any other setting never resets one.
  const commissions = readCommissions(input ?? {});
  if ('error' in commissions) return refusal(400, { error: commissions.error });
  const nextFees = {
    provider_fixed_fee: commissions.values.provider_fixed_fee ?? existing.provider_fixed_fee,
    provider_percentage_fee: commissions.values.provider_percentage_fee ?? existing.provider_percentage_fee,
    cordel_percentage_fee: commissions.values.cordel_percentage_fee ?? existing.cordel_percentage_fee,
  };

  // A provider gyms already use cannot go inactive: their field would point at
  // something staff can no longer transact through.
  if (nextStatus === 'inactive' && existing.status === 'active') {
    const { usageCount, references } = await gymsUsingProvider(existing.id);
    if (usageCount > 0) {
      return refusal(409, {
        error: `This payment provider is used by ${usageCount} gym(s) and cannot be deactivated. Move them to another provider first.`,
        usageCount,
        references,
      });
    }
  }

  const actor = resolvePlatformActor(req.superadminName ?? null);

  try {
    await db.transaction(async (tx) => {
      if (nextIsDefault && !existing.is_default) await clearDefault(tx, actor);
      await tx.query(
        `UPDATE payment_providers SET
           name             = ?,
           provider_key     = ?,
           description      = ?,
           is_default       = ?,
           status           = ?,
           provider_fixed_fee      = ?,
           provider_percentage_fee = ?,
           cordel_percentage_fee   = ?,
           modified_at      = UTC_TIMESTAMP(),
           modified_by      = ?
         WHERE id = ? AND deleted_at IS NULL`,
        [
          nextName, nextProviderKey, nextDescription, nextIsDefault ? 1 : 0, nextStatus,
          nextFees.provider_fixed_fee, nextFees.provider_percentage_fee, nextFees.cordel_percentage_fee,
          actor, existing.id,
        ],
      );
    });
  } catch (err: any) {
    if (err.code === 'ER_DUP_ENTRY') return duplicateRefusal(err);
    throw err;
  }

  const row = await loadProvider(existing.id);
  recordAudit(req, {
    action: 'update', entityType: 'payment_provider', entityId: existing.id,
    previous: existing, next: row,
  });
  return { ok: true, id: existing.id };
}

paymentProvidersRouter.put('/:id', requireSuperadmin, async (req, res) => {
  if (!hasAnyProviderField(req.body ?? {})) {
    return res.status(400).json({ error: 'At least one field must be provided' });
  }
  const existing = await loadProvider(req.params.id);
  if (!existing || existing.deleted_at) return res.status(404).json({ error: 'Payment provider not found' });
  const result = await updatePaymentProvider(req, existing, req.body ?? {});
  if (!result.ok) return res.status(result.status).json(result.body);
  res.json(shapeProvider((await loadProvider(existing.id))!));
});

// ─── Delete (soft) ───────────────────────────────────────────────────────────

paymentProvidersRouter.delete('/:id', requireSuperadmin, async (req, res) => {
  const existing = await loadProvider(req.params.id);
  if (!existing || existing.deleted_at) return res.status(404).json({ error: 'Payment provider not found' });

  // The default is checked first on purpose: every new gym is pre-populated
  // with it, so it almost always has gyms too — and "move them to another
  // provider first" would then be advice that cannot work, since moving them
  // all off still leaves the default undeletable.
  if (existing.is_default) {
    const { usageCount, references } = await gymsUsingProvider(existing.id);
    return res.status(409).json({
      error: 'The default payment provider cannot be deleted. Make another provider the default first.',
      usageCount,
      references,
    });
  }

  // §1: "in case 'delete' system will launch an error in case there are gyms
  // linked to such payment provider". The FK is RESTRICT, so this 409 is the
  // readable version of a constraint that would fail anyway.
  const { usageCount, references } = await gymsUsingProvider(existing.id);
  if (usageCount > 0) {
    return res.status(409).json({
      error: `This payment provider is used by ${usageCount} gym(s) and cannot be deleted. Move them to another provider first.`,
      usageCount,
      references,
    });
  }

  const actor = resolvePlatformActor(req.superadminName);
  await db.query(
    `UPDATE payment_providers
     SET deleted_at = UTC_TIMESTAMP(), deleted_by = ?, status = 'inactive',
         modified_at = UTC_TIMESTAMP(), modified_by = ?
     WHERE id = ? AND deleted_at IS NULL`,
    [actor, actor, existing.id],
  );
  recordAudit(req, {
    action: 'soft_delete', entityType: 'payment_provider', entityId: existing.id, previous: existing,
  });
  res.status(204).send();
});

// ─── Helpers ─────────────────────────────────────────────────────────────────

/**
 * Clears the current default inside the caller's transaction. The
 * `payment_providers_one_default` unique index makes two defaults impossible,
 * so this has to run before the row that takes over is written — and in the
 * same transaction, or a failure would leave the platform with none.
 */
async function clearDefault(tx: Tx, actor: string | null) {
  await tx.query(
    `UPDATE payment_providers SET is_default = 0, modified_at = UTC_TIMESTAMP(), modified_by = ?
     WHERE is_default = 1 AND deleted_at IS NULL`,
    [actor],
  );
}

function refusal(status: number, body: Record<string, unknown>): PaymentProviderWriteResult {
  return { ok: false, status, body };
}

function duplicateRefusal(err: { message?: string }): PaymentProviderWriteResult {
  // Both unique keys are generated columns; only the name one is reachable
  // through a request (the default flag is cleared in the same transaction).
  const isDefaultClash = (err.message ?? '').includes('payment_providers_one_default');
  return refusal(409, {
    error: isDefaultClash
      ? 'Another payment provider is already the default'
      : 'A payment provider with this name already exists',
  });
}
