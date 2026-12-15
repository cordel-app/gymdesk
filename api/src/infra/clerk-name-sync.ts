import { createClerkClient } from '@clerk/backend';
import { db } from './db';
import { logger } from '../lib/logger';
import { storedMemberName } from '../domain/memberName';

/**
 * #4451 stage 3 — a linked Member's First Name and Last Name reach their Clerk
 * user as Clerk's own `firstName` / `lastName` (never concatenated into one).
 * Gymdesk is the source of the name; Clerk is told.
 *
 * The intent is durable before Clerk is asked: every writer that changes a linked
 * Member's name, or links a Member to a Clerk user, sets
 * `members.clerk_name_sync_pending = 1` in the same statement. This module only
 * acts on a pending row, and clears the flag only once Clerk has answered for
 * exactly the name it sent, so:
 *   - a Member with no linked Clerk user is never sent to Clerk;
 *   - a Clerk failure never undoes or fails the save that preceded it (the caller
 *     has already committed; this never throws), it is logged and stays pending;
 *   - a pending row is retried by `reconcileMemberClerkName()` from the next save
 *     of that Member, staff's `GET /members/:id/clerk-status` and the Member's own
 *     `GET /me/profile` — idempotent, since Clerk is only ever handed the stored name;
 *   - a rename that lands while a sync is in flight is not marked done by it (the
 *     clear is guarded on the name it sent), so the newer name is synced next time.
 *
 * Only `firstName` / `lastName` are sent: the Clerk user's identity, email and
 * metadata are never touched, and no Clerk user is ever created here.
 */

// Created on first use, not at import (see `clerk-invitation-resend.ts`): the client
// `tenantContext` creates must stay the first one the process builds.
let lazyClient: ReturnType<typeof createClerkClient> | null = null;
const clerk = () => (lazyClient ??= createClerkClient({ secretKey: process.env.CLERK_SECRET_KEY! }));

export type ClerkNameSyncOutcome =
  /** Nothing to do: no pending sync, no linked Clerk user, or no such Member. */
  | 'none'
  /** Clerk now holds the Member's First Name and Last Name. */
  | 'synced'
  /** Clerk could not be told; the row stays pending for the next reconcile. */
  | 'pending';

/**
 * SQL fragment for a writer's `SET` list: marks the row pending when it is linked.
 * Use it in the same statement that changes the name, so the intent commits with it.
 */
export const MARK_CLERK_NAME_SYNC_PENDING_SQL =
  'clerk_name_sync_pending = IF(clerk_user_id IS NOT NULL, 1, clerk_name_sync_pending)';

/**
 * Pushes a pending Member's stored name to their Clerk user. Never throws: a
 * database or Clerk failure is logged and answered as `'pending'`.
 */
export async function reconcileMemberClerkName(gymId: string, memberId: number | string): Promise<ClerkNameSyncOutcome> {
  let row: { clerk_user_id: string | null; name: string | null; first_name: string | null; last_name: string | null } | undefined;
  try {
    const { rows } = await db.query<any>(
      `SELECT clerk_user_id, name, first_name, last_name FROM members
       WHERE id = ? AND gym_id = ? AND deleted_at IS NULL AND clerk_name_sync_pending = 1`,
      [memberId, gymId],
    );
    row = rows[0];
    if (!row) return 'none';
    if (!row.clerk_user_id) {
      // Unlinked since it was marked: nothing to tell Clerk.
      await db.query(
        'UPDATE members SET clerk_name_sync_pending = 0 WHERE id = ? AND gym_id = ? AND clerk_user_id IS NULL',
        [memberId, gymId],
      );
      return 'none';
    }
  } catch (err: any) {
    logger.warn({ gymId, memberId, message: err?.message }, 'Clerk name sync: could not read the member');
    return 'pending';
  }

  const { first_name, last_name } = storedMemberName(row);
  try {
    await clerk().users.updateUser(row.clerk_user_id, { firstName: first_name, lastName: last_name });
  } catch (err: any) {
    logger.warn(
      { gymId, memberId, clerkUserId: row.clerk_user_id, status: err?.status, message: err?.message },
      'Clerk name sync failed; the member stays pending and is retried on the next reconcile',
    );
    return 'pending';
  }

  try {
    // Cleared only if the row still holds the name that was sent and the same link.
    await db.query(
      `UPDATE members SET clerk_name_sync_pending = 0
       WHERE id = ? AND gym_id = ? AND clerk_user_id <=> ?
         AND name <=> ? AND first_name <=> ? AND last_name <=> ?`,
      [memberId, gymId, row.clerk_user_id, row.name, row.first_name, row.last_name],
    );
  } catch (err: any) {
    // Clerk holds the name; a repeat push of the same name is harmless.
    logger.warn({ gymId, memberId, message: err?.message }, 'Clerk name sync: could not clear the pending flag');
  }
  return 'synced';
}
