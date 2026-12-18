// #4629 — the gym a request's native app belongs to. The I/O half of
// `domain/gymMobileApp.ts`: reads the `x-mobile-app-id` header and finds the
// live gym whose `mobile_app_id` it is. Read on every request that names an
// app (one lookup on a UNIQUE index), never cached, so mapping or unmapping an
// app in Cordel applies to sessions already open.

import type { Request } from 'express';
import { db } from './db';
import { MOBILE_APP_HEADER, requestMobileAppId } from '../domain/gymMobileApp';

/** The id of the gym that owns the request's app, or null (no app, or one no gym owns). */
export async function requestAppGymId(req: Request): Promise<string | null> {
  const appId = requestMobileAppId(req.headers[MOBILE_APP_HEADER]);
  if (!appId) return null;
  const { rows } = await db.query<{ id: string }>(
    'SELECT id FROM gyms WHERE mobile_app_id = ? AND deleted_at IS NULL LIMIT 1',
    [appId],
  );
  return rows[0]?.id ?? null;
}
