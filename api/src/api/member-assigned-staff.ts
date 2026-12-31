/**
 * #4787 — the Personal Trainers and Nutritionists named on a Member's record, and (#4840) every
 * change to them. What an assignment gives access to is `infra/memberScope.ts`'s; this module is
 * the only writer of `member_staff_assignments`, and each change writes its own audit row on the
 * Member, in the same transaction.
 *
 * A Member is related to a staff member in two ways, and the views show both:
 *  - **assigned**: a row here. Nothing removes it but a person. It may be marked **Permanent**; any
 *    automatic removal added later must leave `is_permanent = 1` alone.
 *  - **from sessions**: a live booking in a session they give. It starts and ends by itself
 *    (`SESSION_ACCESS_DAYS`), and has no row. Marking it Permanent creates one, so the relation
 *    stays when the sessions no longer hold it.
 */
import type { Request } from 'express';
import { db, type Tx } from '../infra/db';
import { recordAuditIn } from '../infra/audit';
import { resolveRequestActor } from '../domain/auditActor';
import { ASSIGNABLE_STAFF_PROFILES } from '../domain/staffProfiles';
import { getTenantContext } from '../infra/tenantContext';
import { memberScope, sessionRelationsSql } from '../infra/memberScope';

export interface StaffOption { id: number; name: string }
export interface AssignedStaff extends StaffOption { is_permanent: boolean }
/** One staff member related to a Member (or the other way round), and why. */
export interface Relation extends AssignedStaff { assigned: boolean; from_sessions: boolean }
interface StoredAssignment extends AssignedStaff { staff_deleted: boolean }
type Target = { id: number; name: string };

const NAME_SQL = "TRIM(CONCAT(s.first_name, ' ', s.last_name))";
const ELIGIBLE_SQL = `EXISTS (SELECT 1 FROM staff_profiles sp WHERE sp.staff_id = s.id
  AND sp.profile IN (${ASSIGNABLE_STAFF_PROFILES.map((p) => `'${p}'`).join(', ')}))`;

const refusal = (status: number, code: string, message: string) => Object.assign(new Error(message), { status, code });
const notAssignable = () =>
  refusal(400, 'staff_not_assignable', 'Only active Personal Trainers and Nutritionists can be assigned');

/** Who the form offers: the gym's live Personal Trainers and Nutritionists, by name only. */
export async function loadAssignableStaff(gymId: string): Promise<StaffOption[]> {
  const { rows } = await db.query<StaffOption>(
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
  const { rows } = await db.query<{ member_id: number; id: number; name: string; is_permanent: number }>(
    `SELECT a.member_id, s.id, ${NAME_SQL} AS name, a.is_permanent
       FROM member_staff_assignments a JOIN staff s ON s.id = a.staff_id AND s.deleted_at IS NULL
      WHERE a.gym_id = ? AND a.member_id IN (${memberIds.map(() => '?').join(',')})
      ORDER BY s.first_name, s.last_name, s.id`,
    [gymId, ...memberIds],
  );
  for (const r of rows) {
    const id = Number(r.member_id);
    out.set(id, [...(out.get(id) ?? []), { id: Number(r.id), name: r.name, is_permanent: !!r.is_permanent }]);
  }
  return out;
}

interface RelationRow {
  member_id: number; member_name: string; staff_id: number; staff_name: string;
  is_permanent: number; assigned: number; from_sessions: number;
}

/** Every relation of the Members the caller may open, or those of one Member or one staff member. */
async function loadRelations(req: Request, { memberId, staffId }: { memberId?: number; staffId?: number } = {}): Promise<RelationRow[]> {
  const ctx = getTenantContext(req);
  const { rows } = await db.query<RelationRow>(
    `SELECT m.id AS member_id, m.name AS member_name, s.id AS staff_id, ${NAME_SQL} AS staff_name,
            MAX(r.is_permanent) AS is_permanent, MAX(r.assigned) AS assigned, MAX(r.from_sessions) AS from_sessions
       FROM (
         SELECT a.member_id, a.staff_id, a.is_permanent, 1 AS assigned, 0 AS from_sessions
           FROM member_staff_assignments a WHERE a.gym_id = ?
         UNION ALL
         SELECT x.member_id, x.staff_id, 0, 0, 1 FROM (${sessionRelationsSql}) x
       ) r
       JOIN members m ON m.id = r.member_id AND m.gym_id = ? AND m.deleted_at IS NULL
       JOIN staff s ON s.id = r.staff_id AND s.gym_id = m.gym_id AND s.deleted_at IS NULL
      WHERE (r.assigned = 1 OR ${ELIGIBLE_SQL}) AND ${memberScope(ctx)('m.id')}
        ${memberId === undefined ? '' : 'AND m.id = ?'} ${staffId === undefined ? '' : 'AND s.id = ?'}
      GROUP BY m.id, m.name, s.id, s.first_name, s.last_name
      ORDER BY m.name, m.id, s.first_name, s.last_name, s.id`,
    [ctx.gymId, ctx.gymId, ctx.gymId, ...[memberId, staffId].filter((id) => id !== undefined)],
  );
  return rows;
}

const relation = (id: number, name: string, r: RelationRow): Relation => ({
  id: Number(id), name, is_permanent: !!Number(r.is_permanent),
  assigned: !!Number(r.assigned), from_sessions: !!Number(r.from_sessions),
});

export async function staffOfMember(req: Request, memberId: number): Promise<Relation[]> {
  return (await loadRelations(req, { memberId })).map((r) => relation(r.staff_id, r.staff_name, r));
}

/** Members → Assigned Staff: every Member the caller may open, with their staff. */
export async function membersWithStaff(req: Request): Promise<(Target & { staff: Relation[] })[]> {
  const ctx = getTenantContext(req);
  const [relations, { rows: members }] = await Promise.all([
    loadRelations(req),
    db.query<Target>(
      `SELECT m.id, m.name FROM members m
        WHERE m.gym_id = ? AND m.deleted_at IS NULL AND ${memberScope(ctx)('m.id')} ORDER BY m.name, m.id`,
      [ctx.gymId],
    ),
  ]);
  const byMember = new Map<number, Relation[]>(members.map((m) => [Number(m.id), []]));
  for (const r of relations) byMember.get(Number(r.member_id))?.push(relation(r.staff_id, r.staff_name, r));
  return members.map((m) => ({ id: Number(m.id), name: m.name, staff: byMember.get(Number(m.id))! }));
}

/** Staff → Assigned Members: who can be assigned, and anyone still assigned, with their Members.
 * With `staffId`, that staff member only: no item when they are neither. */
export async function staffWithMembers(req: Request, staffId?: number): Promise<(Target & { members: Relation[] })[]> {
  const [relations, options] = await Promise.all([loadRelations(req, { staffId }), loadAssignableStaff(getTenantContext(req).gymId)]);
  const shown = staffId === undefined ? options : options.filter((s) => s.id === staffId);
  const out = new Map(shown.map((s) => [s.id, { ...s, members: [] as Relation[] }]));
  for (const r of relations) {
    const id = Number(r.staff_id);
    if (!out.has(id)) out.set(id, { id, name: r.staff_name, members: [] });
    out.get(id)!.members.push(relation(r.member_id, r.member_name, r));
  }
  return [...out.values()];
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

type Change = 'staff_assigned' | 'staff_unassigned' | 'staff_assignment_permanent' | 'staff_assignment_not_permanent';

function audit(tx: Tx, req: Request, action: Change, member: Target, staff: Target, permanent: { previous?: boolean; next?: boolean }) {
  const values = (is_permanent: boolean | undefined) => (is_permanent === undefined ? undefined : { staff, is_permanent });
  return recordAuditIn(tx, req, {
    action, entityType: 'member', entityId: member.id, entityName: member.name,
    previous: values(permanent.previous), next: values(permanent.next),
  });
}

/** The Member's rows, held until the transaction ends, so two writers never act on one state. */
async function lockAssignments(tx: Tx, gymId: string, memberId: number): Promise<StoredAssignment[]> {
  const { rows } = await tx.query<{ id: number; name: string; is_permanent: number; staff_deleted: number }>(
    `SELECT s.id, ${NAME_SQL} AS name, a.is_permanent, s.deleted_at IS NOT NULL AS staff_deleted
       FROM member_staff_assignments a JOIN staff s ON s.id = a.staff_id
      WHERE a.gym_id = ? AND a.member_id = ? FOR UPDATE OF a`,
    [gymId, memberId],
  );
  return rows.map((r) => ({
    id: Number(r.id), name: r.name, is_permanent: !!r.is_permanent, staff_deleted: !!Number(r.staff_deleted),
  }));
}

async function insertAssignment(tx: Tx, req: Request, member: Target, staffId: number, permanent: boolean): Promise<void> {
  const ctx = getTenantContext(req);
  const { rows } = await tx.query<StaffOption>(
    `SELECT s.id, ${NAME_SQL} AS name FROM staff s
      WHERE s.id = ? AND s.gym_id = ? AND s.deleted_at IS NULL AND ${ELIGIBLE_SQL}`,
    [staffId, ctx.gymId],
  );
  if (!rows[0]) throw notAssignable();
  await tx.query(
    'INSERT INTO member_staff_assignments (gym_id, member_id, staff_id, is_permanent, created_by) VALUES (?, ?, ?, ?, ?)',
    [ctx.gymId, member.id, staffId, permanent ? 1 : 0, resolveRequestActor(ctx)],
  );
  await audit(tx, req, 'staff_assigned', member, { id: staffId, name: rows[0].name }, { next: permanent });
}

async function deleteAssignment(tx: Tx, req: Request, member: Target, staff: AssignedStaff): Promise<void> {
  await tx.query('DELETE FROM member_staff_assignments WHERE gym_id = ? AND member_id = ? AND staff_id = ?',
    [getTenantContext(req).gymId, member.id, staff.id]);
  await audit(tx, req, 'staff_unassigned', member, { id: staff.id, name: staff.name }, { previous: staff.is_permanent });
}

/**
 * Replaces a Member's assigned staff, from the Member's own create and update. A new one must be a
 * live Personal Trainer or Nutritionist of the gym; one already assigned whose profile changed
 * since is kept, and one that stays keeps its Permanent mark. A deleted staff member is not on the
 * form, so saving it drops their assignment, unless it is Permanent: nobody asked to remove it.
 */
export async function replaceAssignedStaff(tx: Tx, req: Request, member: Target, ids: number[]): Promise<void> {
  const stored = await lockAssignments(tx, getTenantContext(req).gymId, member.id);
  for (const staff of stored) {
    if (!ids.includes(staff.id) && !(staff.staff_deleted && staff.is_permanent)) await deleteAssignment(tx, req, member, staff);
  }
  for (const id of ids) if (!stored.some((s) => s.id === id)) await insertAssignment(tx, req, member, id, false);
}

/** One change to one Member: the Member's row is locked, so a missing assignment is locked too. */
async function change(req: Request, memberId: number, apply: (tx: Tx, member: Target, stored: StoredAssignment[]) => Promise<void>) {
  const { gymId } = getTenantContext(req);
  await db.transaction(async (tx) => {
    const { rows } = await tx.query<Target>(
      'SELECT id, name FROM members WHERE id = ? AND gym_id = ? AND deleted_at IS NULL FOR UPDATE', [memberId, gymId]);
    if (!rows[0]) throw refusal(404, 'member_not_found', 'Member not found');
    await apply(tx, { id: Number(rows[0].id), name: rows[0].name }, await lockAssignments(tx, gymId, memberId));
  });
}

const storedOrRefuse = (stored: StoredAssignment[], staffId: number) => {
  const found = stored.find((s) => s.id === staffId && !s.staff_deleted);
  if (!found) throw refusal(404, 'staff_not_assigned', 'This staff member is not assigned to the Member');
  return found;
};

export const assignStaff = (req: Request, memberId: number, staffId: number, permanent: boolean) =>
  change(req, memberId, async (tx, member, stored) => {
    if (stored.some((s) => s.id === staffId)) {
      throw refusal(409, 'staff_already_assigned', 'This staff member is already assigned to the Member');
    }
    await insertAssignment(tx, req, member, staffId, permanent);
  });

export const unassignStaff = (req: Request, memberId: number, staffId: number) =>
  change(req, memberId, async (tx, member, stored) => deleteAssignment(tx, req, member, storedOrRefuse(stored, staffId)));

export const setPermanent = (req: Request, memberId: number, staffId: number, permanent: boolean) =>
  change(req, memberId, async (tx, member, stored) => {
    const staff = storedOrRefuse(stored, staffId);
    if (staff.is_permanent === permanent) return;
    await tx.query('UPDATE member_staff_assignments SET is_permanent = ? WHERE gym_id = ? AND member_id = ? AND staff_id = ?',
      [permanent ? 1 : 0, getTenantContext(req).gymId, member.id, staffId]);
    await audit(tx, req, permanent ? 'staff_assignment_permanent' : 'staff_assignment_not_permanent',
      member, { id: staff.id, name: staff.name }, { previous: staff.is_permanent, next: permanent });
  });
