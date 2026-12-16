/** #4493 stage 3: how a Product's sharing reads on a read-only surface (gym and Base lists, expanded row). */

/**
 * The label key a read-only surface (expanded row, list column) shows for a
 * Product's sharing: a sessions Product stored Family reads "Set by each
 * Professional Service" (#4493 stage 3); Individual (One per Member) and any
 * other type read their stored value.
 */
export function productSharingLabelKey(item: { type?: string | null; sharing_type?: string | null }): string | null {
  if (!item.sharing_type) return null;
  if (item.sharing_type === 'individual') return 'sharing_individual';
  return item.type === 'sessions' ? 'sharing_by_service' : 'sharing_shared';
}
