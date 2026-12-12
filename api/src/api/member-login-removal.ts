import { createClerkClient } from '@clerk/backend';
import { classifyAccount, loadAccountLinksFor } from '../infra/clerk-account-links';

const clerkClient = createClerkClient({ secretKey: process.env.CLERK_SECRET_KEY! });

/**
 * #709 / #4342: the one place a member's Clerk login is removed when the member
 * rows that are about to be deleted were its last link to Gymdesk. Shared by the
 * staff delete (`DELETE /members/:id`, one gym) and the member's own account
 * deletion (`DELETE /me/account`, every gym the login is a member of).
 *
 * The Clerk account is deleted FIRST: if Clerk refuses, the caller changes
 * nothing (`ClerkLoginRemovalError`). A login still linked elsewhere (another
 * gym, staff, superadmin) is kept, and the caller keeps the member linked to it.
 */
export interface LoginRemoval {
  /** The caller unlinks the member rows from the login (`clerk_user_id = NULL`). */
  unlinkLogin: boolean;
  clerkAccountDeleted: boolean;
}

export class ClerkLoginRemovalError extends Error {}

/** The Clerk user, or null when Clerk no longer has it. */
export async function fetchClerkUser(clerkUserId: string): Promise<any | null> {
  try {
    return await clerkClient.users.getUser(clerkUserId);
  } catch (err: any) {
    if (err.status === 404) return null;
    throw err;
  }
}

/**
 * `releasedMemberGymIds`: the gyms whose member link is being removed by the
 * caller, so they no longer count as links.
 */
export async function removeLoginIfUnlinked(clerkUserId: string, releasedMemberGymIds: string[]): Promise<LoginRemoval> {
  const clerkUser = await fetchClerkUser(clerkUserId);
  if (!clerkUser) return { unlinkLogin: true, clerkAccountDeleted: false };

  const links = await loadAccountLinksFor(clerkUserId);
  const released = new Set(releasedMemberGymIds);
  links.activeMemberGyms = links.activeMemberGyms.filter((g) => !released.has(g.gym_id));
  if (classifyAccount(clerkUser, links).linked) return { unlinkLogin: false, clerkAccountDeleted: false };

  try {
    await clerkClient.users.deleteUser(clerkUserId);
  } catch (err: any) {
    throw new ClerkLoginRemovalError(err?.message ?? 'Clerk deleteUser failed');
  }
  return { unlinkLogin: true, clerkAccountDeleted: true };
}
