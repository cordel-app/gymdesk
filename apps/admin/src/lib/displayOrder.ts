/**
 * #3989 / #3990: the pure half of a drag-and-drop display order in the Admin
 * (Plans, Products). The API writes the order (`domain/displayOrder.ts`); this
 * module only decides where a dropped row lands.
 */

/** The ids after dropping `activeId` on `overId`; `null` when nothing moves. */
export function moveId(ids: readonly number[], activeId: number, overId: number): number[] | null {
  const from = ids.indexOf(activeId);
  const to = ids.indexOf(overId);
  if (from < 0 || to < 0 || from === to) return null;
  const next = [...ids];
  next.splice(from, 1);
  next.splice(to, 0, activeId);
  return next;
}

/**
 * A row may be dragged only while the list shows the custom order (a column
 * header sorting it would hide where the row lands) and the user can write.
 */
export function customOrderReorderable(
  sort: { key: string; direction: 'asc' | 'desc' },
  customKey: string,
  canWrite: boolean,
): boolean {
  return canWrite && sort.key === customKey && sort.direction === 'asc';
}
