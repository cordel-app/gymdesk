import type { Tx } from '../infra/db';
import { reorderPositions, type ReorderResult } from '../domain/displayOrder';

/**
 * #3990: the I/O half of a Product's display order — the one writer of
 * `products.position` besides the insert paths, #3989's Plans order one table
 * over. A position is the list's sort key, not an edit of the Product, so it
 * records no modifier (a `TECHNICAL_UPDATES` entry of `audit-actor.unit.test.ts`).
 */

/**
 * The position after the gym's last Product, as a subquery an
 * `INSERT … SELECT` can carry (the template inserts of
 * `gym-default-products.ts`), binding the gym id once.
 */
export const NEXT_PRODUCT_POSITION_SQL =
  '(SELECT COALESCE(MAX(np.position), 0) + 1 FROM products np WHERE np.gym_id = ?)';

/** A new Product (created or duplicated) goes after the gym's last one. */
export async function nextProductPosition(tx: Tx, gymId: string): Promise<number> {
  // The gym row serialises two concurrent creates, so they never share a slot.
  await tx.query('SELECT id FROM gyms WHERE id = ? FOR UPDATE', [gymId]);
  const { rows } = await tx.query<{ next: number }>(
    'SELECT COALESCE(MAX(position), 0) + 1 AS next FROM products WHERE gym_id = ?',
    [gymId],
  );
  return Number(rows[0]?.next ?? 1);
}

/** Locks the gym's live Products, judges `order` and writes the moved positions. */
export async function reorderProducts(tx: Tx, gymId: string, order: unknown): Promise<ReorderResult> {
  const { rows: current } = await tx.query<{ id: number; position: number }>(
    'SELECT id, position FROM products WHERE gym_id = ? AND deleted_at IS NULL FOR UPDATE',
    [gymId],
  );
  const plan = reorderPositions(
    current.map((r) => ({ id: Number(r.id), position: Number(r.position) })),
    order,
  );
  if (plan.kind === 'error') return plan;
  for (const u of plan.updates) {
    await tx.query('UPDATE products SET position = ? WHERE id = ? AND gym_id = ?', [u.position, u.id, gymId]);
  }
  return plan;
}
