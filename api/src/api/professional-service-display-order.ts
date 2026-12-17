import type { Tx } from '../infra/db';
import { reorderPositions, type ReorderResult } from '../domain/displayOrder';

/**
 * #4303: the I/O half of the Professional Services display order — the one
 * writer of `professional_services.position` besides the insert paths, #3990's
 * Products order one table over. A position is the list's sort key, not an edit
 * of the service, so it records no modifier (a `TECHNICAL_UPDATES` entry of
 * `audit-actor.unit.test.ts`). A scope is one gym's services or, since #4607,
 * Cordel's Base services (`gym_id IS NULL`, `scope = null`): the Base list is
 * ordered by the same column, so a Base duplicate can sit below its source.
 * Base services have no drag order; nothing here reorders them.
 */

/** `null` = the Base services, a string = that gym's own. */
export type ProfessionalServiceOrderScope = string | null;

/** The ORDER BY every list of a scope's services reads (Admin page, Cordel's Base page, member wallet, Members App). */
export const PROFESSIONAL_SERVICE_ORDER_SQL = (alias: string) => `${alias}.position ASC, ${alias}.id ASC`;

const scopeWhere = (scope: ProfessionalServiceOrderScope) =>
  (scope === null ? { sql: 'gym_id IS NULL', params: [] as unknown[] } : { sql: 'gym_id = ?', params: [scope] as unknown[] });

/** Serialises two concurrent inserts into one scope, so they never share a slot. */
async function lockScope(tx: Tx, scope: ProfessionalServiceOrderScope) {
  if (scope === null) await tx.query('SELECT id FROM professional_services WHERE gym_id IS NULL FOR UPDATE');
  else await tx.query('SELECT id FROM gyms WHERE id = ? FOR UPDATE', [scope]);
}

/** A new service (created or imported) goes after the scope's last one. */
export async function nextProfessionalServicePosition(tx: Tx, scope: ProfessionalServiceOrderScope): Promise<number> {
  await lockScope(tx, scope);
  const where = scopeWhere(scope);
  const { rows } = await tx.query<{ next: number }>(
    `SELECT COALESCE(MAX(position), 0) + 1 AS next FROM professional_services WHERE ${where.sql}`,
    where.params,
  );
  return Number(rows[0]?.next ?? 1);
}

/**
 * #4607: the slot immediately below `sourceId` in its scope. Every service
 * after the source moves down one (deleted ones too, so a restored service
 * keeps its relative place) and the returned position is free for the copy.
 */
export async function professionalServicePositionBelow(
  tx: Tx, scope: ProfessionalServiceOrderScope, sourceId: number,
): Promise<number> {
  await lockScope(tx, scope);
  const where = scopeWhere(scope);
  const { rows } = await tx.query<{ position: number }>(
    `SELECT position FROM professional_services WHERE id = ? AND ${where.sql}`,
    [sourceId, ...where.params],
  );
  const source = Number(rows[0]?.position ?? 0);
  await tx.query(
    `UPDATE professional_services SET position = position + 1 WHERE ${where.sql} AND position > ?`,
    [...where.params, source],
  );
  return source + 1;
}

/** Locks the gym's live services, judges `order` and writes the moved positions. */
export async function reorderProfessionalServices(tx: Tx, gymId: string, order: unknown): Promise<ReorderResult> {
  const { rows: current } = await tx.query<{ id: number; position: number }>(
    'SELECT id, position FROM professional_services WHERE gym_id = ? AND deleted_at IS NULL FOR UPDATE',
    [gymId],
  );
  const plan = reorderPositions(
    current.map((r) => ({ id: Number(r.id), position: Number(r.position) })),
    order,
  );
  if (plan.kind === 'error') return plan;
  for (const u of plan.updates) {
    await tx.query('UPDATE professional_services SET position = ? WHERE id = ? AND gym_id = ?', [u.position, u.id, gymId]);
  }
  return plan;
}
