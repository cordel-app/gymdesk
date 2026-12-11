import type { Tx } from '../infra/db';
import { reorderPositions, type ReorderResult } from '../domain/displayOrder';

/**
 * #4303: the I/O half of a gym's Professional Services display order — the one
 * writer of `professional_services.position` besides the gym's insert paths,
 * #3990's Products order one table over. A position is the list's sort key,
 * not an edit of the service, so it records no modifier (a `TECHNICAL_UPDATES`
 * entry of `audit-actor.unit.test.ts`). Base services (`gym_id IS NULL`) have
 * no gym order and are never touched here.
 */

/** The ORDER BY every list of a gym's services reads (Admin page, member wallet, Members App). */
export const PROFESSIONAL_SERVICE_ORDER_SQL = (alias: string) => `${alias}.position ASC, ${alias}.id ASC`;

/** A new gym service (created, duplicated or imported) goes after the gym's last one. */
export async function nextProfessionalServicePosition(tx: Tx, gymId: string): Promise<number> {
  // The gym row serialises two concurrent creates, so they never share a slot.
  await tx.query('SELECT id FROM gyms WHERE id = ? FOR UPDATE', [gymId]);
  const { rows } = await tx.query<{ next: number }>(
    'SELECT COALESCE(MAX(position), 0) + 1 AS next FROM professional_services WHERE gym_id = ?',
    [gymId],
  );
  return Number(rows[0]?.next ?? 1);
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
