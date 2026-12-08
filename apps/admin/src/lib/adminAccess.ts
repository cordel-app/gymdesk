/**
 * #4108 — whether the signed-in person may use the Admin app at all.
 *
 * The API decides which gyms a person works in: `GET /gyms` lists only the gyms
 * where they hold a staff role, so a Members App login (role `member` alone)
 * gets none. This module only reads that answer, so the shell can replace every
 * screen with the "no access" message instead of drawing an empty Admin. Pure:
 * no React, no `t()`.
 */
export function blockingNoAdminAccess(state: {
  signedIn: boolean;
  isSuperadmin: boolean;
  /** The gym list was read successfully (a failed read proves nothing). */
  loaded: boolean;
  loading: boolean;
  gymCount: number;
}): boolean {
  if (!state.signedIn || state.isSuperadmin) return false;
  if (!state.loaded || state.loading) return false;
  return state.gymCount === 0;
}
