import { db } from './db';

/**
 * #4291 / #4328: the one lookup of the Member a superadmin's Clerk account is
 * linked to in one gym — the row whose `clerk_user_id` is the authenticated
 * user, of that exact gym, not soft-deleted, in a live gym. `tenantContext`
 * asks it on every Member mode request and `GET /me/member-mode/eligibility`
 * asks it to enable the Support bar's button, so the button and the server
 * cannot disagree. The member is never taken from the request.
 */
export async function findMemberModeLink(
  gymId: string,
  clerkUserId: string,
): Promise<{ id: number; membership_id: number | null } | null> {
  const { rows } = await db.query<{ id: number; membership_id: number | null }>(
    `SELECT m.id, gm.id AS membership_id
       FROM members m
       JOIN gyms g ON g.id = m.gym_id
       LEFT JOIN gym_memberships gm ON gm.gym_id = m.gym_id AND gm.user_id = m.clerk_user_id
      WHERE m.gym_id = ? AND m.clerk_user_id = ? AND m.deleted_at IS NULL
        AND (g.deleted_at IS NULL OR g.deleted_at > UTC_TIMESTAMP())
      LIMIT 1`,
    [gymId, clerkUserId],
  );
  return rows[0] ?? null;
}
