import { Router } from 'express';
import { createClerkClient } from '@clerk/backend';
import { requireSuperadmin } from '../infra/tenantContext';
import { matchesSuperadminQuery, parseSuperadminQuery } from '../domain/superadminSearch';

/**
 * #51: the list behind Cordel → Users, of the accounts whose Clerk public
 * metadata carries platform_role='superadmin'. requireSuperadmin gates it.
 *
 * It is read-only on purpose: the role is given and removed only in the Clerk
 * Dashboard, never from the app. Do not add a route that writes it.
 */
export const superadminsRouter = Router();

const clerkClient = createClerkClient({ secretKey: process.env.CLERK_SECRET_KEY! });

function shapeUser(u: any) {
  const primaryEmail = u.emailAddresses?.find((e: any) => e.id === u.primaryEmailAddressId)
    ?? u.emailAddresses?.[0];
  return {
    id: u.id,
    email: primaryEmail?.emailAddress ?? null,
    first_name: u.firstName ?? null,
    last_name: u.lastName ?? null,
    created_at: u.createdAt ? new Date(u.createdAt).toISOString() : null,
  };
}

superadminsRouter.get('/', requireSuperadmin, async (req, res, next) => {
  // #3932: the list's Name filter (`?q=`), matched on name and email.
  const query = parseSuperadminQuery(req.query.q);
  try {
    // Clerk's SDK doesn't support metadata filters; small N (superadmins are
    // a handful platform-wide), so fetch a page and filter in memory. Bump
    // the limit if the platform ever crosses ~500 users.
    const { data: users } = await clerkClient.users.getUserList({ limit: 500 });
    const rows = users
      .filter((u: any) => (u.publicMetadata as any)?.platform_role === 'superadmin')
      .map(shapeUser)
      .filter((row) => matchesSuperadminQuery(row, query));
    res.json(rows);
  } catch (err) { next(err); }
});
