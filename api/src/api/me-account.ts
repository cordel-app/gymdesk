import { Router } from 'express';
import { db } from '../infra/db';
import { getTenantContext, requireRole } from '../infra/tenantContext';
import { sourceForRole } from '../infra/audit';
import { loadAccountLinksFor } from '../infra/clerk-account-links';
import { resolveRequestActor } from '../domain/auditActor';
import { ACCOUNT_DELETION_REFUSAL_MESSAGES, accountDeletionRefusal } from '../domain/memberAccountDeletion';
import { ClerkLoginRemovalError, fetchClerkUser, removeLoginIfUnlinked } from './member-login-removal';
import { resolveMemberId } from './me';

/**
 * #4342 — `DELETE /me/account`: a Member deletes their own Members App account
 * (App Store guideline 5.1.1(v)). The account is the caller's Clerk login, never
 * a member named by the request.
 *
 * 1. Refused while impersonating, and for a login that is also staff or a
 *    superadmin (`accountDeletionRefusal()`), with `409` and a `code`.
 * 2. The Clerk login is deleted through `removeLoginIfUnlinked()`, the staff
 *    delete's own function, releasing every gym the login is a live member of;
 *    a Clerk failure is a `502` and nothing here changes.
 * 3. One transaction soft-deletes those member rows (unlinked from the login,
 *    pending invitation cleared), removes the login's member-role
 *    `gym_memberships` rows and writes one `delete_own_account` audit row per
 *    member, in that member's gym.
 *
 * Payments, invoices and fiscal records stay, for their legal retention period;
 * staff may restore the member from the Recycle Bin, but the login is gone.
 * Not behind a feature flag: a gym cannot switch account deletion off.
 */
export const meAccountRouter = Router();

meAccountRouter.delete('/', requireRole('member'), async (req, res, next) => {
  const ctx = getTenantContext(req);
  try {
    // The caller's own member row in this gym (404 when the gym has none).
    await resolveMemberId(ctx.gymId, ctx);

    const clerkUserId = ctx.userId;
    const clerkUser = await fetchClerkUser(clerkUserId);
    const links = await loadAccountLinksFor(clerkUserId);
    const refusal = accountDeletionRefusal({
      impersonating: ctx.impersonatedUserId !== undefined,
      isSuperadmin: ctx.isSuperadmin || (clerkUser?.publicMetadata as any)?.platform_role === 'superadmin',
      staffGymCount: links.staffGyms.length,
    });
    if (refusal) return res.status(409).json({ error: ACCOUNT_DELETION_REFUSAL_MESSAGES[refusal], code: refusal });

    const { rows: members } = await db.query<{ id: number; gym_id: string; name: string | null }>(
      'SELECT id, gym_id, name FROM members WHERE clerk_user_id = ? AND deleted_at IS NULL',
      [clerkUserId],
    );

    let clerkAccountDeleted = false;
    try {
      ({ clerkAccountDeleted } = await removeLoginIfUnlinked(clerkUserId, members.map((m) => m.gym_id)));
    } catch (err: any) {
      if (!(err instanceof ClerkLoginRemovalError)) throw err;
      console.error('Failed to delete Clerk user on account deletion:', { error: err.message });
      return res.status(502).json({ error: 'Your account could not be deleted. Nothing was changed. Try again later.' });
    }

    const actor = resolveRequestActor(ctx);
    await db.transaction(async (tx) => {
      for (const m of members) {
        await tx.query(
          `UPDATE members SET deleted_at = UTC_TIMESTAMP(), deleted_by = ?, invitation_id = NULL, clerk_user_id = NULL
            WHERE id = ? AND gym_id = ? AND deleted_at IS NULL`,
          [actor, m.id, m.gym_id],
        );
        await tx.query(
          `INSERT INTO audit_logs
             (gym_id, actor_user_id, actor_name, action, entity_type, entity_id, entity_name, new_values, source)
           VALUES (?, ?, ?, 'delete_own_account', 'member', ?, ?, ?, ?)`,
          [m.gym_id, clerkUserId, ctx.actorName ?? null, String(m.id), m.name,
            JSON.stringify({ clerk_account_deleted: clerkAccountDeleted }), sourceForRole('member')],
        );
      }
      await tx.query("DELETE FROM gym_memberships WHERE user_id = ? AND role = 'member'", [clerkUserId]);
    });

    res.status(204).send();
  } catch (err) { next(err); }
});
