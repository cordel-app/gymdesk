/**
 * #3893 — the Calendar location filter's one decision: the select's value for
 * the page state, and the page state for a chosen value. Online is a page
 * flag, never a center id (an Online event belongs to no Center, #3742), so
 * choosing it clears the center and choosing a center clears it.
 */
export const ONLINE_LOCATION_OPTION = 'online';

export function locationFilterValue(onlineOnly: boolean, centerId: number | null): string {
  if (onlineOnly) return ONLINE_LOCATION_OPTION;
  return centerId == null ? '' : String(centerId);
}

export function locationFilterChoice(value: string): { onlineOnly: boolean; centerId: number | null } {
  if (value === ONLINE_LOCATION_OPTION) return { onlineOnly: true, centerId: null };
  const id = Number(value);
  return { onlineOnly: false, centerId: value !== '' && Number.isInteger(id) && id > 0 ? id : null };
}

/** The list routes' query for the location filter: Online wins over a center. */
export function locationFilterParams(onlineOnly: boolean, centerId: number | null): Record<string, string> {
  if (onlineOnly) return { location_type: 'online' };
  return centerId ? { center_id: String(centerId) } : {};
}
