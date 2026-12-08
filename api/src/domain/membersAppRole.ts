import type { PurchaseChannel } from './purchaseChannel';

/**
 * Demo follow-up to #594: one person may be both a Member and a Staff member of
 * the same gym, on one Clerk account. `gym_memberships` still holds one row per
 * (account, gym) with one role — the staff role when the person is staff — and
 * being a Member is `members.clerk_user_id`. Which of the two a request acts as
 * is decided by the application it comes from:
 *
 *   - a Members App request (`/me/*`) acts as the `member` when the account is
 *     linked to a live Member of the gym, whatever the stored role;
 *   - any other request keeps the stored role (staff, or `member`).
 *
 * The one place that decision is made; `tenantContext` asks it after resolving
 * the stored role.
 */
export function membersAppActsAsMember(opts: {
  channel: PurchaseChannel;
  storedRole: string;
  linkedToLiveMember: boolean;
}): boolean {
  return opts.channel === 'members_app' && opts.storedRole !== 'member' && opts.linkedToLiveMember;
}
