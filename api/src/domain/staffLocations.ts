/**
 * #3739: where a Staff member is assigned beyond their specific centers.
 *
 * `all_centers` assigns them to every center of the gym, centers created later
 * included, and holds no `staff_centers` rows (choosing it clears them); `online`
 * assigns them to Online, which is not a `centers` row and combines with either
 * center choice. This module is the one place a request's value for either flag is
 * judged, with #896's three answers: a field the request does not mention keeps
 * what is stored, a boolean (or 0/1) sets it, anything else is a 400 — never a
 * coercion, since the string "false" is truthy.
 */
export interface StaffLocationFlagsInput {
  allCenters?: boolean;
  online?: boolean;
}

function parseFlag(value: unknown, field: string): boolean | undefined | { error: string } {
  if (value === undefined) return undefined;
  if (value === true || value === 1) return true;
  if (value === false || value === 0) return false;
  return { error: `${field} must be a boolean` };
}

export function parseStaffLocationFlags(body: unknown): StaffLocationFlagsInput | { error: string } {
  const b = (body ?? {}) as Record<string, unknown>;
  const allCenters = parseFlag(b.all_centers, 'all_centers');
  if (allCenters && typeof allCenters === 'object') return allCenters;
  const online = parseFlag(b.online_access, 'online_access');
  if (online && typeof online === 'object') return online;
  return { allCenters: allCenters as boolean | undefined, online: online as boolean | undefined };
}

/**
 * All centers holds no specific centers: a request naming both is refused rather
 * than one half being dropped silently.
 */
export function staffLocationConflict(allCenters: boolean, centerIds: unknown): string | null {
  if (allCenters && Array.isArray(centerIds) && centerIds.length > 0) {
    return 'center_ids must be empty when all_centers is true';
  }
  return null;
}

/**
 * The staff list's center filter: a staff member is at a center when they hold
 * its row or are assigned to all centers. Binds the center id once.
 */
export const staffAtCenterSql = (centerExpr = '?'): string => `(s.all_centers = 1 OR EXISTS (
  SELECT 1 FROM staff_centers sc
   WHERE sc.staff_id = s.id AND sc.center_id = ${centerExpr} AND sc.deleted_at IS NULL))`;

/** `staffAtCenterSql()` binding the center id once (#4219 passes a column instead). */
export const STAFF_AT_CENTER_SQL = staffAtCenterSql();
