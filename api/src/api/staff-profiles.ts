/**
 * #4060: the SQL half of a Staff member's profile selection
 * (`domain/staffProfiles.ts` decides what a selection is).
 *
 * `writeStaffProfiles()` is the one writer of `staff_profiles` besides the Staff
 * Duplicate (which copies the rows) and migration 549: it replaces the record's
 * selection in the caller's transaction, beside the caller's own write of
 * `staff.profile` = `primaryProfile()` of the same selection (the Staff INSERT
 * and UPDATE carry it with their audit columns), so the two never disagree.
 */
import type { Tx } from '../infra/db';
import { orderStaffProfiles } from '../domain/staffProfiles';

export async function writeStaffProfiles(tx: Tx, gymId: string, staffId: number, profiles: readonly string[]): Promise<void> {
  const ordered = orderStaffProfiles(profiles);
  if (ordered.length === 0) throw new Error('writeStaffProfiles: a Staff member holds at least one profile');
  await tx.query('DELETE FROM staff_profiles WHERE staff_id = ? AND gym_id = ?', [staffId, gymId]);
  for (const profile of ordered) {
    await tx.query('INSERT INTO staff_profiles (gym_id, staff_id, profile) VALUES (?, ?, ?)', [gymId, staffId, profile]);
  }
}

/**
 * A Staff row's profiles as a JSON array, in the order they were written (the
 * canonical order); a record with no `staff_profiles` rows reads as its one
 * stored `staff.profile`.
 */
export function STAFF_PROFILES_SQL(alias: string): string {
  return `COALESCE(
    (SELECT CAST(CONCAT('[', GROUP_CONCAT(JSON_QUOTE(sp.profile) ORDER BY sp.id SEPARATOR ','), ']') AS JSON)
       FROM staff_profiles sp WHERE sp.staff_id = ${alias}.id),
    JSON_ARRAY(${alias}.profile)
  )`;
}
