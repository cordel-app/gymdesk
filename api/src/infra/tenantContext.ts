import { createClerkClient } from '@clerk/backend';
import { clerkUserCacheTtlMs, createCachedLookup } from './clerkUserCache';
const clerkClient = createClerkClient({ secretKey: process.env.CLERK_SECRET_KEY! });
// The caller's Clerk user is read on every gym-scoped request; see clerkUserCache.ts
// for why it sits behind a short cache instead of going to Clerk each time.
export const getClerkUser = createCachedLookup(
  (id: string) => clerkClient.users.getUser(id),
  { ttlMs: clerkUserCacheTtlMs() },
);
import { Request, Response, NextFunction } from 'express';
import { db } from './db';
import { AppRole, AppModule, canAccess, canAccessFeature, canWrite, canWriteFeature } from './permissions';
import { isAllowedWhileRevoked, isMemberAccessRevoked, memberAccessRevokedBody } from '../domain/memberAccessRevocation';
import { gymMaintenanceBody, isAllowedDuringMaintenance, isGymInMaintenance, type GymMaintenanceRow } from '../domain/gymMaintenance';
import { purchaseChannelForPath } from '../domain/purchaseChannel';
import { runInRequestChannel } from './requestChannel';
import { isLimitedToAssigned, refuseUnassignedMember } from './memberScope';
import { sourceForRole } from './audit';
import { resolveRequestActor } from '../domain/auditActor';
import { getRequestLocale } from './locale';
import { ROLES_OF_MEMBERSHIP_SQL, membershipRoles } from '../domain/staffProfiles';
import { membersAppActsAsMember } from '../domain/membersAppRole';
import { MEMBER_MODE_HEADER, isMemberModeRequest, memberModeUnavailableBody } from '../domain/membersAppMemberMode';
import { findMemberModeLink } from './member-mode-link';
import { requestAppGymId } from './mobile-app-gym';
import { isMobileAppGymMismatch, mobileAppGymMismatchBody } from '../domain/gymMobileApp';

/** Gym-scoped role stored in gym_memberships.role. */
export type GymRole = AppRole;

export interface TenantContext {
  userId: string;
  gymId: string;
  /** The primary role (`gym_memberships.role`): the first of the person's profiles. */
  role: GymRole;
  /**
   * #4060: every role the person holds — the primary one plus one per further
   * staff profile (`staff_profiles` of the Staff record linked to the
   * membership). Permission guards pass when any of them passes, so access is
   * the union of the profiles' access.
   */
  roles: GymRole[];
  /** gym_memberships.id for this user in this gym, or null for superadmins with no membership row. */
  gymMembershipId: number | null;
  /** Platform superadmin (Clerk publicMetadata.platform_role), distinct from a gym-level admin. */
  isSuperadmin: boolean;
  /** Display name captured from Clerk at request time — used for immutable audit snapshots. */
  actorName: string | null;
  /** Set when a superadmin is impersonating another user. */
  impersonatedUserId?: string;
  impersonatedActorName?: string | null;
  /**
   * Application-level effective identity being impersonated.
   * For member impersonation: members.id (as string).
   * For staff impersonation: gym_memberships.user_id (Clerk user ID).
   * For normal usage: equals userId.
   * Use this in /me/* handlers via resolveMemberId() — do not assume it is a Clerk user ID.
   */
  effectiveUserId: string;
  /**
   * Indicates the type of impersonation target.
   * 'member' when impersonating via members.id, 'staff' when impersonating via gym_memberships.user_id.
   * null when not impersonating.
   */
  effectiveType: 'member' | 'staff' | null;
  /** #4787: the caller opens only the Members assigned to them (`infra/memberScope.ts`). */
  assignedMembersOnly?: boolean;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      tenantCtx?: TenantContext;
      /** Set by requireAuth() in app.ts after verifying the JWT. */
      auth?: { userId: string };
      /** Set by requireSuperadmin() — display name of the authenticated superadmin. */
      superadminName?: string | null;
    }
  }
}

/**
 * #3278: everything after a resolved tenant context runs in the request's channel (`/me` → the
 * Members App, any other tenant route → the Admin App), which `createPurchase()` stamps, and
 * (#3288) in the request's locale, which a new Purchase's canonical name is written in.
 */
/**
 * The caller works as a superadmin: `isSuperadmin` stays true while they
 * impersonate someone, and a permission must then be the impersonated person's.
 */
export function actsAsSuperadmin(ctx: TenantContext): boolean {
  return ctx.isSuperadmin === true && !ctx.impersonatedUserId;
}

export async function tenantContext(req: Request, res: Response, next: NextFunction) {
  const channel = purchaseChannelForPath(req.originalUrl);
  return resolveTenantContext(req, res, (err?: unknown) => (
    err ? next(err) : runInRequestChannel(channel, () => next(), getRequestLocale(req), req.tenantCtx ? {
      // #3571: the actor the Billing Event audit trail records for this request.
      userId: req.tenantCtx.userId ?? null,
      name: resolveRequestActor(req.tenantCtx),
      source: sourceForRole(req.tenantCtx.role),
      // #4338: only a Gym Manager changes a Direct Adjustment (checked field by field by the writers).
      isGymManager: actsAsSuperadmin(req.tenantCtx) || (req.tenantCtx.roles ?? [req.tenantCtx.role]).includes('admin'),
    } : null)
  ));
}

async function resolveTenantContext(req: Request, res: Response, next: NextFunction) {
  const userId = req.auth?.userId;
  const gymId = req.headers['x-gym-id'] as string | undefined;

  if (!userId || !gymId) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  // #4629: a gym's own app reaches that gym and no other, whoever is signed in
  // (a superadmin included): the app is the gym's, so another gym's data has no
  // business in it. An app no gym owns (the generic app) is never refused.
  try {
    if (isMobileAppGymMismatch(await requestAppGymId(req), gymId)) {
      return res.status(403).json(mobileAppGymMismatchBody());
    }
  } catch (err) {
    return next(err);
  }

  // Superadmins get full admin access to any gym without a membership row
  const user = await getClerkUser(userId);
  const meta = (user.publicMetadata ?? {}) as Record<string, unknown>;
  const actorName = user.fullName || [user.firstName, user.lastName].filter(Boolean).join(' ') || null;

  if (meta.platform_role === 'superadmin') {
    const impersonateAs = req.headers['x-impersonate-as'] as string | undefined;

    if (impersonateAs && impersonateAs !== userId) {
      // Member impersonation: x-impersonate-as header is "member:<members.id>"
      if (impersonateAs.startsWith('member:')) {
        const memberId = Number(impersonateAs.slice(7));
        if (!memberId) {
          return res.status(400).json({ error: 'Invalid member impersonation target' });
        }

        const { rows: memberRows } = await db.query<{ id: number; name: string; gym_id: string }>(
          `SELECT m.id, m.name, m.gym_id FROM members m
           JOIN gyms g ON g.id = m.gym_id
           WHERE m.id = ? AND m.gym_id = ? AND m.deleted_at IS NULL
             AND (g.deleted_at IS NULL OR g.deleted_at > UTC_TIMESTAMP())`,
          [memberId, gymId],
        );

        if (!memberRows[0]) {
          return res.status(400).json({ error: 'Impersonation target not found or not active in this gym' });
        }

        req.tenantCtx = {
          userId,
          gymId,
          role: 'member',
          roles: ['member'],
          gymMembershipId: null,
          isSuperadmin: true,
          actorName,
          impersonatedUserId: impersonateAs,
          impersonatedActorName: memberRows[0].name,
          effectiveUserId: String(memberRows[0].id),
          effectiveType: 'member',
        };
        return enforceGymMaintenance(req, res, next);
      }

      // Staff impersonation: x-impersonate-as header is a Clerk user ID
      const { rows: targetRows } = await db.query<{ id: number; role: GymRole; profiles: string | null }>(
        `SELECT gm.id, gm.role, ${ROLES_OF_MEMBERSHIP_SQL} AS profiles FROM gym_memberships gm
         JOIN gyms g ON g.id = gm.gym_id
         WHERE gm.user_id = ? AND gm.gym_id = ?
           AND (g.deleted_at IS NULL OR g.deleted_at > UTC_TIMESTAMP())`,
        [impersonateAs, gymId],
      );

      if (!targetRows[0]) {
        return res.status(400).json({ error: 'Impersonation target has no active membership in this gym' });
      }

      let impersonatedActorName: string | null = null;
      try {
        const targetClerkUser = await getClerkUser(impersonateAs);
        if ((targetClerkUser.publicMetadata as any)?.platform_role === 'superadmin') {
          return res.status(400).json({ error: 'Cannot impersonate another superadmin' });
        }
        impersonatedActorName = targetClerkUser.fullName
          || [targetClerkUser.firstName, targetClerkUser.lastName].filter(Boolean).join(' ')
          || null;
      } catch {
        return res.status(400).json({ error: 'Impersonation target not found' });
      }

      req.tenantCtx = {
        userId,
        gymId,
        role: targetRows[0].role,
        roles: membershipRoles(targetRows[0].role, targetRows[0].profiles),
        gymMembershipId: targetRows[0].id,
        isSuperadmin: true,
        actorName,
        impersonatedUserId: impersonateAs,
        impersonatedActorName,
        effectiveUserId: impersonateAs,
        effectiveType: 'staff',
      };
      await applyMembersAppRole(req);
      return enforceGymMaintenance(req, res, next);
    }

    // #4291: Member mode — the superadmin acts as their own linked Member of
    // this gym, with exactly a plain member's context (never superadmin or staff
    // capabilities). The header names nobody: the member is the one whose
    // `clerk_user_id` is the authenticated user, or the request is refused.
    if (isMemberModeRequest(req.headers[MEMBER_MODE_HEADER])) {
      const link = await findMemberModeLink(gymId, userId);
      if (!link) return res.status(403).json(memberModeUnavailableBody());
      req.tenantCtx = {
        userId,
        gymId,
        role: 'member',
        roles: ['member'],
        gymMembershipId: link.membership_id ?? null,
        isSuperadmin: false,
        actorName,
        effectiveUserId: userId,
        effectiveType: null,
      };
      return enforceGymMaintenance(req, res, next);
    }

    req.tenantCtx = { userId, gymId, role: 'admin', roles: ['admin'], gymMembershipId: null, isSuperadmin: true, actorName, effectiveUserId: userId, effectiveType: null };
    return next();
  }

  // A membership of a deleted gym gives no access: its rows are kept, its people are not let in.
  const { rows } = await db.query<{ id: number; role: GymRole; profiles: string | null }>(
    `SELECT gm.id, gm.role, ${ROLES_OF_MEMBERSHIP_SQL} AS profiles
       FROM gym_memberships gm
       JOIN gyms g ON g.id = gm.gym_id
      WHERE gm.user_id = ? AND gm.gym_id = ?
        AND (g.deleted_at IS NULL OR g.deleted_at > UTC_TIMESTAMP())`,
    [userId, gymId],
  );

  if (!rows[0]) {
    return res.status(403).json({ error: 'Forbidden' });
  }

  req.tenantCtx = { userId, gymId, role: rows[0].role, roles: membershipRoles(rows[0].role, rows[0].profiles), gymMembershipId: rows[0].id, isSuperadmin: false, actorName, effectiveUserId: userId, effectiveType: null };
  await applyMembersAppRole(req);
  return enforceGymMaintenance(req, res, next);
}

/**
 * Demo follow-up to #594: a staff login that is also linked to a live Member of
 * the gym acts as that Member on the Members App's routes
 * (`domain/membersAppRole.ts`). Only asked for a staff role on a `/me` request,
 * so every other request costs nothing extra.
 */
async function applyMembersAppRole(req: Request): Promise<void> {
  const ctx = req.tenantCtx!;
  const channel = purchaseChannelForPath(req.originalUrl);
  if (channel !== 'members_app' || ctx.role === 'member') return;
  const { rows } = await db.query<{ id: number }>(
    'SELECT id FROM members WHERE gym_id = ? AND clerk_user_id = ? AND deleted_at IS NULL LIMIT 1',
    [ctx.gymId, ctx.effectiveUserId],
  );
  if (membersAppActsAsMember({ channel, storedRole: ctx.role, linkedToLiveMember: !!rows[0] })) {
    ctx.role = 'member';
    ctx.roles = ['member'];
  }
}

/**
 * #3614: every tenant-scoped request to a gym in Maintenance is refused with
 * `503 gym_maintenance` (`domain/gymMaintenance.ts` decides who passes). Read on
 * every request, never cached, so putting a gym in Maintenance takes effect on
 * the next request of a session already open and a manual return to Active is
 * just as fast. A superadmin acting as themselves never reaches this check.
 */
async function enforceGymMaintenance(req: Request, res: Response, next: NextFunction) {
  const ctx = req.tenantCtx!;
  try {
    const { rows } = await db.query<GymMaintenanceRow & { status: string; staff_member_access: string }>(
      `SELECT name, status, maintenance_until, time_zone, date_format, time_format, staff_member_access
         FROM gyms WHERE id = ? LIMIT 1`,
      [ctx.gymId],
    );
    const gym = rows[0];
    if (
      gym && isGymInMaintenance(gym.status)
      && !isAllowedDuringMaintenance(
        { isSuperadmin: ctx.isSuperadmin, impersonating: !!ctx.impersonatedUserId },
        req.method,
        req.originalUrl.split('?')[0],
      )
    ) {
      return res.status(503).json(gymMaintenanceBody(gym));
    }
    // #4787: read on every request, like the maintenance status, so the setting applies at once.
    ctx.assignedMembersOnly = isLimitedToAssigned(ctx.roles, gym?.staff_member_access);
    if (await refuseUnassignedMember(req, res)) return;
  } catch (err) {
    return next(err);
  }
  return enforceMemberAccess(req, res, next);
}

/**
 * #2681: a request made as the `member` role is refused when that member's
 * stored Access Rights are `revoked` (`domain/memberAccessRevocation.ts`).
 * Read on every request, never cached, so a revocation or a grant applies to a
 * session that is already open. Staff roles are untouched, and a member who is
 * not linked to a member row is left to the route (which answers 404 as before).
 */
async function enforceMemberAccess(req: Request, res: Response, next: NextFunction) {
  const ctx = req.tenantCtx!;
  if (ctx.role !== 'member') return next();
  if (isAllowedWhileRevoked(req.method, req.originalUrl.split('?')[0])) return next();
  try {
    const byMemberId = ctx.effectiveType === 'member';
    const { rows } = await db.query<{ access_rights: string; preferred_locale: string | null; gym_name: string }>(
      `SELECT m.access_rights, m.preferred_locale, g.name AS gym_name
         FROM members m JOIN gyms g ON g.id = m.gym_id
        WHERE m.gym_id = ? AND ${byMemberId ? 'm.id' : 'm.clerk_user_id'} = ? AND m.deleted_at IS NULL
        LIMIT 1`,
      [ctx.gymId, byMemberId ? Number(ctx.effectiveUserId) : ctx.effectiveUserId],
    );
    const row = rows[0];
    if (row && isMemberAccessRevoked(row.access_rights)) {
      return res.status(403).json(memberAccessRevokedBody(row.gym_name, row.preferred_locale));
    }
    return next();
  } catch (err) {
    return next(err);
  }
}

export function getTenantContext(req: Request): TenantContext {
  if (!req.tenantCtx) throw new Error('tenantCtx not set — ensure tenantContext middleware ran');
  return req.tenantCtx;
}

/**
 * Legacy role-allowlist guard — kept for guards that need explicit role checks
 * (e.g. last-admin protection that checks for 'admin' specifically).
 * Prefer requireModuleAccess / requireModuleWrite for new route guards.
 */
export function requireRole(...roles: GymRole[]) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!req.tenantCtx || !req.tenantCtx.roles.some((r) => roles.includes(r))) {
      return res.status(403).json({ error: 'Forbidden' });
    }
    next();
  };
}

/** Gate a route to roles that have any non-NONE, non-R_OWN access to the module. */
export function requireModuleAccess(module: AppModule) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!req.tenantCtx || !canAccess(req.tenantCtx.roles, module)) {
      return res.status(403).json({ error: 'Forbidden' });
    }
    next();
  };
}

/** Gate a route to roles that have RW or RW_ASSIGNED on the module. */
export function requireModuleWrite(module: AppModule) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!req.tenantCtx || !canWrite(req.tenantCtx.roles, module)) {
      return res.status(403).json({ error: 'Forbidden' });
    }
    next();
  };
}

/**
 * #1070: `requireModuleAccess` for a single **feature** of a module — the
 * feature's own override decides when one is declared
 * (`FEATURE_PERMISSION_OVERRIDES`), otherwise the module's cell does, so a
 * mount that names its feature key behaves exactly as before until an override
 * exists for it.
 *
 * The key is the one the route is already mounted behind
 * (`requireFeatureEnabled`'s), which is what keeps "which feature is this?" a
 * single answer per route rather than two that can disagree.
 */
export function requireFeatureAccess(featureKey: string, module: AppModule) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!req.tenantCtx || !canAccessFeature(req.tenantCtx.roles, module, featureKey)) {
      return res.status(403).json({ error: 'Forbidden' });
    }
    next();
  };
}

/** #1070: `requireModuleWrite` for a single feature of a module. */
export function requireFeatureWrite(featureKey: string, module: AppModule) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!req.tenantCtx || !canWriteFeature(req.tenantCtx.roles, module, featureKey)) {
      return res.status(403).json({ error: 'Forbidden' });
    }
    next();
  };
}

export async function requireSuperadmin(req: Request, res: Response, next: NextFunction) {
  const userId = req.auth?.userId;
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  const user = await getClerkUser(userId);
  const meta = (user.publicMetadata ?? {}) as Record<string, unknown>;
  if (meta.platform_role !== 'superadmin') {
    return res.status(403).json({ error: 'Forbidden' });
  }
  req.superadminName = user.fullName || [user.firstName, user.lastName].filter(Boolean).join(' ') || null;
  next();
}
