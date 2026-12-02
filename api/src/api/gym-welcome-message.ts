import { Router } from 'express';
import { db } from '../infra/db';
import { getTenantContext, requireFeatureWrite, requireModuleWrite } from '../infra/tenantContext';
import { requireFeatureEnabled } from '../infra/featureFlags';
import { recordAudit } from '../infra/audit';
import { getRequestLocale } from '../infra/locale';
import { resolveRequestActor } from '../domain/auditActor';
import { MEMBER_COMMUNICATIONS_FEATURE } from '../domain/staffCommunication';
import {
  normalizeWelcomeMessageTranslations, parseGymWelcomeMessageInput, replaceWelcomeMessageTranslations,
  storedWelcomeIcon, welcomeMessageDisplaySql, welcomeMessageTranslationsSql,
} from '../domain/gymWelcomeMessage';

/**
 * #3801: Settings → Gym Settings → Default Welcome Message.
 *
 * `gymSettingsRouter` (mounted at `/system/gym-settings`, SYSTEM module) reads
 * and writes the gym's default: the icon, the base-locale title and body and
 * their translations. `welcomeMessageRouter` (mounted at `/welcome-message`,
 * MEMBERS module) is the read Home's Welcome Member modal pre-fills from: the
 * same row resolved in the request locale, behind the very gates the send route
 * (`POST /members/:id/communications`) takes, so whoever may send a welcome may
 * read its default and nobody else needs to.
 */
export const gymSettingsRouter = Router();
export const welcomeMessageRouter = Router();

async function loadSettings(gymId: string) {
  const { rows } = await db.query<any>(
    `SELECT g.welcome_message_icon, g.welcome_message_title, g.welcome_message_body,
            ${welcomeMessageTranslationsSql('g')}
       FROM gyms g WHERE g.id = ?`,
    [gymId],
  );
  const r = rows[0];
  return {
    welcome_message: {
      icon: storedWelcomeIcon(r?.welcome_message_icon),
      title: r?.welcome_message_title ?? null,
      body: r?.welcome_message_body ?? null,
      translations: normalizeWelcomeMessageTranslations(r?.welcome_message_translations),
    },
  };
}

gymSettingsRouter.get('/', async (req, res, next) => {
  try {
    res.json(await loadSettings(getTenantContext(req).gymId));
  } catch (err) {
    next(err);
  }
});

gymSettingsRouter.put('/welcome-message', requireModuleWrite('SYSTEM'), async (req, res, next) => {
  const tenantCtx = getTenantContext(req);
  const { gymId } = tenantCtx;
  const parsed = parseGymWelcomeMessageInput(req.body);
  if (!parsed.ok) return res.status(400).json({ error: parsed.error });
  const input = parsed.value;
  try {
    const before = await loadSettings(gymId);
    await db.transaction(async (tx) => {
      await tx.query(
        `UPDATE gyms SET
           welcome_message_icon  = IF(?, ?, welcome_message_icon),
           welcome_message_title = IF(?, ?, welcome_message_title),
           welcome_message_body  = IF(?, ?, welcome_message_body),
           modified_at = UTC_TIMESTAMP(),
           modified_by = ?
         WHERE id = ?`,
        [
          'icon' in input ? 1 : 0, input.icon ?? null,
          'title' in input ? 1 : 0, input.title ?? null,
          'body' in input ? 1 : 0, input.body ?? null,
          resolveRequestActor(tenantCtx),
          gymId,
        ],
      );
      if (input.translations) await replaceWelcomeMessageTranslations(tx, gymId, input.translations);
    });
    const after = await loadSettings(gymId);
    recordAudit(req, {
      action: 'update', entityType: 'gym', entityId: gymId,
      previous: before.welcome_message, next: after.welcome_message,
    });
    res.json(after);
  } catch (err) {
    next(err);
  }
});

welcomeMessageRouter.get(
  '/',
  requireFeatureEnabled(MEMBER_COMMUNICATIONS_FEATURE),
  requireFeatureWrite(MEMBER_COMMUNICATIONS_FEATURE, 'MEMBERS'),
  async (req, res, next) => {
    try {
      const { gymId } = getTenantContext(req);
      const { rows } = await db.query<any>(
        `SELECT g.welcome_message_icon, ${welcomeMessageDisplaySql('g', getRequestLocale(req))}
           FROM gyms g WHERE g.id = ?`,
        [gymId],
      );
      const r = rows[0];
      res.json({
        icon: storedWelcomeIcon(r?.welcome_message_icon),
        title: r?.display_title ?? null,
        body: r?.display_body ?? null,
      });
    } catch (err) {
      next(err);
    }
  },
);
