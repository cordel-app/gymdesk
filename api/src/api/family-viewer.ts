import { db } from '../infra/db';
import { viewerChangeRefusal, type ViewerChangeRefusal } from '../domain/familyViewer';

/**
 * Who sets a Viewer role: the Family Owner themselves (Members App → Family, #4309), or
 * staff acting on the family of `familyMemberId` (Admin → Member → Family, #4405).
 */
export type ViewerChangeBy =
  | { kind: 'owner'; callerMemberId: number }
  | { kind: 'staff'; familyMemberId: number };

/**
 * #4309 — the one writer of `family_members.is_viewer`: the Family Owner gives or
 * removes another member's Viewer role from Members App → Family, and since #4405 staff
 * do the same from the Admin's Family tab. The family is the owner's own (or, for
 * staff, the named member's), so another family's member is a 404. The family row
 * records who changed it (`families` carries the audit, the membership row being its
 * parent's, `domain/auditInventory.ts`).
 */
export async function setFamilyViewer(
  gymId: string, by: ViewerChangeBy, targetMemberId: number, isViewer: boolean, actor: string | null,
): Promise<{ ok: true; familyId: number; previous: boolean } | { ok: false; refusal: ViewerChangeRefusal }> {
  const staff = by.kind === 'staff';
  const anchorId = by.kind === 'owner' ? by.callerMemberId : by.familyMemberId;
  const callerMemberId = by.kind === 'owner' ? by.callerMemberId : null;
  return db.transaction(async (tx) => {
    const { rows: mine } = await tx.query<{ family_id: number }>(
      'SELECT family_id FROM family_members WHERE member_id = ? AND gym_id = ?', [anchorId, gymId]);
    if (mine.length === 0) {
      return { ok: false as const, refusal: viewerChangeRefusal(callerMemberId, null, [], targetMemberId, { staff })! };
    }
    const familyId = Number(mine[0].family_id);
    // Lock the family so an owner change cannot interleave with the flag write.
    await tx.query('SELECT id FROM families WHERE id = ? AND gym_id = ? FOR UPDATE', [familyId, gymId]);
    const { rows: members } = await tx.query<{ member_id: number; is_owner: number; is_viewer: number }>(
      `SELECT fm.member_id, fm.is_owner, fm.is_viewer
         FROM family_members fm
         JOIN members m ON m.id = fm.member_id AND m.gym_id = fm.gym_id AND m.deleted_at IS NULL
        WHERE fm.family_id = ? AND fm.gym_id = ?`,
      [familyId, gymId]);
    const owner = members.find((m) => Number(m.is_owner) === 1);
    const refusal = viewerChangeRefusal(
      callerMemberId, owner ? Number(owner.member_id) : null, members.map((m) => Number(m.member_id)), targetMemberId,
      { staff });
    if (refusal) return { ok: false as const, refusal };
    const target = members.find((m) => Number(m.member_id) === targetMemberId)!;
    const previous = Number(target.is_viewer) === 1;
    if (previous !== isViewer) {
      await tx.query('UPDATE family_members SET is_viewer = ? WHERE family_id = ? AND gym_id = ? AND member_id = ? AND is_owner = 0',
        [isViewer ? 1 : 0, familyId, gymId, targetMemberId]);
      await tx.query('UPDATE families SET modified_at = UTC_TIMESTAMP(), modified_by = ? WHERE id = ? AND gym_id = ?',
        [actor, familyId, gymId]);
    }
    return { ok: true as const, familyId, previous };
  });
}
