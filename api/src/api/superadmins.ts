import { Router } from 'express';
import { createClerkClient } from '@clerk/backend';
import { requireSuperadmin } from '../infra/tenantContext';
import { recordPlatformAudit } from '../infra/audit';
import { matchesSuperadminQuery, parseSuperadminQuery } from '../domain/superadminSearch';

/**
 * #51: manage the platform_role='superadmin' Clerk metadata from within the
 * admin app. Only /platform/superadmins/* — requireSuperadmin gates the
 * whole router. Both writes emit audit_logs rows (entity_type
 * 'superadmin') that belong to no gym: these routes run without tenantContext.
 *
 * Onboarding flow:
 *   - Grant by email of a user Clerk already knows → publicMetadata write.
 *   - Grant by email Clerk doesn't know → send an invitation carrying the
 *     platform_role in publicMetadata, so the invitee lands as a superadmin
 *     when they accept (Clerk applies invitation metadata on account creation).
 *
 * There is deliberately no route that takes the role away: it is removed in the
 * Clerk Dashboard, never from the app.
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

superadminsRouter.post('/', requireSuperadmin, async (req, res, next) => {
  const email = String(req.body?.email ?? '').trim().toLowerCase();
  if (!email) return res.status(400).json({ error: 'email is required' });

  try {
    // Look up existing user
    const { data: matches } = await clerkClient.users.getUserList({ emailAddress: [email], limit: 1 });
    const existing = matches[0];

    if (existing) {
      // Already superadmin? Idempotent no-op → return current shape.
      const meta = (existing.publicMetadata as any) ?? {};
      if (meta.platform_role === 'superadmin') {
        return res.status(200).json({ status: 'already_granted', user: shapeUser(existing) });
      }
      await clerkClient.users.updateUserMetadata(existing.id, {
        publicMetadata: { ...meta, platform_role: 'superadmin' },
      });
      const updated = await clerkClient.users.getUser(existing.id);
      recordPlatformAudit(req, { action: 'grant', entityType: 'superadmin', entityId: existing.id, entityName: email, next: { email } });
      return res.status(201).json({ status: 'granted', user: shapeUser(updated) });
    }

    // No Clerk user yet — send an invitation with the role baked in.
    const adminUrl = process.env.CORDEL_FITNESS_ADMIN_URL ?? '';
    try {
      await clerkClient.invitations.createInvitation({
        emailAddress: email,
        publicMetadata: { platform_role: 'superadmin' },
        // If the admin URL isn't configured (local dev without .env), Clerk
        // still sends the invitation; the invitee lands on Clerk's default
        // sign-up and the metadata is applied regardless.
        ...(adminUrl ? { redirectUrl: `${adminUrl}/en/sign-up` } : {}),
      });
      recordPlatformAudit(req, { action: 'invite', entityType: 'superadmin', entityId: email, entityName: email, next: { email } });
      return res.status(201).json({ status: 'invited', email });
    } catch (err: any) {
      // Clerk returns 422 for duplicate pending invitations
      if (err.status === 422) {
        return res.status(409).json({ error: 'An invitation is already pending for this email.' });
      }
      throw err;
    }
  } catch (err) { next(err); }
});
