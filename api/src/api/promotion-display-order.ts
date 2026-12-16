import type { Tx } from '../infra/db';
import { reorderPositions, type ReorderResult } from '../domain/displayOrder';

/**
 * #4491: the I/O half of a gym's Promotions display order — the one writer of
 * `promotions.position` besides the create and duplicate paths, #3989's Plans
 * order one table over. A position is the list's sort key, not an edit of the
 * Promotion, so it records no modifier (a `TECHNICAL_UPDATES` entry of
 * `audit-actor.unit.test.ts`).
 */

/**
 * The ORDER BY every list of a gym's Promotions reads: the Admin's section and
 * pickers, the Member's Product Promotions and the Members App's offers.
 */
export const PROMOTION_ORDER_SQL = (alias: string) => `${alias}.position ASC, ${alias}.id ASC`;

/** A new Promotion (created or duplicated) goes after the gym's last one. */
export async function nextPromotionPosition(tx: Tx, gymId: string): Promise<number> {
  // The gym row serialises two concurrent creates, so they never share a slot.
  await tx.query('SELECT id FROM gyms WHERE id = ? FOR UPDATE', [gymId]);
  const { rows } = await tx.query<{ next: number }>(
    'SELECT COALESCE(MAX(position), 0) + 1 AS next FROM promotions WHERE gym_id = ?',
    [gymId],
  );
  return Number(rows[0]?.next ?? 1);
}

/** Locks the gym's live Promotions, judges `order` and writes the moved positions. */
export async function reorderPromotions(tx: Tx, gymId: string, order: unknown): Promise<ReorderResult> {
  const { rows: current } = await tx.query<{ id: number; position: number }>(
    "SELECT id, position FROM promotions WHERE gym_id = ? AND lifecycle_status != 'deleted' FOR UPDATE",
    [gymId],
  );
  const plan = reorderPositions(
    current.map((r) => ({ id: Number(r.id), position: Number(r.position) })),
    order,
  );
  if (plan.kind === 'error') return plan;
  for (const u of plan.updates) {
    await tx.query('UPDATE promotions SET position = ? WHERE id = ? AND gym_id = ?', [u.position, u.id, gymId]);
  }
  return plan;
}
