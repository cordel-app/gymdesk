import { Request, Response, NextFunction } from 'express';
import { db } from './db';
import {
  disabledFeatureKeys, effectiveFlagMap, isKeyCoveredBy, normalizeDisabledModules, type GymModule,
} from '../domain/gymModules';

let _cache: Record<string, boolean> | null = null;
let _cacheAt = 0;
const CACHE_TTL_MS = 30_000;

export async function getFeatureFlags(): Promise<Record<string, boolean>> {
  const now = Date.now();
  if (_cache && now - _cacheAt < CACHE_TTL_MS) return _cache;
  const { rows } = await db.query<{ feature_key: string; enabled: number }>(
    'SELECT feature_key, enabled FROM feature_flags',
  );
  const flags: Record<string, boolean> = {};
  for (const r of rows) flags[r.feature_key] = r.enabled === 1;
  _cache = flags;
  _cacheAt = now;
  return flags;
}

export function invalidateFeatureFlagsCache(): void {
  _cache = null;
}

// #4580: a gym's disabled Application Modules, cached per gym on the same TTL
// as the flags so a guard costs no query per request. `PUT /platform/gyms/:id`
// invalidates the gym's entry when it changes them.
const _gymModulesCache = new Map<string, { at: number; disabled: GymModule[] }>();

export async function getGymDisabledModules(gymId: string): Promise<GymModule[]> {
  const now = Date.now();
  const hit = _gymModulesCache.get(gymId);
  if (hit && now - hit.at < CACHE_TTL_MS) return hit.disabled;
  const { rows } = await db.query<{ disabled_modules: unknown }>(
    'SELECT disabled_modules FROM gyms WHERE id = ?',
    [gymId],
  );
  const disabled = normalizeDisabledModules(rows[0]?.disabled_modules ?? null);
  _gymModulesCache.set(gymId, { at: now, disabled });
  return disabled;
}

export function invalidateGymModulesCache(gymId?: string): void {
  if (gymId) _gymModulesCache.delete(gymId);
  else _gymModulesCache.clear();
}

/**
 * #4580: the flag map as one gym sees it — the platform map with the keys of
 * the gym's disabled modules switched off (`effectiveFlagMap()`). What
 * `GET /feature-flags` answers, so both apps hide a disabled module's sections
 * through the flag checks they already make.
 */
export async function getGymFeatureFlags(gymId: string): Promise<Record<string, boolean>> {
  const [flags, disabled] = await Promise.all([getFeatureFlags(), getGymDisabledModules(gymId)]);
  return effectiveFlagMap(flags, disabled);
}

/**
 * Is a feature available? Checks the given key AND every ancestor key (split on
 * '.'), so disabling 'nutrition' also blocks 'nutrition.nutrition_library'.
 * A key with no row defaults to enabled (features not yet seeded).
 *
 * Flags are platform-wide, not per-gym — there is no `gym_id` on
 * `feature_flags`; a gym narrows them only through its Application Modules
 * (#4580, `gymId`). Extracted from `requireFeatureEnabled` for callers with no
 * request to guard: #647 stage 4's nightly job has to honour the same
 * 'organization.professional_services' flag the slot endpoints are mounted
 * behind, or turning the feature off would stop the UI while a scheduler kept
 * quietly creating bookings.
 */
export async function isFeatureEnabled(key: string, gymId?: string | null): Promise<boolean> {
  const flags = await getFeatureFlags();
  const parts = key.split('.');
  for (let i = 1; i <= parts.length; i++) {
    const ancestor = parts.slice(0, i).join('.');
    if (ancestor in flags && !flags[ancestor]) return false;
  }
  // #4580: for a gym, a key one of its disabled Application Modules covers is
  // off too. Only the modules' API keys — a display-only key (the Products
  // catalogue the Plan editor composes from) keeps being served.
  if (gymId) {
    const disabled = await getGymDisabledModules(gymId);
    if (disabled.length && isKeyCoveredBy(key, disabledFeatureKeys(disabled, { uiOnly: false }))) return false;
  }
  return true;
}

/**
 * Express middleware that blocks access to a navigation feature when it is
 * disabled. Checks the given key AND every ancestor key (split on '.'), so
 * disabling 'nutrition' also blocks 'nutrition.nutrition_library'.
 *
 * Superadmins bypass the check only in their native capacity. While
 * impersonating (`tenantCtx.impersonatedUserId` set), the check applies
 * against the impersonated user's scope like it would for anyone else (#439)
 * — `tenantCtx.isSuperadmin` stays `true` under impersonation for other
 * permission checks, so impersonation must be excluded here explicitly.
 * If a key has no row in the DB the feature defaults to enabled (safe
 * fallback for features not yet seeded).
 */
export function requireFeatureEnabled(key: string) {
  return async (req: Request, res: Response, next: NextFunction) => {
    if (req.tenantCtx?.isSuperadmin && !req.tenantCtx?.impersonatedUserId) return next();
    try {
      if (!(await isFeatureEnabled(key, req.tenantCtx?.gymId ?? null))) {
        return res.status(403).json({ error: 'Feature not available.' });
      }
      next();
    } catch (err) {
      next(err);
    }
  };
}

/**
 * #4828: like `requireFeatureEnabled`, for a read several sections share — it is
 * refused only when every one of them is off (`GET /taxes` serves Finance → Tax →
 * Taxes and the tax dropdowns of Plans and Products). Each key keeps its own
 * ancestor rule; same superadmin bypass.
 */
export function requireAnyFeatureEnabled(...keys: string[]) {
  return async (req: Request, res: Response, next: NextFunction) => {
    if (req.tenantCtx?.isSuperadmin && !req.tenantCtx?.impersonatedUserId) return next();
    try {
      const gymId = req.tenantCtx?.gymId ?? null;
      for (const key of keys) {
        if (await isFeatureEnabled(key, gymId)) return next();
      }
      return res.status(403).json({ error: 'Feature not available.' });
    } catch (err) {
      next(err);
    }
  };
}

/**
 * #4580: refuses a request when the gym's own Application Module is off — for
 * a route no single feature key describes (the Members App's standalone cart
 * sells the Products the Products module hides, while `financials.products`
 * itself stays served for the Plan editor). Same bypass as
 * `requireFeatureEnabled`.
 */
export function requireGymModuleEnabled(module: GymModule) {
  return async (req: Request, res: Response, next: NextFunction) => {
    if (req.tenantCtx?.isSuperadmin && !req.tenantCtx?.impersonatedUserId) return next();
    try {
      const gymId = req.tenantCtx?.gymId;
      if (gymId && (await getGymDisabledModules(gymId)).includes(module)) {
        return res.status(403).json({ error: 'Feature not available.' });
      }
      next();
    } catch (err) {
      next(err);
    }
  };
}
