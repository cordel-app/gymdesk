import type { Tx } from '../infra/db';
import { reorderPositions, type ReorderResult } from '../domain/displayOrder';

/**
 * #3989: the I/O half of a Membership Plan's display order — the one writer of
 * `membership_plans.position` besides the two insert paths. A position is the
 * list's sort key, not an edit of the plan, so it records no modifier (it is a
 * `TECHNICAL_UPDATES` entry of `audit-actor.unit.test.ts`).
 */

/** A new plan (created or duplicated) goes after the gym's last one. */
export async function nextPlanPosition(tx: Tx, gymId: string): Promise<number> {
  // The gym row serialises two concurrent creates, so they never share a slot.
  await tx.query('SELECT id FROM gyms WHERE id = ? FOR UPDATE', [gymId]);
  const { rows } = await tx.query<{ next: number }>(
    'SELECT COALESCE(MAX(position), 0) + 1 AS next FROM membership_plans WHERE gym_id = ?',
    [gymId],
  );
  return Number(rows[0]?.next ?? 1);
}

/** Locks the gym's live plans, judges `order` and writes the moved positions. */
export async function reorderPlans(tx: Tx, gymId: string, order: unknown): Promise<ReorderResult> {
  const { rows: current } = await tx.query<{ id: number; position: number }>(
    'SELECT id, position FROM membership_plans WHERE gym_id = ? AND deleted_at IS NULL FOR UPDATE',
    [gymId],
  );
  const plan = reorderPositions(
    current.map((r) => ({ id: Number(r.id), position: Number(r.position) })),
    order,
  );
  if (plan.kind === 'error') return plan;
  for (const u of plan.updates) {
    await tx.query('UPDATE membership_plans SET position = ? WHERE id = ? AND gym_id = ?', [u.position, u.id, gymId]);
  }
  return plan;
}
