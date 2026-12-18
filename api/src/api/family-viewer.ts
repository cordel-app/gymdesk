import { db, Tx } from '../infra/db';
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
      // #4645 stage 3: every grant is a new period; a revoke ends the open one.
      await closeViewerGrants(tx, gymId, targetMemberId, actor);
      if (isViewer) await openViewerGrant(tx, gymId, familyId, targetMemberId, actor);
      await tx.query('UPDATE families SET modified_at = UTC_TIMESTAMP(), modified_by = ? WHERE id = ? AND gym_id = ?',
        [actor, familyId, gymId]);
    }
    return { ok: true as const, familyId, previous };
  });
}

/**
 * #4645 stage 3 — opens a Viewer grant period for `memberId` in `familyId`, starting now (UTC).
 * Called only by `setFamilyViewer()`, after `closeViewerGrants()`, so a member holds at most one
 * open grant and a new grant never reaches back before itself.
 */
export async function openViewerGrant(tx: Pick<Tx, 'query'>, gymId: string, familyId: number, memberId: number, actor: string | null): Promise<void> {
  await tx.query(
    'INSERT INTO family_viewer_grants (gym_id, family_id, member_id, granted_at, granted_by) VALUES (?, ?, ?, UTC_TIMESTAMP(), ?)',
    [gymId, familyId, memberId, actor]);
}

/**
 * #4645 stage 3 — ends every open Viewer grant of `memberId` now: the Viewer role is removed, the
 * member becomes the Family Owner, or they leave the family (`api/families.ts`). The rows stay as
 * the history of the periods. A no-op for a member with no open grant.
 */
export async function closeViewerGrants(tx: Pick<Tx, 'query'>, gymId: string, memberId: number, actor: string | null): Promise<void> {
  await tx.query(
    'UPDATE family_viewer_grants SET revoked_at = UTC_TIMESTAMP(), revoked_by = ? WHERE gym_id = ? AND member_id = ? AND revoked_at IS NULL',
    [actor, gymId, memberId]);
}
