/**
 * #292: Feature Flags management.
 *
 * platformFeatureFlagsRouter — superadmin-only CRUD, mounted at
 *   /platform/feature-flags.
 *
 * featureFlagsPublicRouter — read-only, any authenticated user, mounted at
 *   /feature-flags. Returns the full flag map so the frontend can filter the
 *   sidebar without a separate superadmin call.
 */
import { Router, Request, Response, NextFunction } from 'express';
import { getClerkUser, requireSuperadmin } from '../infra/tenantContext';
import { db } from '../infra/db';
import { getFeatureFlags, getGymFeatureFlags, invalidateFeatureFlagsCache } from '../infra/featureFlags';
import {
  FEATURE_PERMISSION_OVERRIDES, PERMISSION_MATRIX, PROFILE_ROLE_MAP,
  AppModule, AppRole, PermissionLevel,
} from '../infra/permissions';

export const platformFeatureFlagsRouter = Router();
export const featureFlagsPublicRouter = Router();

// ─── Superadmin: list all flags ───────────────────────────────────────────────

platformFeatureFlagsRouter.get(
  '/',
  requireSuperadmin,
  async (_req: Request, res: Response, next: NextFunction) => {
    try {
      const { rows } = await db.query<{ feature_key: string; enabled: number; modified_at: string; modified_by: string | null }>(
        'SELECT feature_key, enabled, modified_at, modified_by FROM feature_flags ORDER BY feature_key',
      );
      res.json(rows.map(r => ({ ...r, enabled: r.enabled === 1 })));
    } catch (err) { next(err); }
  },
);

// ─── Superadmin: role access matrix (#1059) ───────────────────────────────────
// Read-only view of PERMISSION_MATRIX keyed by the first segment of a feature
// key. It is not a second source of truth and changes no permission. A root
// with no module (member_web.*, served via /me/*) is simply absent.

export const FEATURE_ROOT_MODULE: Record<string, AppModule> = {
  membership: 'MEMBERS',
  calendar: 'CALENDAR',
  organization: 'ORGANIZATION',
  training: 'TRAINING',
  nutrition: 'NUTRITION',
  payments: 'PAYMENTS',
  financials: 'FINANCIALS',
  finance: 'FINANCIALS',
  system: 'SYSTEM',
};

export type RoleAccess = '-' | 'R' | 'RW';

export function roleAccessOf(level: PermissionLevel): RoleAccess {
  if (level === 'RW' || level === 'RW_ASSIGNED') return 'RW';
  if (level === 'NONE') return '-';
  return 'R';
}

platformFeatureFlagsRouter.get(
  '/role-access',
  requireSuperadmin,
  (_req: Request, res: Response) => {
    const roles = Object.keys(PERMISSION_MATRIX.MEMBERS) as AppRole[];
    const labelFor = (role: AppRole) =>
      Object.keys(PROFILE_ROLE_MAP).find(p => PROFILE_ROLE_MAP[p] === role) ?? role;
    const access: Record<string, Record<string, RoleAccess>> = {};
    for (const [root, mod] of Object.entries(FEATURE_ROOT_MODULE)) {
      access[root] = Object.fromEntries(roles.map(r => [r, roleAccessOf(PERMISSION_MATRIX[mod][r])]));
    }
    // #1070: the feature-level overrides, keyed by the **full** feature key and
    // reported beside the inherited matrix rather than folded into it — the page
    // marks an overridden value as the explicit decision it is, and a value that
    // merely equals what the module already gave must not read as one. Only the
    // keys an override is declared for appear here.
    const overrides: Record<string, Record<string, RoleAccess>> = {};
    for (const [featureKey, byRole] of Object.entries(FEATURE_PERMISSION_OVERRIDES)) {
      const entries = Object.entries(byRole) as [AppRole, PermissionLevel][];
      if (!entries.length) continue;
      overrides[featureKey] = Object.fromEntries(
        entries.map(([role, level]) => [role, roleAccessOf(level)]),
      );
    }
    res.json({ roles: roles.map(role => ({ role, label: labelFor(role) })), access, overrides });
  },
);

// ─── Superadmin: toggle a flag ────────────────────────────────────────────────

platformFeatureFlagsRouter.put(
  '/:featureKey',
  requireSuperadmin,
  async (req: Request, res: Response, next: NextFunction) => {
    const { featureKey } = req.params;
    const { enabled } = req.body;
    if (typeof enabled !== 'boolean') {
      return res.status(400).json({ error: 'enabled must be a boolean' });
    }

    try {
      const { rows: existing } = await db.query<{ enabled: number }>(
        'SELECT enabled FROM feature_flags WHERE feature_key = ?',
        [featureKey],
      );
      if (!existing[0]) return res.status(404).json({ error: 'Feature flag not found' });

      const prev = existing[0].enabled === 1;
      const actorName = req.superadminName ?? null;

      await db.query(
        'UPDATE feature_flags SET enabled = ?, modified_at = UTC_TIMESTAMP(), modified_by = ? WHERE feature_key = ?',
        [enabled ? 1 : 0, actorName, featureKey],
      );

      invalidateFeatureFlagsCache();

      // Write platform-scoped audit row directly (no tenantCtx on platform routes).
      const ip = (req.headers['x-forwarded-for'] as string | undefined)?.split(',')[0]?.trim()
        || req.ip || null;
      const ua = (req.headers['user-agent'] as string | undefined)?.slice(0, 500) ?? null;
      db.query(
        `INSERT INTO audit_logs
         (gym_id, actor_user_id, actor_name, action, entity_type, entity_id, entity_name,
          previous_values, new_values, source, ip, user_agent)
         VALUES (NULL, ?, ?, 'update', 'feature_flag', ?, ?, ?, ?, 'admin', ?, ?)`,
        [
          (req as any).auth?.userId ?? null,
          actorName,
          featureKey,
          featureKey,
          JSON.stringify({ enabled: prev }),
          JSON.stringify({ enabled }),
          ip,
          ua,
        ],
      ).catch((err: any) => console.error('feature_flag audit insert failed', err.message));

      res.json({ feature_key: featureKey, enabled });
    } catch (err) { next(err); }
  },
);

// ─── Public read: any authenticated user ─────────────────────────────────────

/**
 * #4580: whether the caller may see `gymId`'s Application Modules — a
 * `gym_memberships` row in it (staff or member) or a superadmin. Anyone else
 * is answered the platform map, as before the gym was named.
 */
async function mayReadGym(userId: string | undefined, gymId: string): Promise<boolean> {
  if (!userId) return false;
  const { rows } = await db.query(
    'SELECT 1 FROM gym_memberships WHERE user_id = ? AND gym_id = ? LIMIT 1',
    [userId, gymId],
  );
  if (rows.length) return true;
  const { rows: memberRows } = await db.query(
    'SELECT 1 FROM members WHERE clerk_user_id = ? AND gym_id = ? AND deleted_at IS NULL LIMIT 1',
    [userId, gymId],
  );
  if (memberRows.length) return true;
  const user = await getClerkUser(userId);
  return ((user.publicMetadata ?? {}) as Record<string, unknown>).platform_role === 'superadmin';
}

featureFlagsPublicRouter.get(
  '/',
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      // #4580: with `x-gym-id`, the map as that gym sees it — a key one of the
      // gym's disabled Application Modules covers reads `false`, so both apps
      // hide the module's sections through the flag checks they already make.
      const gymId = req.headers['x-gym-id'];
      if (typeof gymId === 'string' && gymId && await mayReadGym((req as any).auth?.userId, gymId)) {
        return res.json(await getGymFeatureFlags(gymId));
      }
      res.json(await getFeatureFlags());
    } catch (err) { next(err); }
  },
);
