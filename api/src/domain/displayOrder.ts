/**
 * #3989: how a drag-and-drop reorder of some rows of a list becomes stored
 * positions.
 *
 * The rows a client reorders may be a filtered subset of the list (the Plans
 * page filters by status, center and name), so the new order is written into
 * the slots those rows already occupy: their current positions, sorted, are
 * handed out again in the requested order. Rows the request does not name keep
 * their position, so reordering a filtered view never moves a plan the view
 * hides. Pure: the router reads the current positions and writes the answer.
 */
export interface PositionedRow {
  id: number;
  position: number;
}

export type ReorderResult =
  | { kind: 'ok'; updates: PositionedRow[] }
  | { kind: 'error'; error: string };

/** Judges `order` (the request's ids, in their new order) and plans the writes. */
export function reorderPositions(current: readonly PositionedRow[], order: unknown): ReorderResult {
  if (!Array.isArray(order) || order.length === 0) {
    return { kind: 'error', error: 'order must be a non-empty array of ids' };
  }
  const ids: number[] = [];
  for (const raw of order) {
    const id = typeof raw === 'number' ? raw : typeof raw === 'string' && /^\d+$/.test(raw) ? Number(raw) : NaN;
    if (!Number.isInteger(id) || id <= 0) return { kind: 'error', error: 'order must contain positive integer ids' };
    ids.push(id);
  }
  if (new Set(ids).size !== ids.length) return { kind: 'error', error: 'order must not repeat an id' };
  const byId = new Map(current.map((r) => [r.id, r]));
  if (ids.some((id) => !byId.has(id))) return { kind: 'error', error: 'order names an unknown id' };

  // Distinct slots: two rows sharing a position (a row written before the
  // column existed) would otherwise land on one slot again.
  const slots = ids.map((id) => byId.get(id)!.position).sort((a, b) => a - b);
  for (let i = 1; i < slots.length; i++) if (slots[i] <= slots[i - 1]) slots[i] = slots[i - 1] + 1;

  const updates = ids
    .map((id, i) => ({ id, position: slots[i] }))
    .filter((u) => byId.get(u.id)!.position !== u.position);
  return { kind: 'ok', updates };
}
