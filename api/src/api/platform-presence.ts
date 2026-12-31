import { Router } from 'express';
import { db } from '../infra/db';
import { getTenantContext } from '../infra/tenantContext';
import { logger } from '../lib/logger';
import { PRESENCE_WINDOW_SECONDS, isConnectionId, type PresencePlatform } from '../domain/platformPresence';

/** Rows this old are deleted: long past the window, so no live connection can lose its row. */
const PURGE_AFTER_SECONDS = 3600;
const PURGE_LIMIT = 200;

/**
 * Presence is live state, so whoever opens a new connection clears what others left
 * behind, in any gym (the table holds nothing else worth keeping). Ids are read first and
 * deleted by primary key, so the delete locks no range another heartbeat inserts into.
 */
async function purgeStale(): Promise<void> {
  const { rows } = await db.query<{ id: number }>(
    `SELECT id FROM gym_presence WHERE last_seen_at < UTC_TIMESTAMP() - INTERVAL ${PURGE_AFTER_SECONDS} SECOND
      ORDER BY last_seen_at LIMIT ${PURGE_LIMIT}`,
  );
  if (!rows.length) return;
  await db.query(
    `DELETE FROM gym_presence WHERE id IN (${rows.map(() => '?').join(',')})
        AND last_seen_at < UTC_TIMESTAMP() - INTERVAL ${PURGE_AFTER_SECONDS} SECOND`,
    rows.map((r) => r.id),
  );
}

/**
 * #4874: the heartbeat each app sends while it is open in a gym. The platform is the
 * route's (`/presence` is the Admin App, `/me/presence` the Members App) and the user and
 * gym are the authenticated request's, so a client only ever names its own connection.
 * An impersonated request records nothing: the person it acts as is not connected.
 */
export function presenceRouter(platform: PresencePlatform): Router {
  const router = Router();

  router.use((req, res, next) => {
    // A plain member has no Admin App to be connected to.
    if (platform === 'admin_app' && getTenantContext(req).role === 'member') {
      return res.status(403).json({ error: 'Forbidden' });
    }
    return next();
  });

  router.put('/:connectionId', async (req, res, next) => {
    const { connectionId } = req.params;
    if (!isConnectionId(connectionId)) return res.status(400).json({ error: 'Invalid connection id' });
    const ctx = getTenantContext(req);
    if (ctx.impersonatedUserId) return res.status(204).end();
    const key = [ctx.gymId, platform, ctx.userId, connectionId];
    try {
      const { rowCount } = await db.query(
        `UPDATE gym_presence SET last_seen_at = UTC_TIMESTAMP()
          WHERE gym_id = ? AND platform = ? AND user_id = ? AND connection_id = ?`,
        key,
      );
      if (rowCount === 0) {
        await db.query(
          `INSERT INTO gym_presence (gym_id, platform, user_id, connection_id, last_seen_at)
           VALUES (?, ?, ?, ?, UTC_TIMESTAMP())
           ON DUPLICATE KEY UPDATE last_seen_at = UTC_TIMESTAMP()`,
          key,
        );
        await purgeStale().catch((err) => logger.warn({ err: (err as Error).message }, 'presence: stale rows not deleted'));
      }
      return res.status(204).end();
    } catch (err) {
      return next(err);
    }
  });

  /** The tab closed, the user signed out or changed gym: it stops counting at once. */
  router.delete('/:connectionId', async (req, res, next) => {
    const { connectionId } = req.params;
    if (!isConnectionId(connectionId)) return res.status(400).json({ error: 'Invalid connection id' });
    const ctx = getTenantContext(req);
    try {
      await db.query(
        'DELETE FROM gym_presence WHERE gym_id = ? AND platform = ? AND user_id = ? AND connection_id = ?',
        [ctx.gymId, platform, ctx.userId, connectionId],
      );
      return res.status(204).end();
    } catch (err) {
      return next(err);
    }
  });

  return router;
}

/** Distinct users with a live connection to the gym on that platform. */
export async function countActiveUsers(gymId: string, platform: PresencePlatform): Promise<number> {
  const { rows } = await db.query<{ c: number | string }>(
    `SELECT COUNT(DISTINCT user_id) AS c FROM gym_presence
      WHERE gym_id = ? AND platform = ?
        AND last_seen_at >= UTC_TIMESTAMP() - INTERVAL ${PRESENCE_WINDOW_SECONDS} SECOND`,
    [gymId, platform],
  );
  return Number(rows[0].c);
}
