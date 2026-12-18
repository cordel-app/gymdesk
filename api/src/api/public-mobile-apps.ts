// #4629 — what a gym's own native app shows before anyone has signed in.
//
// `GET /public/mobile-apps/:appId/branding`, no session: the gym an app id
// belongs to (`gyms.mobile_app_id`), its display name, its theme's logos and
// tokens, and the app's custom URL scheme. Nothing else about the gym is read.
// An app id no live gym holds (the generic Cordel Fitness app, a typo) is a 404,
// so the generic app keeps its own branding.
//
// No route-level rate limit of its own: the Members App calls it through its
// server-side proxy, so every caller arrives from that one container, and a
// per-address budget would be one budget shared by every member (#1395's
// lesson). It is one indexed read under the global limiter, and the answer is
// cacheable for a few minutes.

import { Router } from 'express';
import { db } from '../infra/db';
import { isValidMobileAppId } from '../domain/gymMobileApp';
import { themeLogoUrl } from '../domain/themeLogo';
import { themeLogoSymbolUrl } from '../domain/themeLogoSymbol';

export const publicMobileAppsRouter = Router();

const BRANDING_CACHE_SECONDS = 300;

publicMobileAppsRouter.get('/:appId/branding', async (req, res, next) => {
  const appId = String(req.params.appId ?? '');
  if (!isValidMobileAppId(appId)) return res.status(404).json({ error: 'App not found' });
  try {
    const { rows } = await db.query<any>(
      `SELECT g.id, g.name, g.mobile_app_scheme,
              t.logo_object_key, t.logo_updated_at, t.logo_symbol_object_key,
              t.modified_at AS theme_modified_at, t.logo_contains_gym_name, t.tokens
         FROM gyms g
         LEFT JOIN themes t ON t.id = g.theme_id AND t.deleted_at IS NULL
        WHERE g.mobile_app_id = ? AND g.deleted_at IS NULL
        LIMIT 1`,
      [appId],
    );
    const row = rows[0];
    if (!row) return res.status(404).json({ error: 'App not found' });
    res.set('Cache-Control', `public, max-age=${BRANDING_CACHE_SECONDS}`);
    res.json({
      gym_id: row.id,
      gym_name: row.name,
      mobile_app_scheme: row.mobile_app_scheme ?? null,
      theme: {
        logo_url: themeLogoUrl({ logo_object_key: row.logo_object_key, logo_updated_at: row.logo_updated_at }),
        logo_symbol_url: themeLogoSymbolUrl({ logo_symbol_object_key: row.logo_symbol_object_key, modified_at: row.theme_modified_at }),
        logo_contains_gym_name: !!row.logo_contains_gym_name,
        tokens: typeof row.tokens === 'string' ? JSON.parse(row.tokens) : (row.tokens ?? null),
      },
    });
  } catch (err) {
    next(err);
  }
});

/**
 * #4636: the URL scheme of a gym's own app, by gym. An invitation link names its
 * gym, and the Members App's "Open in the app" (opened in the phone's browser)
 * offers that gym's app rather than the generic one. 404 when the gym has no
 * app of its own, so the page falls back to the generic app's scheme.
 */
publicMobileAppsRouter.get('/by-gym/:gymId', async (req, res, next) => {
  const gymId = String(req.params.gymId ?? '');
  if (!/^[0-9a-f-]{36}$/i.test(gymId)) return res.status(404).json({ error: 'App not found' });
  try {
    const { rows } = await db.query<{ mobile_app_scheme: string | null }>(
      `SELECT mobile_app_scheme FROM gyms
        WHERE id = ? AND deleted_at IS NULL AND mobile_app_id IS NOT NULL AND mobile_app_scheme IS NOT NULL
        LIMIT 1`,
      [gymId],
    );
    if (!rows[0]) return res.status(404).json({ error: 'App not found' });
    res.set('Cache-Control', `public, max-age=${BRANDING_CACHE_SECONDS}`);
    res.json({ mobile_app_scheme: rows[0].mobile_app_scheme });
  } catch (err) {
    next(err);
  }
});
