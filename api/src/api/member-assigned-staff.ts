/**
 * #4787 — the Personal Trainers and Nutritionists named on a Member's record.
 *
 * What an assignment gives access to is `infra/memberScope.ts`'s; this module reads and writes the
 * field. Its writers are the Member's own create and update, so it is saved with the rest.
 */
import { db, type Tx } from '../infra/db';
import { ASSIGNABLE_STAFF_PROFILES } from '../domain/staffProfiles';

export interface AssignedStaff { id: number; name: string }

const NAME_SQL = "TRIM(CONCAT(s.first_name, ' ', s.last_name))";
const ELIGIBLE_SQL = `EXISTS (SELECT 1 FROM staff_profiles sp WHERE sp.staff_id = s.id
  AND sp.profile IN (${ASSIGNABLE_STAFF_PROFILES.map((p) => `'${p}'`).join(', ')}))`;

/** Who the form offers: the gym's live Personal Trainers and Nutritionists, by name only. */
export async function loadAssignableStaff(gymId: string): Promise<AssignedStaff[]> {
  const { rows } = await db.query<AssignedStaff>(
    `SELECT s.id, ${NAME_SQL} AS name FROM staff s
      WHERE s.gym_id = ? AND s.deleted_at IS NULL AND ${ELIGIBLE_SQL}
      ORDER BY s.first_name, s.last_name, s.id`,
    [gymId],
  );
  return rows.map((r) => ({ id: Number(r.id), name: r.name }));
}

/** The assigned staff of each Member of a list, in one query. */
export async function assignedStaffByMember(gymId: string, memberIds: number[]): Promise<Map<number, AssignedStaff[]>> {
  const out = new Map<number, AssignedStaff[]>();
  if (memberIds.length === 0) return out;
  const { rows } = await db.query<{ member_id: number; id: number; name: string }>(
    `SELECT a.member_id, s.id, ${NAME_SQL} AS name
       FROM member_staff_assignments a JOIN staff s ON s.id = a.staff_id AND s.deleted_at IS NULL
      WHERE a.gym_id = ? AND a.member_id IN (${memberIds.map(() => '?').join(',')})
      ORDER BY s.first_name, s.last_name, s.id`,
    [gymId, ...memberIds],
  );
  for (const r of rows) {
    const id = Number(r.member_id);
    out.set(id, [...(out.get(id) ?? []), { id: Number(r.id), name: r.name }]);
  }
  return out;
}

/** The body's `assigned_staff_ids`: absent keeps what is stored, an empty list clears it. */
export function parseAssignedStaffIds(body: Record<string, unknown> | undefined): { ids?: number[] } | { error: string } {
  const value = body?.assigned_staff_ids;
  if (value === undefined) return {};
  if (!Array.isArray(value) || value.some((v) => !Number.isInteger(v) || v <= 0)) {
    return { error: 'assigned_staff_ids must be a list of staff ids' };
  }
  return { ids: [...new Set(value as number[])] };
}

/**
 * Replaces a Member's assigned staff. A new one must be a live Personal Trainer or Nutritionist of
 * the gym; one already assigned whose profile changed since is kept, so saving the rest never fails.
 */
export async function replaceAssignedStaff(
  tx: Tx, gymId: string, memberId: number, ids: number[], actor: string | null,
): Promise<void> {
  if (ids.length > 0) {
    const { rows } = await tx.query<{ n: number }>(
      `SELECT COUNT(*) AS n FROM staff s
        WHERE s.gym_id = ? AND s.deleted_at IS NULL AND s.id IN (${ids.map(() => '?').join(',')})
          AND (${ELIGIBLE_SQL} OR EXISTS (
            SELECT 1 FROM member_staff_assignments a WHERE a.member_id = ? AND a.staff_id = s.id))`,
      [gymId, ...ids, memberId],
    );
    if (Number(rows[0].n) !== ids.length) {
      throw Object.assign(new Error('Only active Personal Trainers and Nutritionists can be assigned'),
        { status: 400, code: 'staff_not_assignable' });
    }
  }
  await tx.query(
    `DELETE FROM member_staff_assignments WHERE gym_id = ? AND member_id = ?
      ${ids.length > 0 ? `AND staff_id NOT IN (${ids.map(() => '?').join(',')})` : ''}`,
    [gymId, memberId, ...ids],
  );
  for (const staffId of ids) {
    await tx.query(
      'INSERT IGNORE INTO member_staff_assignments (gym_id, member_id, staff_id, created_by) VALUES (?, ?, ?, ?)',
      [gymId, memberId, staffId, actor],
    );
  }
}
